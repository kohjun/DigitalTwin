"""Public place discovery and ephemeral, editable sketches. No host or team data in search."""

import base64
import re
import uuid
from typing import Annotated

from edt_domain.commands import CommandError, MoveObject, apply_commands
from edt_domain.layout_report import LayoutReport, validate_layout
from edt_domain.mesh import build_glb
from edt_domain.schema import Floor, LayoutDoc, VenueGeometry
from fastapi import FastAPI, File, Form, HTTPException, Request, Response, UploadFile
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select, text

from .event_models import Layout, LayoutRevision
from .models import Venue, VenueVersion
from .place_drafts import Category, DecorPreset, PlaceDraft
from .place_links import PlaceQuery, parse_place_query
from .place_reconstruction import Evidence, Reconstructions, Snapshot
from .place_resize import room_scale
from .place_sources import local_options
from .place_upload import import_sketch
from .projects import StartedProject
from .walkthrough import WalkthroughOut, _build


class SearchInput(BaseModel):
    query: str = Field(min_length=1, max_length=4096)


class PlaceOption(BaseModel):
    name: str
    address: str = ""
    category: Category
    latitude: float | None = None
    longitude: float | None = None
    floor_label: str = ""
    source_label: str
    width_m: float | None = None
    depth_m: float | None = None


class PlaceResults(BaseModel):
    matches: list[PlaceOption]
    name: str
    address: str = ""
    latitude: float | None
    longitude: float | None
    reference: str
    is_link: bool


Coordinate = Annotated[float, Field(strict=True, ge=0, le=80)]
MeasuredLength = Annotated[float, Field(strict=True, allow_inf_nan=False, ge=4, le=80)]


class Placement(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    id: str = Field(min_length=1, max_length=100)
    center: tuple[Coordinate, Coordinate]


class PlaceSketch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    place: PlaceDraft
    reconstruction_id: str | None = Field(default=None, pattern="^(?:w-)?[0-9a-f]{64}$", exclude_if=lambda v: v is None)
    moves: list[Placement] = Field(default_factory=list, max_length=256)
    # Omit the empty default so retries of older saved requests stay idempotent.
    omitted_decor: list[DecorPreset] = Field(default_factory=list, max_length=5, exclude_if=lambda v: not v)
    measured_width_m: MeasuredLength | None = Field(default=None, exclude_if=lambda v: v is None)
    measured_depth_m: MeasuredLength | None = Field(default=None, exclude_if=lambda v: v is None)

    def evidence(self, snapshot: Snapshot | None) -> Evidence | None:
        if not snapshot:
            return None
        evidence = snapshot.evidence
        if self.measured_width_m is not None or self.measured_depth_m is not None:
            scale = room_scale(snapshot, self.measured_width_m, self.measured_depth_m)
            evidence = scale.evidence(evidence, self.measured_width_m, self.measured_depth_m)
        return evidence.model_copy(update={"omitted_decor": self.omitted_decor})

    def snapshot(self, source: Snapshot | None, *, include_omitted: bool = False) -> Snapshot:
        # A derived sketch uses the measured dimensions as its new baseline.
        sketch = self.model_copy(update={"omitted_decor": []}) if include_omitted else self
        geometry, doc, _ = sketch.materialize(source)
        evidence = self.evidence(source) or Evidence(status="skipped")
        place = self.place
        if self.measured_width_m is not None or self.measured_depth_m is not None:
            place = place.model_copy(update={"width_m": evidence.room_width_m, "depth_m": evidence.room_depth_m})
        return Snapshot(place=place, geometry=geometry, doc=doc, evidence=evidence)

    def materialize(self, snapshot: Snapshot | None = None) -> tuple[VenueGeometry, LayoutDoc, LayoutReport]:
        if self.measured_width_m is not None or self.measured_depth_m is not None:
            scale = room_scale(snapshot, self.measured_width_m, self.measured_depth_m)
            geometry, doc = scale.resize(snapshot)
        else:
            geometry, doc = (snapshot.geometry, snapshot.doc) if snapshot else self.place.generate()
        excluded = set(self.omitted_decor)
        if excluded and (not snapshot or len(excluded) != len(self.omitted_decor)
                         or not excluded.issubset(snapshot.evidence.decor)):
            raise HTTPException(422, "처음 추정한 장식 목록에서 제외할 종류를 확인하세요.")
        available = {o.id for o in doc.objects}
        commands = []
        for move in self.moves:
            if move.id not in available:
                raise HTTPException(422, "이동할 가구와 도면 안의 위치를 확인하세요.")
            available.remove(move.id)
            commands.append(MoveObject(op="move_object", id=move.id, center=move.center))
        if commands:
            try:
                doc = apply_commands(doc, commands, venue=geometry)
            except CommandError as error:
                raise HTTPException(422, str(error)) from error
        # Apply edits before filtering. Restoring a suggestion brings back its
        # last position, without changing the immutable reconstruction.
        if excluded:
            doc = doc.model_copy(update={"objects": [o for o in doc.objects
                                 if not (o.id.startswith("decor_") and o.model_preset in excluded)]})
        report = validate_layout(geometry, doc)
        if report.blocked:
            issue = next(i for i in report.issues if i.severity == "error")
            raise HTTPException(422, issue.message)
        return geometry, doc, report


class PlacePreview(BaseModel):
    place: PlaceDraft
    reconstruction_id: str | None = None
    evidence: Evidence | None = None
    floor: Floor
    doc: LayoutDoc
    report: LayoutReport
    glb_url: str


class PlaceProject(PlaceSketch):
    request_id: uuid.UUID


_BUILDING = re.compile(r"(?:^|\s)(\w+(?:로|길|동|리|가))\s+(\d+(?:-\d+)?)\b")


def _matches(hint: PlaceQuery) -> list[dict]:
    from .place_index import search_places

    local = local_options(hint.name, hint.address, hint.reference) if hint.latitude is None else []
    def with_local(records):
        keys = {(opt["name"], opt.get("address", ""), opt.get("floor_label", "")) for opt in local}
        return (local + [m for m in records if (m["name"], m["address"], m["floor_label"]) not in keys])[:8]

    if hint.address:
        # Shared addresses often include floor or unit details absent from the business index.
        # Keep them in PlaceResults, but narrow the lookup to the street and building number.
        building = _BUILDING.search(hint.address)
        address = hint.address[:building.end()] if building else hint.address
        nearby = search_places(f"{address} {hint.name}", hint.latitude, hint.longitude)
        if building:
            # A substring hit on number 12 must not select 123 or 12-1.
            nearby = [p for p in nearby if (m := _BUILDING.search(p["address"]))
                      and m.groups() == building.groups()]
        if nearby or local:
            return with_local(nearby)
    if hint.name or hint.latitude is not None:
        return with_local(search_places(hint.name, hint.latitude, hint.longitude))
    return local


def register(app: FastAPI, db_dependency, storage_dir, *, can_use_model=None, chat_db=None, preview_workspace=None):
    from .place_assistant import register_assistant
    from .place_conversations import register_conversations
    from .rehearsal_drafts import register_drafts

    store = Reconstructions(storage_dir)

    def scope(body: PlaceSketch, request: Request) -> uuid.UUID | None:
        if preview_workspace and (body.reconstruction_id or "").startswith("w-"):
            return preview_workspace(request)
        return None

    def resolve(body: PlaceSketch, workspace_id: uuid.UUID | None = None) -> Snapshot | None:
        if body.reconstruction_id is None:
            return None
        private = body.reconstruction_id.startswith("w-")
        snapshot = store.load(body.reconstruction_id, body.place, workspace_id=workspace_id if private else None)
        if snapshot is None:
            raise HTTPException(409, "자료 기반 초안이 만료되었거나 장소가 달라졌습니다. 장소를 다시 검색하세요.")
        return snapshot

    def result(body: PlaceSketch, snapshot: Snapshot | None) -> PlacePreview:
        geometry, doc, report = body.materialize(snapshot)
        encoded = base64.b64encode(build_glb(geometry)).decode("ascii")
        return PlacePreview(place=body.place, reconstruction_id=body.reconstruction_id,
                            evidence=body.evidence(snapshot),
                            floor=geometry.floors[0], doc=doc, report=report,
                            glb_url="data:model/gltf-binary;base64," + encoded)

    @app.post("/v1/places/reconstruct")
    def reconstruct(body: PlaceDraft, response: Response) -> PlacePreview:
        response.headers["Cache-Control"] = "private, no-store"
        snapshot, key = store.build(body)
        return result(PlaceSketch(place=snapshot.place, reconstruction_id=key), snapshot)

    register_assistant(app, store, result, resolve, can_use_model, scope)
    register_conversations(app, chat_db or db_dependency, store, resolve)
    register_drafts(app, chat_db or db_dependency)

    @app.post("/v1/places/import")
    def upload(
        response: Response,
        files: Annotated[list[UploadFile], File(default_factory=list)],
        plans: Annotated[list[UploadFile], File(default_factory=list)],
        name: Annotated[str, Form(max_length=200, pattern=r"^[^\x00-\x1f\x7f]*$")] = "",
        category: Annotated[Category, Form()] = "cafe",
        width_m: Annotated[float | None, Form(ge=4, le=80)] = None,
        depth_m: Annotated[float | None, Form(ge=4, le=80)] = None,
    ) -> PlacePreview:
        response.headers["Cache-Control"] = "private, no-store"
        snapshot = import_sketch(files, plans, name, category, width_m, depth_m)
        key = store._remember(snapshot)
        return result(PlaceSketch(place=snapshot.place, reconstruction_id=key), snapshot)

    @app.post("/v1/places/walkthrough")
    def walkthrough(body: PlaceSketch, request: Request, response: Response) -> WalkthroughOut:
        response.headers["Cache-Control"] = "private, no-store"
        geometry, doc, _ = body.materialize(resolve(body, scope(body, request)))
        return WalkthroughOut(revision=0, walkthrough=_build(geometry, doc))

    @app.post("/v1/places/search")
    def search(body: SearchInput, response: Response) -> PlaceResults:
        response.headers["Cache-Control"] = "private, no-store"
        try:
            hint = parse_place_query(body.query)
        except ValueError as error:
            raise HTTPException(422, str(error)) from error
        if len(hint.name) > 200:
            raise HTTPException(422, "장소명이나 주소는 200자 이내로 입력하세요.")
        return PlaceResults(matches=_matches(hint), name=hint.name, address=hint.address, latitude=hint.latitude,
                            longitude=hint.longitude, reference=hint.reference, is_link=hint.is_link)

    @app.post("/v1/places/preview")
    def preview(body: PlaceSketch, request: Request, response: Response) -> PlacePreview:
        response.headers["Cache-Control"] = "private, no-store"
        return result(body, resolve(body, scope(body, request)))

    @app.post("/v1/studio/place-projects")
    def save(body: PlaceProject, db: db_dependency) -> StartedProject:
        namespace = db.info.get("workspace_id") or uuid.NAMESPACE_URL
        layout_id = uuid.uuid5(namespace, f"groundplan/place-start/{body.request_id}")
        parameters = body.model_dump(mode="json", exclude={"request_id"})
        db.execute(text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"), {"key": str(layout_id)})
        existing = db.execute(select(VenueVersion.venue_id, Layout.venue_version_id, LayoutRevision.actor)
                              .select_from(Layout).join(Layout.venue_version).join(Layout.revisions)
                              .where(Layout.id == layout_id, LayoutRevision.number == 0)).one_or_none()
        if existing:
            if existing.actor.get("place_start") != parameters:
                raise HTTPException(409, "이 요청 번호는 다른 장소 초안에 사용되었습니다.")
            return StartedProject(venue_id=existing.venue_id, venue_version_id=existing.venue_version_id, layout_id=layout_id)

        snapshot = resolve(body, db.info.get("workspace_id"))
        geometry, doc, _ = body.materialize(snapshot)
        place = body.place
        venue = Venue(name=place.name, address=place.address, venue_type=place.venue_type)
        # Estimated area is available in geometry. Never assert it as the venue's declared area.
        version = VenueVersion(venue=venue, number=1, geometry=geometry.model_dump(mode="json"), editor={})
        actor = {"kind": "user", "place_start": parameters}
        if evidence := body.evidence(snapshot):
            actor["place_evidence"] = evidence.model_dump(mode="json")
        based = snapshot is not None and snapshot.evidence.status == "applied"
        layout = Layout(id=layout_id, venue_version=version, name="자료 기반 추정안" if based else "추정 배치안")
        layout.revisions.append(LayoutRevision(number=0, doc=doc.model_dump(mode="json"), commands=[], actor=actor))
        db.add(layout)
        db.commit()
        return StartedProject(venue_id=venue.id, venue_version_id=version.id, layout_id=layout.id)
