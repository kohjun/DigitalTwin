"""Issue a read-only link to a snapshot of the geometry, furniture and referenced GLBs."""

import json
import secrets
import shutil
import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Annotated, Literal
from urllib.parse import quote

from edt_domain.building import Flight, build_tour, building_glb
from edt_domain.compiler import CompileError
from edt_domain.geometry import door_frame
from edt_domain.layout_report import LayoutReport, validate_layout
from edt_domain.mesh import build_glb
from edt_domain.schema import Floor, LayoutDoc
from edt_domain.walkthrough import WalkthroughDoc
from fastapi import FastAPI, HTTPException, Query, Request, Response
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field, StringConstraints, model_validator
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session, load_only

from .dto import InstallationProp, UtcTimestamp
from .event_models import BookingReservation, Layout
from .furniture_stock import SupplyLine, reservation_pins, shared_supply
from .installation_dxf import installation_dxf
from .layout_scope import (
    FloorChoice,
    LayoutPin,
    building_geometry,
    connected_options,
    preview_pins,
    read_floor,
    read_scope,
)
from .models import Venue, VenueAsset, VenueVersion
from .rehearsal_sharing import (
    DraftReviewPin,
    RehearsalPin,
    SharedDraftReview,
    SharedRehearsal,
    freeze_draft,
    freeze_rehearsal,
)
from .settings import Settings
from .storage import LocalStorage, workspace_key
from .team_props import installation_props
from .walkthrough import _build, check_tour_stops
from .workspace_models import DesignReview, SharedDesign
from .workspaces import check_origin, digest

NO_CACHE = {"Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex"}
DXF_RESPONSE = {200: {"content": {"application/dxf": {"schema": {"type": "string", "format": "binary"}}}}}
JPEG_RESPONSE = {200: {"content": {"image/jpeg": {"schema": {"type": "string", "format": "binary"}}}}}


class ShareRequest(BaseModel):
    revision: int = Field(ge=0)
    days: int = Field(default=7, ge=1, le=30)
    allow_review: bool = False
    include_cad_reference: bool = False
    include_panorama: bool = Field(default=False, strict=True)
    include_render: bool = Field(default=False, strict=True)
    rehearsal: RehearsalPin | None = None
    draft_review: DraftReviewPin | None = None
    additional_layouts: list[LayoutPin] = Field(default_factory=list)
    alternative: LayoutPin | None = None
    booking_version: int | None = Field(default=None, ge=1, strict=True)

    @model_validator(mode="after")
    def one_reserved_plan(self):
        if self.rehearsal and self.draft_review:
            raise ValueError("시뮬레이션과 초안 동선 검토 중 한 가지 결과를 선택하세요.")
        if ((self.include_panorama or self.include_render or self.rehearsal or self.draft_review)
                and (self.additional_layouts or self.alternative is not None)):
            raise ValueError("렌더 이미지와 동선 비교 결과는 한 층의 단일 배치안에만 포함할 수 있습니다")
        if self.alternative is not None and self.booking_version is not None:
            raise ValueError("예약에 배정한 리비전은 단일 배치안으로 발행하세요")
        return self


class ShareBrief(BaseModel):
    id: uuid.UUID
    revision: int
    expires_at: datetime
    allow_review: bool
    includes_cad_reference: bool = Field(default=False, exclude_if=lambda v: not v)
    has_panorama: bool = Field(default=False, exclude_if=lambda v: not v)
    has_render: bool = Field(default=False, exclude_if=lambda v: not v)
    has_rehearsal: bool = Field(default=False, exclude_if=lambda v: not v)
    scope: list[FloorChoice] = Field(default_factory=list)
    alternative: FloorChoice | None = Field(default=None, exclude_if=lambda value: value is None)


Decision = Literal["approved", "changes_requested"]


class ReviewInput(BaseModel):
    submission_id: uuid.UUID
    decision: Decision
    option: Literal["a", "b"] | None = None
    reviewer: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80, pattern=r"^[^\x00]+$")]
    note: Annotated[str, StringConstraints(strip_whitespace=True, max_length=1200, pattern=r"^[^\x00]*$")] = ""

    @model_validator(mode="after")
    def require_change_description(self):
        if self.decision == "changes_requested" and not self.note:
            raise ValueError("수정할 내용을 입력하세요")
        return self


class ReviewReceipt(BaseModel):
    decision: Decision
    submitted_at: UtcTimestamp
    option: Literal["a", "b"] | None = Field(default=None, exclude_if=lambda value: value is None)


class TeamReview(ReviewReceipt):
    share_id: uuid.UUID
    revision: int
    reviewer: str
    note: str
    scope: list[FloorChoice] = Field(default_factory=list)
    compared: list[FloorChoice] = Field(default_factory=list, exclude_if=lambda value: not value)


class RecentReview(TeamReview):
    layout_id: uuid.UUID
    layout_name: str
    venue_name: str


class IssuedShare(ShareBrief):
    token: str


class FrozenProp(BaseModel):
    id: str
    label: str
    objectIds: list[str]
    glb: str
    washTint: str | None = None
    rotationDeg: float = 0
    edgeThresholdDeg: float = 30


class SharedFloor(BaseModel):
    name: str
    revision: int
    layout: LayoutDoc
    walkthrough: WalkthroughDoc
    catalog: list[FrozenProp]
    floor: Floor | None = None
    report: LayoutReport | None = None
    inventory_models: dict[str, str] = Field(default_factory=dict)
    prop_specs: dict[str, InstallationProp] = Field(default_factory=dict, exclude_if=lambda value: not value)


class SharedBuilding(BaseModel):
    venue_name: str | None = Field(default=None, exclude_if=lambda value: value is None)
    flights: list[Flight]
    additional_floors: list[SharedFloor]


class ProposalPlan(BaseModel):
    name: str
    revision: int


class ProposalComparison(BaseModel):
    a: ProposalPlan
    b: ProposalPlan
    venue_name: str | None = Field(default=None, exclude_if=lambda value: value is None)


class SharedView(SharedFloor):
    has_panorama: bool = Field(default=False, exclude_if=lambda v: not v)
    has_render: bool = Field(default=False, exclude_if=lambda v: not v)
    rehearsal: SharedRehearsal | None = Field(default=None, exclude_if=lambda value: value is None)
    draft_review: SharedDraftReview | None = Field(default=None, exclude_if=lambda value: value is None)
    supply: list[SupplyLine] = Field(default_factory=list, exclude_if=lambda value: not value)
    supply_basis: Literal["booking_window"] | None = Field(default=None, exclude_if=lambda value: value is None)
    supply_as_of: datetime | None = Field(default=None, exclude_if=lambda value: value is None)
    allow_review: bool = False
    receipt: ReviewReceipt | None = None
    building: SharedBuilding | None = Field(default=None, exclude_if=lambda value: value is None)
    comparison: ProposalComparison | None = Field(default=None, exclude_if=lambda value: value is None)
    room_glb: str | None = Field(default=None, exclude_if=lambda value: value is None)


def shared_filenames(document: dict):
    if document.get("has_panorama"):
        yield "panorama.jpg"
    if document.get("has_render"):
        yield "render.jpg"
    views = [document]
    if "_alternative" in document:
        views.append(document["_alternative"])
    for view in views:
        yield view.get("room_glb", "room.glb")
        building = view.get("building") or {}
        for floor in [view, *building.get("additional_floors", [])]:
            for entry in floor.get("catalog", []):
                yield entry["glb"]


def option_snapshot(snapshot: dict, option: Literal["a", "b"]) -> dict:
    if option == "a":
        return snapshot
    if "_alternative" not in snapshot:
        raise HTTPException(404, "이 제안에 B안이 없습니다")
    return snapshot["_alternative"]


def customer_models(db: Session, layout: Layout, doc: LayoutDoc, specs: dict[str, InstallationProp],
                    folder: Path | None, storage: LocalStorage, catalog_root: Path,
                    prefix: str = "", copied: dict[Path, str] | None = None) -> tuple[LayoutDoc, list[dict]]:
    try:
        catalog = json.loads((catalog_root / "catalog.json").read_text(encoding="utf-8"))["entries"]
    except (OSError, ValueError, KeyError) as error:
        raise HTTPException(503, "공유용 소품 카탈로그를 읽을 수 없습니다. 배포된 카탈로그를 확인하세요") from error
    by_object, by_preset = {}, {}
    for entry in catalog:
        if entry.get("enabled", True):
            by_object.update(dict.fromkeys(entry.get("objectIds", []), entry))
            by_preset.update(dict.fromkeys(entry.get("presets", []), entry))
    frozen: dict[tuple, dict] = {}
    objects = []
    # 폴더에 고정하는 공개 공유본과 오프라인 렌더에는 서명된 영상 주소를 남기지 않는다.
    if folder is not None:
        doc = doc.without_video_links()
    for item in doc.objects:
        source_id = item.model_asset_id
        if item.id in specs and specs[item.id].customer_model == "footprint":
            objects.append(item.model_copy(update={"model_asset_id": None, "model_preset": "dimension_block", "video_url": None}))
            continue
        if item.footprint.shape == "polygon":
            objects.append(item.model_copy(update={"model_asset_id": None}) if source_id else item)
            continue
        if source_id:
            try:
                asset = db.get(VenueAsset, uuid.UUID(source_id))
            except ValueError:
                asset = None
            if not asset or asset.venue_id != layout.venue_version.venue_id or asset.kind != "prop_glb":
                raise HTTPException(422, f"공유할 수 없는 소품입니다: {item.label}")
            path = storage.path(asset.uri)
            model_url = f"/api/v1/assets/{asset.id}/content"
            entry = {}
        else:
            entry = by_object.get(item.id)
            if not entry and item.repeat_position:
                entry = by_object.get(item.repeat_position.source_id)
            entry = entry or by_preset.get(item.model_preset)
            if not entry and item.footprint.shape == "rect":
                entry = by_preset.get(item.type)
            if not entry:
                objects.append(item)
                continue
            path = (catalog_root / entry["glb"]).resolve()
            if not path.is_relative_to(catalog_root.resolve()):
                raise HTTPException(422, "공유용 GLB는 배포 카탈로그 안에 있어야 합니다")
            model_url = "/assets/props/" + quote(path.relative_to(catalog_root.resolve()).as_posix())
        appearance = (path, entry.get("washTint"), entry.get("rotationDeg", 0), entry.get("edgeThresholdDeg", 30))
        if appearance not in frozen:
            if not path.is_file():
                raise HTTPException(422, f"공유용 모델 파일이 없습니다: {item.label}")
            handle = f"{prefix}prop-{len(frozen) + 1}.glb"
            if folder is not None:
                if copied is None or path not in copied:
                    shutil.copyfile(path, folder / handle)
                    if copied is not None:
                        copied[path] = handle
                model_url = copied[path] if copied is not None else handle
            frozen[appearance] = FrozenProp(id=handle, label=item.label, glb=model_url, objectIds=[],
                                      washTint=entry.get("washTint"), rotationDeg=entry.get("rotationDeg", 0),
                                      edgeThresholdDeg=entry.get("edgeThresholdDeg", 30)).model_dump()
        frozen[appearance]["objectIds"].append(item.id)
        objects.append(item.model_copy(update={"model_asset_id": None}))
    return doc.model_copy(update={"objects": objects}), list(frozen.values())


def register(app: FastAPI, engine: Engine, db_dependency, storage: LocalStorage, get_or_404, settings: Settings):
    def workspace(db: Session):
        workspace_id = db.info.get("workspace_id")
        if workspace_id is None:
            raise HTTPException(401, "워크스페이스에 로그인한 뒤 공유하세요")
        return workspace_id

    def active(db: Session, token: str, lock: bool = False) -> SharedDesign:
        query = select(SharedDesign).where(SharedDesign.digest == digest(token))
        if lock:
            query = query.options(load_only(SharedDesign.id, SharedDesign.expires_at, SharedDesign.allow_review,
                SharedDesign.workspace_id, SharedDesign.layout_id, SharedDesign.revision)).with_for_update()
        row = db.scalar(query)
        if not row or row.expires_at <= datetime.now(UTC):
            raise HTTPException(404, "공유가 만료되었거나 철회되었습니다")
        return row

    @app.get("/v1/layouts/{layout_id}/shares")
    def list_shares(layout_id: uuid.UUID, db: db_dependency) -> list[ShareBrief]:
        workspace_id = workspace(db)
        with Session(engine) as registry:
            rows = registry.execute(select(SharedDesign.id, SharedDesign.revision, SharedDesign.expires_at, SharedDesign.allow_review,
                SharedDesign.snapshot["_includes_cad_reference"].as_boolean().label("cad"),
                SharedDesign.snapshot["has_panorama"].as_boolean().label("panorama"),
                SharedDesign.snapshot["has_render"].as_boolean().label("render"),
                SharedDesign.snapshot["_has_rehearsal"].as_boolean().label("rehearsal"),
                SharedDesign.snapshot["_alternative_scope"][0].label("alternative"),
                SharedDesign.snapshot["_workspace_scope"].label("scope")).where(SharedDesign.workspace_id == workspace_id, SharedDesign.layout_id == layout_id,
                SharedDesign.expires_at > datetime.now(UTC)).order_by(SharedDesign.expires_at.desc()))
            return [ShareBrief(id=r.id, revision=r.revision, expires_at=r.expires_at, allow_review=r.allow_review,
                              includes_cad_reference=bool(r.cad), has_panorama=bool(r.panorama), has_render=bool(r.render),
                              has_rehearsal=bool(r.rehearsal), scope=r.scope or [], alternative=r.alternative) for r in rows]

    def selected_floors(db, layout_id, number, pins):
        layout = get_or_404(db, Layout, layout_id)
        db.get(VenueVersion, layout.venue_version_id, with_for_update={"read": True})
        return read_scope(db, read_floor(db, layout, number), pins)

    def proposal_floors(db, layout_id, number, pins, alternative):
        selected = selected_floors(db, layout_id, number, pins)
        if alternative is None:
            return selected, None
        primary = selected[0]
        if (layout_id, number) == (alternative.layout_id, alternative.revision):
            raise HTTPException(422, "서로 다른 배치안이나 리비전을 선택하세요")
        layout = db.scalar(select(Layout).where(
            Layout.id == alternative.layout_id, Layout.venue_version_id == primary.layout.venue_version_id,
            Layout.event_id == primary.layout.event_id))
        if layout is None:
            raise HTTPException(404, "같은 공간과 행사에서 비교할 배치를 찾을 수 없습니다")
        other = read_floor(db, layout, alternative.revision)
        if other.floor.id != primary.floor.id:
            raise HTTPException(422, "같은 층의 배치안을 선택하세요")
        return selected, [other, *selected[1:]]

    def proposal_metadata(first, second):
        return ProposalComparison(
            a=ProposalPlan(name=first[0].layout.name, revision=first[0].number),
            b=ProposalPlan(name=second[0].layout.name, revision=second[0].number),
            venue_name=first[0].layout.venue_version.venue.name)

    def preview_selection(db, layout_id, number, include, alternative, option):
        pin = preview_pins([alternative])[0] if alternative is not None else None
        first, second = proposal_floors(db, layout_id, number, preview_pins(include or []), pin)
        if option == "b" and second is None:
            raise HTTPException(404, "이 제안에 B안이 없습니다")
        return (second if option == "b" else first), (proposal_metadata(first, second) if second else None)

    @app.get("/v1/layouts/{layout_id}/revisions/{number}/share-options")
    def options(layout_id: uuid.UUID, number: int, db: db_dependency) -> list[FloorChoice]:
        workspace(db)
        return connected_options(db, selected_floors(db, layout_id, number, [])[0])

    def freeze_floor(db, row, walk, folder, prefix, copied, include_cad_reference):
        layout, doc, floor = row.layout, row.doc, row.floor
        geometry = row.geometry.on_floor(floor.id)
        report = validate_layout(geometry, doc, require_portals=layout.event_id is not None)
        mount_errors = [issue.message for issue in report.issues if issue.code == "L-13"]
        if mount_errors:
            raise HTTPException(422, "공유하기 전에 설치 기준면을 확인하세요. " + " · ".join(mount_errors))
        local = _build(geometry, doc) if walk is None else walk
        check_tour_stops(local, doc)
        inventory_models = {o.id: o.model_asset_id for o in doc.objects if o.model_asset_id}
        specs = installation_props(db, doc, layout.venue_version.venue_id, publishing=folder is not None)
        doc, catalog = customer_models(db, layout, doc, specs, folder, storage, settings.prop_catalog_dir, prefix, copied)
        return SharedFloor(name=f"{layout.venue_version.venue.name} · {layout.name}", revision=row.number,
                           layout=doc, walkthrough=local, catalog=catalog, inventory_models=inventory_models, prop_specs=specs,
                           floor=floor.model_copy(update={"no_go_zones": [], "safety_assets": [],
                                                         "cad_reference": floor.cad_reference if include_cad_reference else None}), report=report)

    def customer_view(db, selected, folder=None, *, include_cad_reference=False, prefix="") -> SharedView:
        primary = selected[0]
        supply = shared_supply(db, [row.doc for row in selected], event=primary.layout.event)
        supply_as_of = datetime.now(UTC) if supply else None
        supply_basis = "booking_window" if supply and primary.layout.event_id is not None else None
        if len(selected) == 1:
            frozen = freeze_floor(db, primary, None, folder, prefix, None, include_cad_reference)
            if folder is not None:
                (folder / f"{prefix}room.glb").write_bytes(build_glb(primary.geometry.on_floor(primary.floor.id)))
            return SharedView(**frozen.model_dump(), supply=supply, supply_as_of=supply_as_of, supply_basis=supply_basis,
                              room_glb=f"{prefix}room.glb" if prefix else None)
        geometry = building_geometry(selected)
        try:
            tour = build_tour(geometry, {r.floor.id: r.doc for r in selected})
        except (ValueError, CompileError) as error:
            raise HTTPException(422, str(error)) from error
        walks = {f.id: f.walk for f in tour.floors}
        copied = {}
        floors = [freeze_floor(db, row, walks[row.floor.id], folder, f"{prefix}f{i+1}-", copied, include_cad_reference) for i, row in enumerate(selected)]
        if folder is not None:
            (folder / f"{prefix}room.glb").write_bytes(building_glb(geometry))
        building = SharedBuilding(venue_name=primary.layout.venue_version.venue.name, flights=tour.flights, additional_floors=floors[1:])
        return SharedView(**floors[0].model_dump(), building=building, supply=supply, supply_as_of=supply_as_of, supply_basis=supply_basis,
                          room_glb=f"{prefix}room.glb" if prefix else None)

    @app.get("/v1/layouts/{layout_id}/revisions/{number}/installation.dxf", response_class=Response, responses=DXF_RESPONSE)
    def revision_drawing(layout_id: uuid.UUID, number: int, db: db_dependency, floor_id: str | None = None,
                         coordinates: Literal["local", "source"] = "local",
                         include: Annotated[list[str] | None, Query()] = None, alternative: str | None = None,
                         option: Literal["a", "b"] = "a"):
        rows, _ = preview_selection(db, layout_id, number, include, alternative, option)
        if len(rows) > 1:
            building_geometry(rows)
        row = next((r for r in rows if floor_id is None or r.floor.id == floor_id), None)
        if row is None:
            raise HTTPException(404, "선택한 배치에 포함되지 않은 층입니다")
        report = validate_layout(row.geometry.on_floor(row.floor.id), row.doc, require_portals=row.layout.event_id is not None)
        name = f"{row.layout.venue_version.venue.name} · {row.layout.name}"
        return installation_dxf(row.floor, row.doc, report, name, row.number, source_coordinates=coordinates == "source")

    @app.get("/v1/layouts/{layout_id}/revisions/{number}/customer-preview")
    def preview(layout_id: uuid.UUID, number: int, response: Response, db: db_dependency, include_cad_reference: bool = False,
                include: Annotated[list[str] | None, Query()] = None, alternative: str | None = None,
                option: Literal["a", "b"] = "a") -> SharedView:
        workspace(db)
        response.headers.update(NO_CACHE)
        rows, comparison = preview_selection(db, layout_id, number, include, alternative, option)
        view = customer_view(db, rows, include_cad_reference=include_cad_reference)
        return view.model_copy(update={"comparison": comparison})

    @app.get("/v1/layouts/{layout_id}/revisions/{number}/customer-preview/room.glb", response_class=Response)
    def preview_room(layout_id: uuid.UUID, number: int, db: db_dependency, include: Annotated[list[str] | None, Query()] = None,
                     alternative: str | None = None, option: Literal["a", "b"] = "a"):
        workspace(db)
        rows, _ = preview_selection(db, layout_id, number, include, alternative, option)
        model = (building_glb(building_geometry(rows)) if len(rows) > 1
                 else build_glb(rows[0].geometry.on_floor(rows[0].floor.id)))
        return Response(model, media_type="model/gltf-binary", headers=NO_CACHE)

    @app.post("/v1/layouts/{layout_id}/shares", status_code=201)
    def share(layout_id: uuid.UUID, body: ShareRequest, db: db_dependency) -> IssuedShare:
        workspace_id = workspace(db)
        token, share_id = secrets.token_urlsafe(32), uuid.uuid4()
        key = f"workspaces/{workspace_id}/shares/{share_id}"
        folder = storage.path(key)
        folder.mkdir(parents=True)
        try:
            selected, second = proposal_floors(db, layout_id, body.revision, body.additional_layouts, body.alternative)
            if body.booking_version is not None:
                booking = db.scalar(select(BookingReservation).where(
                    BookingReservation.event_id == selected[0].layout.event_id).with_for_update(read=True))
                if (not booking or not booking.active or booking.version != body.booking_version
                        or (booking.layout_id, booking.revision) != (layout_id, body.revision)
                        or {(pin.layout_id, pin.revision) for pin in reservation_pins(db, booking)}
                        != {(row.layout.id, row.number) for row in selected}):
                    raise HTTPException(409, "예약의 집기 배정이 변경되었습니다. 배정한 층을 다시 불러온 뒤 발행하세요.")
            cad = body.include_cad_reference and any(r.floor.cad_reference for r in [*selected, *(second or [])])
            rehearsal = freeze_rehearsal(db, storage, selected[0], body.rehearsal) if body.rehearsal else None
            draft = freeze_draft(db, selected[0], body.draft_review) if body.draft_review else None
            view = customer_view(db, selected, folder, include_cad_reference=cad)
            view.rehearsal, view.draft_review = rehearsal, draft
            snapshot = view.model_dump(mode="json")
            if rehearsal or draft:
                snapshot["_has_rehearsal"] = True
            for kind, include, relative, label in (
                ("panorama", body.include_panorama, "panorama/result.jpg", "360°"),
                ("render", body.include_render, "result.jpg", "실사"),
            ):
                if not include:
                    continue
                source = storage.path(workspace_key(db, f"renders/{layout_id}/{body.revision}/{relative}"))
                if not source.is_file():
                    raise HTTPException(409, f"이 배치 버전의 {label} 렌더를 먼저 완료하세요.")
                shutil.copyfile(source, folder / f"{kind}.jpg")
                snapshot[f"has_{kind}"] = True
            if cad:
                snapshot["_includes_cad_reference"] = True
            scope = [r.choice() for r in selected] if second or len(selected) > 1 else []
            if scope:
                snapshot["_workspace_scope"] = [choice.model_dump(mode="json") for choice in scope]
            if second:
                snapshot["_alternative"] = customer_view(db, second, folder, include_cad_reference=cad, prefix="b-").model_dump(mode="json")
                snapshot["_alternative_scope"] = [r.choice().model_dump(mode="json") for r in second]
                snapshot["comparison"] = proposal_metadata(selected, second).model_dump()
            row = SharedDesign(id=share_id, digest=digest(token), workspace_id=workspace_id, layout_id=layout_id, revision=body.revision,
                               snapshot=snapshot, expires_at=datetime.now(UTC) + timedelta(days=body.days),
                               allow_review=body.allow_review)
            with Session(engine, expire_on_commit=False) as registry:
                registry.add(row)
                registry.commit()
        except Exception:
            storage.remove_tree(key)
            raise
        return IssuedShare(id=row.id, revision=row.revision, expires_at=row.expires_at, allow_review=row.allow_review,
                           includes_cad_reference=cad, has_panorama=body.include_panorama, has_render=body.include_render, scope=scope,
                           has_rehearsal=bool(rehearsal or draft), alternative=second[0].choice() if second else None, token=token)

    @app.delete("/v1/layouts/{layout_id}/shares/{share_id}", status_code=204)
    def revoke(layout_id: uuid.UUID, share_id: uuid.UUID, db: db_dependency):
        workspace_id = workspace(db)
        with Session(engine) as registry:
            row = registry.get(SharedDesign, share_id, with_for_update=True)
            if not row or row.workspace_id != workspace_id or row.layout_id != layout_id:
                raise HTTPException(404, "공유를 찾을 수 없습니다")
            registry.delete(row)
            registry.commit()
        storage.remove_tree(f"workspaces/{workspace_id}/shares/{share_id}")

    @app.get("/v1/layouts/{layout_id}/revisions/{revision}/reviews")
    def reviews(layout_id: uuid.UUID, revision: int, response: Response, db: db_dependency) -> list[TeamReview]:
        workspace_id = db.info.get("workspace_id")
        layout = get_or_404(db, Layout, layout_id)
        if not 0 <= revision <= layout.head_number:
            raise HTTPException(404, "배치 리비전을 찾을 수 없습니다")
        response.headers.update(NO_CACHE)
        if workspace_id is None:
            return []
        with Session(engine) as registry:
            primary = (DesignReview.layout_id == layout_id) & (DesignReview.revision == revision)
            pin = [{"layout_id": str(layout_id), "revision": revision}]
            included = DesignReview.scope.contains(pin)
            offered = DesignReview.compared.contains(pin)
            rows = registry.scalars(select(DesignReview).where(DesignReview.workspace_id == workspace_id,
                primary | included | offered).order_by(DesignReview.submitted_at.desc()))
            return [TeamReview.model_validate(row, from_attributes=True) for row in rows]

    @app.post("/v1/shared/{token}/review")
    def submit_review(token: str, body: ReviewInput, request: Request, response: Response) -> ReviewReceipt:
        check_origin(request, settings)
        response.headers.update(NO_CACHE)
        with Session(engine) as registry, registry.begin():
            row = active(registry, token, lock=True)
            if not row.allow_review:
                raise HTTPException(403, "이 링크는 열람 전용입니다")
            first = row.snapshot.get("_workspace_scope", [])
            second = row.snapshot.get("_alternative_scope", [])
            if second and body.option is None:
                raise HTTPException(422, "검토할 배치안을 선택하세요")
            if not second and body.option is not None:
                raise HTTPException(422, "이 링크에는 단일 배치안만 있습니다")
            review = registry.get(DesignReview, row.id)
            if review is None:
                scope = second if body.option == "b" else first
                review = DesignReview(share_id=row.id, workspace_id=row.workspace_id,
                    layout_id=uuid.UUID(scope[0]["layout_id"]) if scope else row.layout_id,
                    revision=scope[0]["revision"] if scope else row.revision,
                    submitted_at=datetime.now(UTC), scope=scope, compared=[first[0], second[0]] if second else [],
                    **body.model_dump())
                registry.add(review)
            elif ReviewInput.model_validate(review, from_attributes=True) != body:
                raise HTTPException(409, "이 링크에는 이미 검토 결과가 접수되었습니다")
            return ReviewReceipt.model_validate(review, from_attributes=True)

    @app.get("/v1/design-reviews/recent")
    def recent_reviews(response: Response, db: db_dependency) -> list[RecentReview]:
        response.headers.update(NO_CACHE)
        workspace_id = db.info.get("workspace_id")
        if workspace_id is None:
            return []
        with Session(engine) as registry:
            reviews = registry.scalars(select(DesignReview).where(DesignReview.workspace_id == workspace_id)
                .order_by(DesignReview.submitted_at.desc(), DesignReview.share_id).limit(8)).all()
            ids = {review.layout_id for review in reviews}
            if not ids:
                return []
            names = {key: (layout, venue) for key, layout, venue in db.execute(select(Layout.id, Layout.name, Venue.name)
                .join(Layout.venue_version).join(VenueVersion.venue).where(Layout.id.in_(ids)))}
            return [RecentReview(**TeamReview.model_validate(review, from_attributes=True).model_dump(),
                layout_id=review.layout_id, layout_name=review.scope[0]["layout_name"] if review.compared else names[review.layout_id][0],
                venue_name=names[review.layout_id][1])
                for review in reviews if review.layout_id in names]

    @app.get("/v1/shared/{token}")
    def view(token: str, response: Response, option: Literal["a", "b"] = "a") -> SharedView:
        response.headers.update(NO_CACHE)
        with Session(engine) as registry:
            row = active(registry, token)
            selected = option_snapshot(row.snapshot, option)
            snapshot = SharedView.model_validate({**selected, "comparison": row.snapshot.get("comparison")})
            if row.allow_review:
                review = registry.get(DesignReview, row.id)
                receipt = ReviewReceipt.model_validate(review, from_attributes=True) if review else None
                snapshot = snapshot.model_copy(update={"allow_review": True, "receipt": receipt})
        # Older links froze their floor and layout before the tour included visible door panels.
        if snapshot.floor and not snapshot.walkthrough.closed_doors:
            states = {s.opening_id: s for s in snapshot.layout.door_states}
            boundaries = {s.id: s.boundary for s in snapshot.floor.spaces}
            panels = []
            for door in snapshot.floor.openings:
                if door.kind == "door" and not door.allows_passage(states.get(door.id)):
                    frame = door_frame(boundaries.get(door.space_id, []), door)
                    if frame:
                        panels.append(frame.closed_panel(door))
            if panels:
                walk = snapshot.walkthrough.model_copy(update={"closed_doors": panels})
                report = snapshot.report.model_copy(update={"closed_doors": panels}) if snapshot.report else None
                return snapshot.model_copy(update={"walkthrough": walk, "report": report})
        return snapshot

    @app.get("/v1/shared/{token}/installation.dxf", response_class=Response, responses=DXF_RESPONSE)
    def shared_drawing(token: str, floor_id: str | None = None, coordinates: Literal["local", "source"] = "local",
                       option: Literal["a", "b"] = "a"):
        with Session(engine) as registry:
            snapshot = option_snapshot(active(registry, token).snapshot, option)
        floors = [snapshot, *(snapshot.get("building") or {}).get("additional_floors", [])]
        row = next((r for r in floors if floor_id is None or (r.get("floor") or {}).get("id") == floor_id), None)
        if row is None or not row.get("floor") or not row.get("report"):
            raise HTTPException(404, "이 공유본에 해당 층의 설치 도면이 없습니다")
        sheet = SharedFloor.model_validate(row)
        return installation_dxf(sheet.floor, sheet.layout, sheet.report, sheet.name, sheet.revision,
                                source_coordinates=coordinates == "source")

    def shared_image(token: str, kind: Literal["render", "panorama"]):
        with Session(engine) as registry:
            row = active(registry, token)
            image = storage.path(f"workspaces/{row.workspace_id}/shares/{row.id}/{kind}.jpg")
            if not row.snapshot.get(f"has_{kind}") or not image.is_file():
                raise HTTPException(404, "이 공유본에 해당 렌더 이미지가 없습니다", headers=NO_CACHE)
            return FileResponse(image, media_type="image/jpeg", headers=NO_CACHE)

    @app.get("/v1/shared/{token}/panorama.jpg", response_class=FileResponse, responses=JPEG_RESPONSE)
    def panorama(token: str):
        return shared_image(token, "panorama")

    @app.get("/v1/shared/{token}/render.jpg", response_class=FileResponse, responses=JPEG_RESPONSE)
    def render(token: str):
        return shared_image(token, "render")

    @app.get("/v1/shared/{token}/assets/{filename}", response_class=FileResponse)
    def asset(token: str, filename: str):
        with Session(engine) as registry:
            row = active(registry, token)
            if not filename.endswith(".glb") or filename not in shared_filenames(row.snapshot):
                raise HTTPException(404, "이 공유에 포함된 파일을 찾을 수 없습니다")
            return FileResponse(storage.path(f"workspaces/{row.workspace_id}/shares/{row.id}/{filename}"), media_type="model/gltf-binary", headers=NO_CACHE)
