"""A private project transcript referencing real, independently editable layout heads."""

import base64
import hashlib
import json
import uuid
from dataclasses import dataclass
from typing import Literal

from edt_domain.layout_report import validate_layout
from edt_domain.mesh import build_glb
from edt_domain.schema import LayoutDoc, VenueGeometry
from fastapi import FastAPI, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import select, text
from sqlalchemy.orm import Session

from .event_models import Layout, LayoutRevision
from .models import PlaceConversation, PlaceConversationReceipt, Venue, VenueVersion
from .place_connections import ConnectedPlan, ConnectedPlanView, read_connections, store_connections
from .place_drafts import PlaceDraft
from .place_event_models import EventAssessment, EventScenario
from .place_reconstruction import Evidence, Reconstructions, Snapshot
from .places import PlacePreview, PlaceSketch

_LINE = r"^[^\x00-\x1f\x7f]+$"
_CONFLICT = "다른 곳에서 프로젝트나 배치가 변경되었습니다. 다시 열고 확인하세요."


class ConversationMessage(BaseModel):
    model_config = ConfigDict(extra="forbid")
    role: Literal["user", "agent", "error"]
    text: str = Field(min_length=1, max_length=5000, pattern=r"^[^\x00]+$")
    choice_key: uuid.UUID | None = None
    revision: int | None = Field(default=None, ge=0)


class ConversationChoiceSave(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    key: uuid.UUID
    title: str = Field(min_length=1, max_length=100, pattern=_LINE)
    design_final: bool = Field(default_factory=bool, strict=True)
    sketch: PlaceSketch | None = None
    connections: ConnectedPlan | None = None
    scenario: EventScenario | None = Field(default=None, exclude_if=lambda v: v is None)
    layout_id: uuid.UUID | None = None
    revision: int | None = Field(default=None, ge=0)

    @model_validator(mode="after")
    def require_source(self):
        if (self.layout_id is None) != (self.revision is None):
            raise ValueError("기존 배치 ID와 버전을 함께 지정하세요.")
        if self.layout_id is None and self.sketch is None:
            raise ValueError("새 배치의 초안이 필요합니다.")
        return self


class ConversationSave(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    request_id: uuid.UUID
    expected_workspace_id: uuid.UUID | None = None
    venue_id: uuid.UUID | None = None
    expected_version: int = Field(ge=0)
    name: str | None = Field(default=None, min_length=1, max_length=200, pattern=_LINE)
    selected: uuid.UUID
    choices: list[ConversationChoiceSave] = Field(min_length=1, max_length=12)
    keep_messages: bool = True
    messages: list[ConversationMessage] = Field(max_length=300)

    @model_validator(mode="after")
    def check_references(self):
        keys = {item.key for item in self.choices}
        if len(keys) != len(self.choices) or self.selected not in keys:
            raise ValueError("배치 키와 선택한 배치를 확인하세요.")
        if sum(c.design_final for c in self.choices) > 1:
            raise ValueError("최종안은 한 개만 지정할 수 있습니다.")
        if any(c.scenario and c.scenario.base_key not in keys for c in self.choices):
            raise ValueError("행사 조건의 기준안이 저장 목록에 없습니다.")
        if self.messages and not self.keep_messages:
            raise ValueError("대화 저장을 끄려면 메시지 목록을 비우세요.")
        for message in self.messages:
            if message.choice_key is not None and message.choice_key not in keys:
                raise ValueError("메시지에서 참조한 배치가 없습니다.")
            if message.choice_key is None and message.revision is not None:
                raise ValueError("배치 버전과 배치 키를 함께 지정하세요.")
        return self


class ConversationChoiceRef(BaseModel):
    key: uuid.UUID
    title: str
    layout_id: uuid.UUID
    revision: int


class ConversationChoice(ConversationChoiceRef):
    preview: PlacePreview
    design_final: bool = Field(default_factory=bool, strict=True)
    design_recheck: bool = Field(default_factory=bool, exclude_if=lambda v: not v)
    connections: ConnectedPlanView | None = Field(default=None, exclude_if=lambda v: v is None)
    scenario: EventScenario | None = Field(default=None, exclude_if=lambda v: v is None)
    assessment: EventAssessment | None = Field(default=None, exclude_if=lambda v: v is None)


class ConversationReceipt(BaseModel):
    venue_id: uuid.UUID
    version: int
    selected: uuid.UUID
    choices: list[ConversationChoiceRef]


class ConversationOut(BaseModel):
    venue_id: uuid.UUID
    name: str
    version: int
    selected: uuid.UUID
    choices: list[ConversationChoice]
    keep_messages: bool
    messages: list[ConversationMessage]


@dataclass
class _Head:
    layout: Layout
    snapshot: Snapshot


@dataclass
class _Project:
    venue: Venue
    version: VenueVersion
    conversation: PlaceConversation | None
    selected: uuid.UUID
    heads: dict[uuid.UUID, _Head]

    @property
    def number(self) -> int:
        return self.conversation.version if self.conversation else 0


def _project(db: Session, venue_id: uuid.UUID, *, writing: bool = False) -> _Project:
    # Serialize saves on the venue (including a legacy project's first conversation),
    # then lock the plan and layout heads in the same order as replace_geometry.
    venue = db.get(Venue, venue_id, with_for_update=writing)
    if not venue:
        raise HTTPException(404, "공간 프로젝트를 찾을 수 없습니다.")
    conversation = db.get(PlaceConversation, venue_id)
    if conversation:
        version_id = conversation.venue_version_id
        place = PlaceDraft.model_validate(conversation.place)
        selected = conversation.selected
        refs = {uuid.UUID(item["key"]): uuid.UUID(item["layout_id"]) for item in conversation.choices}
    else:
        legacy = db.execute(select(Layout.venue_version_id, Layout.id, LayoutRevision.actor)
                            .select_from(Layout).join(Layout.venue_version).join(Layout.revisions)
                            .where(VenueVersion.venue_id == venue_id, Layout.event_id.is_(None),
                                   LayoutRevision.number == 0, LayoutRevision.actor["place_start"].is_not(None))
                            .order_by(Layout.created_at, Layout.id).limit(1)).first()
        if not legacy:
            raise HTTPException(404, "이 프로젝트에 저장된 장소 초안이 없습니다.")
        version_id, selected, actor = legacy
        place = PlaceDraft.model_validate(actor["place_start"]["place"])
        refs = {selected: selected}

    version = db.get(VenueVersion, version_id, with_for_update=writing)
    if not version or version.venue_id != venue_id:
        raise HTTPException(409, _CONFLICT)
    query = select(Layout).where(Layout.venue_version_id == version_id, Layout.event_id.is_(None),
                                 Layout.id.in_(list(refs.values()))).order_by(Layout.id)
    layouts = {row.id: row for row in db.scalars(query.with_for_update() if writing else query)}
    if len(layouts) != len(refs):
        raise HTTPException(409, _CONFLICT)
    revisions = db.scalars(select(LayoutRevision).join(LayoutRevision.layout).where(
        Layout.id.in_(list(layouts)), (LayoutRevision.number == 0) | (LayoutRevision.number == Layout.head_number)))
    rows = {(row.layout_id, row.number): row for row in revisions}
    geometry = VenueGeometry.model_validate(version.geometry)
    heads = {}
    for i, (key, layout_id) in enumerate(refs.items()):
        layout = layouts[layout_id]
        doc = LayoutDoc.model_validate(rows[layout_id, layout.head_number].doc)
        data = rows[layout_id, 0].actor.get("place_evidence")
        evidence = Evidence.model_validate(data) if data else Evidence(status="skipped")
        if conversation:
            omitted = conversation.choices[i].get("omitted_decor", [])
            evidence = evidence.model_copy(update={"omitted_decor": omitted})
        elif evidence.measured_width_m is not None or evidence.measured_depth_m is not None:
            place = place.model_copy(update={"width_m": evidence.room_width_m, "depth_m": evidence.room_depth_m})
        snapshot = Snapshot(place=place, geometry=geometry.on_floor(doc.floor_id), doc=doc, evidence=evidence)
        heads[key] = _Head(layout, snapshot)
    return _Project(venue, version, conversation, selected, heads)


def _verified_final(ref: dict, revision: int) -> bool:
    # Geometry changes advance the same head as furniture changes. Before
    # pinning was introduced a legacy save could carry an old flag forward.
    return bool(ref.get("design_final") and ref.get("design_revision") == revision
                and ref["revision"] == revision)


def _read(db: Session, store: Reconstructions, venue_id: uuid.UUID) -> ConversationOut:
    # Read the conversation and every layout head from the same committed snapshot.
    db.execute(text("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY"))
    project = _project(db, venue_id)
    chat = project.conversation
    choices = []
    geometry = project.heads[project.selected].snapshot.geometry
    glb_url = "data:model/gltf-binary;base64," + base64.b64encode(build_glb(geometry)).decode("ascii")
    for index, (key, head) in enumerate(project.heads.items()):
        snapshot = head.snapshot
        handle = store._remember(snapshot, workspace_id=db.info.get("workspace_id"))
        # An editor can save an unfinished layout. Return its issues without losing access to the chat.
        preview = PlacePreview(place=snapshot.place, reconstruction_id=handle, evidence=snapshot.evidence,
                               floor=geometry.floors[0], doc=snapshot.doc, report=validate_layout(geometry, snapshot.doc),
                               glb_url=glb_url)
        ref = chat.choices[index] if chat else {}
        final = _verified_final(ref, head.layout.head_number)
        choice = ConversationChoice(key=key, title=head.layout.name, layout_id=head.layout.id,
                                    revision=head.layout.head_number, preview=preview,
                                    design_final=final, design_recheck=bool(ref.get("design_final") and not final))
        if chat and (linked := chat.choices[index].get("connections")):
            choice.connections = read_connections(linked, store, db.info.get("workspace_id"), with_previews=final)
        if chat and (settings := chat.choices[index].get("scenario")):
            from .place_event_plans import assess, normalize
            scenario = EventScenario.model_validate(settings)
            origin = project.heads[scenario.base_key].snapshot
            choice.scenario = scenario
            choice.assessment = assess(origin, snapshot, normalize(origin, scenario.brief), preview.report)
        choices.append(choice)
    return ConversationOut(venue_id=venue_id, name=project.venue.name, version=project.number,
                           selected=project.selected, choices=choices, messages=chat.messages if chat else [],
                           keep_messages=chat.keep_messages if chat else True)


def _prepare(body: ConversationSave, project: _Project | None, resolve, workspace_id) -> dict[uuid.UUID, Snapshot]:
    heads = project.heads if project else {}
    if body.expected_version != (project.number if project else 0) or heads.keys() - {c.key for c in body.choices}:
        raise HTTPException(409, _CONFLICT)
    for item in body.choices:
        head = heads.get(item.key)
        expected = (head.layout.id, head.layout.head_number) if head else (None, None)
        if (item.layout_id, item.revision) != expected:
            raise HTTPException(409, _CONFLICT)

    prepared = {}
    baseline = heads[project.selected].snapshot if project else None
    for item in body.choices:
        if item.sketch:
            snapshot = item.sketch.snapshot(resolve(item.sketch, workspace_id))
        else:
            # Unchanged options do not depend on the lifetime of a device's preview handles.
            snapshot = heads[item.key].snapshot
        if baseline is None:
            baseline = snapshot
        elif (snapshot.place != baseline.place or snapshot.geometry != baseline.geometry
              or snapshot.evidence.model_dump(exclude={"omitted_decor"})
              != baseline.evidence.model_dump(exclude={"omitted_decor"})):
            raise HTTPException(422, "같은 장소와 도면, 자료에서 만든 배치만 한 프로젝트에 저장할 수 있습니다.")
        prepared[item.key] = snapshot
    return prepared


def _messages(body: ConversationSave, refs: dict[uuid.UUID, ConversationChoiceRef]) -> list[dict]:
    messages = []
    for message in body.messages:
        data = message.model_dump(mode="json")
        if message.choice_key is not None:
            revision = refs[message.choice_key].revision
            if message.revision is None:
                data["revision"] = revision
            elif message.revision > revision:
                raise HTTPException(422, "메시지에서 참조한 배치 버전이 없습니다.")
        messages.append(data)
    return messages


def _connections(body: ConversationSave, project: _Project | None, snapshots: dict[uuid.UUID, Snapshot],
                 resolve, workspace_id: uuid.UUID | None) -> dict[uuid.UUID, dict]:
    old = project.conversation.choices if project and project.conversation else []
    previous = {uuid.UUID(c["key"]): c.get("connections") for c in old}
    result = {}
    total = 0
    for item in body.choices:
        if "connections" not in item.model_fields_set:
            linked = previous.get(item.key)
        elif item.connections is not None and (item.connections.levels or item.connections.yard):
            linked = store_connections(item.connections, snapshots[item.key], resolve, workspace_id)
        else:
            linked = None
        if linked:
            total += len(json.dumps(linked, ensure_ascii=False, separators=(",", ":")).encode())
            if total > 8 * 1024 * 1024:
                raise HTTPException(413, "층별 공간 데이터가 너무 큽니다. 연결한 층이나 저장할 배치 수를 줄이세요.")
            result[item.key] = linked
    return result


def _save(db: Session, body: ConversationSave, resolve) -> ConversationReceipt:
    workspace_id = db.info.get("workspace_id")
    if "expected_workspace_id" in body.model_fields_set and body.expected_workspace_id != workspace_id:
        raise HTTPException(409, "워크스페이스가 바뀌었습니다. 저장할 위치를 확인하세요.")
    # Preserve old request digests. Explicit clears and omissions have different semantics.
    omitted = {i: {"connections", "design_final"} - item.model_fields_set for i, item in enumerate(body.choices)}
    data = body.model_dump(mode="json", exclude={"choices": omitted})
    payload = json.dumps(data, sort_keys=True, ensure_ascii=False)
    digest = hashlib.sha256(payload.encode()).hexdigest()
    db.execute(text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"),
               {"key": f"place-conversation/{workspace_id}/{body.request_id}"})
    previous = db.get(PlaceConversationReceipt, body.request_id)
    if previous:
        if previous.payload_digest != digest:
            raise HTTPException(409, "이 요청 번호는 다른 저장 작업에 사용되었습니다.")
        # Check before resolving any temporary preview. A retry must not replay old chat.
        return ConversationReceipt.model_validate(previous.receipt)

    project = _project(db, body.venue_id, writing=True) if body.venue_id is not None else None
    snapshots = _prepare(body, project, resolve, workspace_id)
    connections = _connections(body, project, snapshots, resolve, workspace_id)
    selected = snapshots[body.selected]
    if project:
        venue, version = project.venue, project.version
    else:
        place = selected.place
        venue = Venue(name=body.name or place.name, address=place.address, venue_type=place.venue_type)
        version = VenueVersion(venue=venue, number=1, geometry=selected.geometry.model_dump(mode="json"), editor={})
        db.add(version)
        db.flush()

    refs = {}
    for item in body.choices:
        head = project.heads.get(item.key) if project else None
        snapshot = snapshots[item.key]
        if head:
            layout = head.layout
            layout.name = item.title
            if snapshot.doc != head.snapshot.doc:
                layout.head_number += 1
                db.add(LayoutRevision(layout_id=layout.id, number=layout.head_number,
                                      doc=snapshot.doc.model_dump(mode="json"), commands=[], actor={"kind": "user"}))
        else:
            layout = Layout(id=uuid.uuid4(), venue_version_id=version.id, name=item.title, head_number=0)
            actor = {"kind": "user", "place_evidence": snapshot.evidence.model_dump(mode="json")}
            layout.revisions.append(LayoutRevision(number=0, doc=snapshot.doc.model_dump(mode="json"),
                                                   commands=[], actor=actor))
            db.add(layout)
        refs[item.key] = ConversationChoiceRef(key=item.key, title=layout.name, layout_id=layout.id,
                                               revision=layout.head_number)

    chat = project.conversation if project and project.conversation else PlaceConversation(venue_id=venue.id)
    # Legacy clients may reorder and rename choices, but must not carry
    # a final selection onto a new plan, layout, connected floor or yard.
    final = next((item.key for item in body.choices if item.design_final), None)
    verified = final is not None
    if project and project.conversation and not any("design_final" in c.model_fields_set for c in body.choices):
        old = next((c for c in chat.choices if c.get("design_final")), None)
        if old:
            final = uuid.UUID(old["key"])
            verified = (_verified_final(old, refs[final].revision)
                        and old.get("connections") == connections.get(final))
    chat.version = body.expected_version + 1
    chat.venue_version_id = version.id
    chat.place = selected.place.model_dump(mode="json")
    chat.selected = body.selected
    chat.selected_layout_id = refs[body.selected].layout_id
    chat.choices = [{**refs[item.key].model_dump(mode="json"),
                     **({"design_final": True, "design_revision": refs[item.key].revision if verified else None}
                        if item.key == final else {}),
                     **({"connections": connections[item.key]} if item.key in connections else {}),
                     "omitted_decor": snapshots[item.key].evidence.omitted_decor,
                     "scenario": item.scenario.model_dump(mode="json") if item.scenario else None}
                    for item in body.choices]
    chat.keep_messages = body.keep_messages
    chat.messages = _messages(body, refs)
    db.add(chat)
    receipt = ConversationReceipt(venue_id=venue.id, version=chat.version, selected=chat.selected,
                                  choices=list(refs.values()))
    db.add(PlaceConversationReceipt(request_id=body.request_id, venue_id=venue.id, payload_digest=digest,
                                    receipt=receipt.model_dump(mode="json")))
    db.commit()
    return receipt


def register_conversations(app: FastAPI, db_dependency, store: Reconstructions, resolve):
    from .design_editions import register_editions
    from .project_sync import register_project_sync

    register_editions(app, db_dependency, store)
    register_project_sync(app, db_dependency)

    @app.get("/v1/studio/place-conversations/{venue_id}")
    def read_place_conversation(venue_id: uuid.UUID, db: db_dependency, response: Response) -> ConversationOut:
        response.headers["Cache-Control"] = "private, no-store"
        return _read(db, store, venue_id)

    @app.post("/v1/studio/place-conversations")
    def save_place_conversation(body: ConversationSave, db: db_dependency, response: Response) -> ConversationReceipt:
        response.headers["Cache-Control"] = "private, no-store"
        return _save(db, body, resolve)
