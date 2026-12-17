"""Transport-independent draft operations shared by chat and future tool clients."""
import os
from typing import Annotated

from edt_domain.layout_report import LayoutReport
from edt_domain.schema import LayoutDoc
from fastapi import FastAPI, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field

from .place_actions import DraftAction, apply_action
from .place_alignment import AlignedPreview, Alignment, Point, orientation, transform_level
from .place_event_plans import register_event_plans
from .place_intent import Intent, interpret
from .place_reconstruction import Reconstructions, Snapshot
from .place_refine import RefinedPreview, Refinement, refine
from .places import PlacePreview, PlaceSketch


class ChatRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    text: str = Field(min_length=1, max_length=4096)
    active: bool = False
    selected: str | None = Field(default=None, min_length=1, max_length=100)


class ActionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    sketch: PlaceSketch
    action: DraftAction
    keepout: list[Annotated[list[Point], Field(min_length=3, max_length=512)]] = Field(default_factory=list, max_length=16)


class InteriorPreview(BaseModel):
    doc: LayoutDoc
    report: LayoutReport


class LayoutChoice(BaseModel):
    title: str
    preview: PlacePreview


def register_assistant(app: FastAPI, store: Reconstructions, result, resolve, can_use_model, scope):
    def current(sketch: PlaceSketch, workspace_id) -> Snapshot:
        return sketch.snapshot(resolve(sketch, workspace_id), include_omitted=True)

    def preview(snapshot: Snapshot, workspace_id) -> PlacePreview:
        key = store._remember(snapshot, workspace_id=workspace_id)
        return result(PlaceSketch(place=snapshot.place, reconstruction_id=key,
                                  omitted_decor=snapshot.evidence.omitted_decor), snapshot)

    register_event_plans(app, current, preview, scope)

    @app.post("/v1/places/interpret")
    def understand(body: ChatRequest, request: Request, response: Response) -> Intent:
        response.headers["Cache-Control"] = "private, no-store"
        # The model receives only unrecognized edit text, never files or scene data.
        enabled = (body.active and os.getenv("EDT_ENABLE_PLACE_AI") == "1"
                   and can_use_model is not None and app.state.agent_available() and can_use_model(request))
        return interpret(body.text, body.active, body.selected, allow_model=enabled)

    @app.post("/v1/places/actions")
    def edit(body: ActionRequest, request: Request, response: Response) -> PlacePreview:
        response.headers["Cache-Control"] = "private, no-store"
        workspace_id = scope(body.sketch, request)
        return preview(apply_action(current(body.sketch, workspace_id), body.action, body.keepout), workspace_id)

    @app.post("/v1/places/interior-preview")
    def interior_preview(body: ActionRequest, request: Request, response: Response) -> InteriorPreview:
        response.headers["Cache-Control"] = "private, no-store"
        workspace_id = scope(body.sketch, request)
        if body.action.op != "style":
            raise HTTPException(422, "인테리어 스타일만 미리 볼 수 있어요.")
        updated = apply_action(current(body.sketch, workspace_id), body.action, body.keepout)
        # Moves and measured dimensions are already baked into the snapshot.
        # Only reapply decor visibility, without writing a handle or rebuilding the GLB.
        sketch = PlaceSketch(place=updated.place, omitted_decor=updated.evidence.omitted_decor)
        _, doc, report = sketch.materialize(updated)
        return InteriorPreview(doc=doc, report=report)

    @app.post("/v1/places/refine")
    def refine_place(body: Refinement, request: Request, response: Response) -> RefinedPreview:
        response.headers["Cache-Control"] = "private, no-store"
        workspace_id = scope(body.sketch, request)
        source = current(body.sketch, workspace_id)
        observation = None
        if body.observation:
            owner = scope(body.observation, request)
            observation = current(body.observation, owner)
            workspace_id = workspace_id or owner
        updated, added, skipped = refine(source, observation, body)
        return RefinedPreview(preview=preview(updated, workspace_id), added=added, skipped=skipped)

    @app.post("/v1/places/align-level")
    def align(body: Alignment, request: Request, response: Response) -> AlignedPreview:
        response.headers["Cache-Control"] = "private, no-store"
        workspace_id = scope(body.sketch, request)
        source = current(body.sketch, workspace_id)
        turn = orientation(source, body.reference) if body.turn is None else body.turn
        aligned = transform_level(source, turn, body.scale)
        return AlignedPreview(preview=preview(aligned, workspace_id), turn=turn, scale=body.scale)

    @app.post("/v1/places/alternatives")
    def compare(body: PlaceSketch, request: Request, response: Response) -> list[LayoutChoice]:
        response.headers["Cache-Control"] = "private, no-store"
        workspace_id = scope(body, request)
        source = current(body, workspace_id)
        seen = {source.doc.model_dump_json()}
        choices = []
        for style, title in (("open", "중앙 여유형"), ("social", "모임형"), ("rows", "정렬형")):
            try:
                option = apply_action(source, DraftAction(op="alternative", style=style))
            except HTTPException as error:
                if error.status_code != 422:
                    raise
                continue
            key = option.doc.model_dump_json()
            if key not in seen:
                choices.append(LayoutChoice(title=title, preview=preview(option, workspace_id)))
                seen.add(key)
        return choices
