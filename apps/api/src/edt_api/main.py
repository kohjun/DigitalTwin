"""공간 등록 API. 경로는 docs/02-architecture.md 9절을 따릅니다.

create_app 안의 지역 타입(Db)을 FastAPI가 해석해야 하므로 지연 주석(__future__ annotations)을 쓰지 않습니다.
"""

import hashlib
import json
import uuid
from collections.abc import Iterator
from datetime import UTC, datetime
from typing import Annotated, Literal

from edt_domain.building import build_tour
from edt_domain.compiler import CompileError, compile_space
from edt_domain.mesh import build_glb
from edt_domain.quality import EditorState, MeasurementInput, Underlay, assess, resolve_target
from edt_domain.schema import (
    DxfReference,
    Floor,
    SiteSurveyDraft,
    SiteSurveyPreview,
    SurveyCRS,
    SurveyDraft,
    SurveyPreview,
    VenueGeometry,
)
from edt_domain.simulation_input import WALKABLE_COMPILER_VERSION
from edt_domain.survey_coordinates import SiteGrid, preview_site, preview_survey, survey_csv
from fastapi import Depends, FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response
from sqlalchemy import create_engine, select, text
from sqlalchemy.orm import Session, sessionmaker

from . import (
    agent,
    booking_approval_comparison,
    building_flow,
    collections,
    design_examples,
    dto,
    dxf_draft,
    events,
    external_access,
    external_tools,
    field,
    field_capture,
    floor_plans,
    floorplan,
    furniture_stock,
    hosts,
    installation_checks,
    joinus,
    layout_optimization,
    layout_renders,
    operations_plans,
    operations_study,
    photo_room,
    places,
    projects,
    rehearsals,
    rental_payments,
    rentals,
    shared_designs,
    simulation_usage,
    simulations,
    storage_usage,
    team_props,
    walkthrough,
    workspaces,
)
from .brand import SITE_NAME
from .event_models import replace_geometry
from .floor_plans import FloorBrief, FloorCreate
from .models import DerivedArtifact, Measurement, Venue, VenueAsset, VenueVersion
from .settings import Settings, load_settings
from .storage import LocalStorage, TooLarge, workspace_key
from .toss_billing import provider_context

GLB_COMPILER_VERSION = "0.5.0"
PLAN_LIMIT_BYTES = 50 * 1024 * 1024
VIDEO_LIMIT_BYTES = 1024 * 1024 * 1024
ALLOWED = {
    "floor_plan": {"pdf", "png", "jpg", "dxf"},
    "photo_ref": {"png", "jpg"},
    "video_overview": {"mp4"},
    "video_wall": {"mp4"},
    "video_ceiling": {"mp4"},
    "video_floor": {"mp4"},
    "video_door": {"mp4"},
    "video_fixture": {"mp4"},
    "model_glb": {"glb"},
    "prop_glb": {"glb"},
}
MIME = {
    "pdf": "application/pdf",
    "png": "image/png",
    "jpg": "image/jpeg",
    "dxf": "application/dxf",
    "mp4": "video/mp4",
    "glb": "model/gltf-binary",
}


def empty_geometry() -> VenueGeometry:
    return VenueGeometry(
        schema_version="1.0",
        units="m",
        origin_note="도면 기준 원점",
        floors=[Floor(id="fl_1", name="1F", elevation_m=0.0, spaces=[])],
    )


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or load_settings()
    billing_context = provider_context(settings)
    engine = create_engine(settings.database_url, pool_pre_ping=True, hide_parameters=True)
    make_session = sessionmaker(engine, expire_on_commit=False)
    storage = LocalStorage(settings.storage_dir)
    app = FastAPI(title=f"{SITE_NAME} API", version="0.1.0", separate_input_output_schemas=False)
    app.state.engine = engine
    app.state.settings = settings

    @app.exception_handler(RequestValidationError)
    async def validation_error(request: Request, exc: RequestValidationError):
        if request.url.path.startswith(("/v1/account/", "/v1/studio/place-conversations", "/v1/edition-reviews/",
                                        "/v1/studio/external-access", "/v1/external/",
                                        "/v1/collections", "/v1/studio/publications", "/v1/hosts", "/v1/rentals")):
            # Never echo credentials or private messages into validation responses or client logs.
            errors = [{k: item[k] for k in ("loc", "type", "msg")} for item in exc.errors()]
            return JSONResponse({"detail": errors}, status_code=422, headers={"Cache-Control": "no-store"})
        return await request_validation_exception_handler(request, exc)

    # 큰 파일은 웹 서버 프록시를 거치면 끊기므로 브라우저가 API로 바로 올립니다.
    app.add_middleware(CORSMiddleware, allow_origins=settings.web_origins, allow_methods=["POST"], allow_headers=["*"], allow_credentials=True)
    workspaces.register(app, engine, settings)
    external_access.register(app, engine, settings)
    external_tools.register(app, engine, settings)
    collections.register(app, engine, settings)
    hosts.register(app, engine, settings)
    rentals.register(app, engine, settings)
    rental_payments.register(app, engine, settings)

    def database_dependency(*, read_only: bool = False, require_editor: bool = False):
        def session_scope(request: Request) -> Iterator[Session]:
            with make_session() as registry:
                workspace_id = workspaces.request_workspace(registry, request, settings, read_only=read_only,
                                                            require_editor=require_editor)
            database = workspaces.scoped_engine(engine, workspace_id) if workspace_id else engine
            with Session(database, expire_on_commit=False, info={"workspace_id": workspace_id,
                         "can_edit_places": getattr(request.state, "can_edit_places", True),
                         "service_run_limit": settings.workspace_monthly_run_limit,
                         "free_run_limit": settings.billing_free_monthly_runs, "billing_mode": settings.billing_mode,
                         "billing_provider_context": billing_context}) as session:
                if read_only:
                    # One consistent snapshot for all historical pins, including during a geometry edit.
                    session.execute(text("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY"))
                yield session
        return Depends(session_scope)

    Db = Annotated[Session, database_dependency()]
    ChatDb = Annotated[Session, database_dependency(require_editor=True)]
    AnalysisDb = Annotated[Session, database_dependency(read_only=True)]

    def get_or_404(db: Session, model, row_id: uuid.UUID):
        row = db.get(model, row_id)
        if row is None:
            raise HTTPException(404, "찾을 수 없습니다")
        return row

    def require_draft(version: VenueVersion) -> None:
        if version.status != "draft":
            raise HTTPException(409, "승인된 버전은 수정할 수 없습니다. 새 버전을 만드세요")

    def inputs(version: VenueVersion, floor_id: str | None = None) -> tuple[VenueGeometry, EditorState, list[MeasurementInput]]:
        geometry = floor_plans.floor_geometry(VenueGeometry.model_validate(version.geometry), floor_id)
        floor = geometry.floors[0]
        return geometry, floor_plans.editor_state(version, floor), floor_plans.measurements(version, floor)

    def build_report(version: VenueVersion, floor_id: str | None = None) -> dto.ReportOut:
        geometry, editor, measurements = inputs(version, floor_id)
        compiled = compile_space(geometry)
        quality, extra = assess(geometry, measurements, editor)
        issues = [dto.IssueOut(code=i.code, severity=i.severity, message=i.message, ref=i.ref) for i in (*compiled.issues, *extra)]
        return dto.ReportOut(issues=issues, quality=quality, compiled_ok=compiled.ok)

    def version_out(version: VenueVersion, floor_id: str | None = None) -> dto.VersionOut:
        geometry, editor, measurements = inputs(version, floor_id)
        return dto.VersionOut(
            unbuilt_floor_ids=unbuilt_floor_ids(version),
            id=version.id,
            venue_id=version.venue_id,
            number=version.number,
            status=version.status,
            revision=version.revision,
            parent_version_id=version.parent_version_id,
            geometry=geometry if floor_id is not None else VenueGeometry.model_validate(version.geometry),
            floors=[FloorBrief(**f) for f in version.geometry["floors"]],
            vertical_links=version.geometry.get("vertical_links", []),
            editor=editor,
            measurements=measurements,
            fidelity_tier=version.fidelity_tier,
            approved_at=version.approved_at,
            report=build_report(version, floor_id),
        )

    def venue_out(venue: Venue) -> dto.VenueOut:
        return dto.VenueOut(
            id=venue.id,
            name=venue.name,
            venue_type=venue.venue_type,
            address=venue.address,
            declared_area_m2=venue.declared_area_m2,
            floor_count=venue.floor_count,
            declared_capacity=venue.declared_capacity,
            permitted_uses=venue.permitted_uses,
            created_at=venue.created_at,
            versions=[
                dto.VersionBrief(id=v.id, number=v.number, status=v.status, fidelity_tier=v.fidelity_tier, approved_at=v.approved_at)
                for v in venue.versions
            ],
            assets=[dto.AssetOut.from_asset(a) for a in venue.assets],
        )

    def input_hash(version: VenueVersion, floor_id: str | None = None, *, geometry: VenueGeometry | None = None) -> str:
        data = version.geometry
        if len(data["floors"]) > 1:
            data = floor_plans.floor_geometry(geometry or VenueGeometry.model_validate(data), floor_id).model_dump(mode="json")
        payload = json.dumps(data, sort_keys=True, ensure_ascii=False) + GLB_COMPILER_VERSION
        return hashlib.sha256(payload.encode("utf-8")).hexdigest()

    def unbuilt_floor_ids(version: VenueVersion) -> list[str]:
        floors = version.geometry["floors"]
        built = {a.input_sha256 for a in version.artifacts if a.kind == "visual_glb"}
        if not built:
            return [f["id"] for f in floors]
        geometry = VenueGeometry.model_validate(version.geometry) if len(floors) > 1 else None
        return [f["id"] for f in floors if input_hash(version, f["id"], geometry=geometry) not in built]

    events.register(app, Db, get_or_404, input_hash)
    booking_approval_comparison.register(app, AnalysisDb, get_or_404)
    projects.register(app, Db)
    def preview_workspace(request: Request) -> uuid.UUID | None:
        with make_session() as registry:
            return workspaces.request_workspace(registry, request, settings, require_editor=True)

    def can_use_place_model(request: Request) -> bool:
        # Public previews still work when a visitor is not allowed to use paid inference.
        try:
            return preview_workspace(request) is not None
        except HTTPException:
            return False

    places.register(app, Db, settings.storage_dir, can_use_model=can_use_place_model,
                    chat_db=ChatDb, preview_workspace=preview_workspace)
    joinus.register(app, Db, storage, input_hash, GLB_COMPILER_VERSION, WALKABLE_COMPILER_VERSION)
    building_flow.register(app, AnalysisDb, get_or_404)
    team_props.register(app, Db, storage)
    installation_checks.register(app, Db, settings.prop_catalog_dir)
    furniture_stock.register(app, Db)
    shared_designs.register(app, engine, Db, storage, get_or_404, settings)
    layout_renders.register(app, Db, storage, get_or_404, settings)
    photo_room.register(app, Db)

    def example_slug(slug: str):
        if slug not in design_examples.EXAMPLES:
            raise HTTPException(404, "예제 공간을 찾을 수 없습니다")
        return slug

    @app.get("/v1/examples")
    def list_examples() -> list[design_examples.ExampleSummary]:
        return [item.model_copy(update={"has_building_tour": design_examples.has_building_tour(item.slug),
                                        "has_trial": item.slug in design_examples.PRESETS})
                for item in design_examples.EXAMPLES.values()]

    @app.get("/v1/examples/plans/hall-cm.dxf", response_class=Response, responses=shared_designs.DXF_RESPONSE)
    def example_drawing():
        return Response(design_examples.hall_source_dxf(), media_type="application/dxf",
                        headers={"Content-Disposition": 'attachment; filename="hall-cm.dxf"'})

    @app.get("/v1/examples/{slug}")
    def get_example(slug: str, floor_id: str | None = None, trial_cm: int | None = None) -> design_examples.DesignExample:
        return design_examples.public_example(example_slug(slug), floor_id, trial_cm)

    @app.get("/v1/examples/{slug}/trial")
    def get_example_trial(slug: str, trial_cm: int | None = None) -> design_examples.ExampleTrial:
        return design_examples.public_trial(example_slug(slug), trial_cm)

    @app.get("/v1/examples/{slug}/model.glb", response_class=Response)
    def example_model(slug: str, floor_id: str | None = None) -> Response:
        return Response(content=design_examples.public_model(example_slug(slug), floor_id), media_type="model/gltf-binary")

    def building_example(slug: str) -> str:
        if not design_examples.public_example(example_slug(slug)).has_building_tour:
            raise HTTPException(404, "층간 보행을 지원하는 예제가 아닙니다")
        return slug

    @app.get("/v1/examples/{slug}/building")
    def example_building(slug: str) -> design_examples.BuildingTour:
        return design_examples.public_building(building_example(slug))

    @app.get("/v1/examples/{slug}/building.glb", response_class=Response)
    def example_building_model(slug: str) -> Response:
        return Response(design_examples.public_building_model(building_example(slug)), media_type="model/gltf-binary")

    @app.post("/v1/examples/{slug}/projects", status_code=201)
    def copy_example(slug: str, db: Db, floor_id: str | None = None, trial_cm: int | None = None) -> events.StudioOut:
        venue, version, layouts = design_examples.new_project(example_slug(slug), trial_cm)
        floors = version.geometry["floors"]
        selected = floor_plans.floor_geometry(VenueGeometry.model_validate(version.geometry), floor_id).floors[0].id
        db.add_all([venue, *layouts])
        db.flush()
        for floor in floors:
            digest = input_hash(version, floor["id"])
            key = workspace_key(db, f"venues/{venue.id}/versions/{version.id}/{digest}.glb")
            storage.write_bytes(key, design_examples.public_model(slug, floor["id"]))
            version.artifacts.append(DerivedArtifact(kind="visual_glb", compiler_version=GLB_COMPILER_VERSION, input_sha256=digest, uri=key))
        db.commit()
        layout = next(layout for floor, layout in zip(floors, layouts, strict=True) if floor["id"] == selected)
        return events.StudioOut(layout_id=layout.id, event_id=None, created=True)
    simulations.register(app, Db, get_or_404, storage, WALKABLE_COMPILER_VERSION)
    rehearsals.register(app, ChatDb, AnalysisDb, storage, WALKABLE_COMPILER_VERSION)
    layout_optimization.register(app, Db, get_or_404, storage, WALKABLE_COMPILER_VERSION)
    operations_study.register(app, Db, get_or_404, storage, WALKABLE_COMPILER_VERSION)
    operations_plans.register(app, Db, get_or_404, storage)
    field.register(app, Db, get_or_404, storage, settings.event_utc_offset_min)
    field_capture.register(app, Db, get_or_404, settings.event_utc_offset_min)
    agent.register(app, Db, get_or_404, storage, WALKABLE_COMPILER_VERSION, settings)
    walkthrough.register(app, Db, get_or_404)

    @app.get("/v1/health")
    def health() -> dict[str, str]:
        return {"status": "ok"}

    @app.get("/v1/venues")
    def list_venues(db: Db) -> list[dto.VenueOut]:
        return [venue_out(v) for v in db.scalars(select(Venue).order_by(Venue.created_at.desc()))]

    @app.post("/v1/venue-versions/{version_id}/floors/{floor_id}/survey-preview")
    def survey_preview(version_id: uuid.UUID, floor_id: str, draft: SurveyDraft, db: Db) -> SurveyPreview:
        version = get_or_404(db, VenueVersion, version_id)
        if not any(floor["id"] == floor_id for floor in version.geometry["floors"]):
            raise HTTPException(404, "선택한 층을 찾을 수 없습니다")
        try:
            return preview_survey(draft)
        except ValueError as error:
            raise HTTPException(422, str(error)) from error

    @app.get("/v1/venue-versions/{version_id}/floors/{floor_id}/zones/{zone_id}/survey.csv")
    def download_stations(version_id: uuid.UUID, floor_id: str, zone_id: str, crs: SurveyCRS | Literal["local"],
                          db: Db, height: Literal["floor", "project"] = "floor", include_boundary: bool = False):
        version = get_or_404(db, VenueVersion, version_id)
        floor = next((Floor.model_validate(f) for f in version.geometry["floors"] if f["id"] == floor_id), None)
        zone = next((z for z in floor.floor_zones if z.id == zone_id), None) if floor else None
        if not floor or not zone or not zone.survey:
            raise HTTPException(404, "저장된 측량 지형을 찾을 수 없습니다.")
        ref = floor_plans.editor_state(version, floor).survey_reference
        try:
            data = survey_csv(zone.survey.points, ref, crs, floor.elevation_m if height == "project" else 0,
                              zone.boundary if include_boundary else None)
        except ValueError as error:
            raise HTTPException(422, str(error)) from error
        prefix = "site" if include_boundary else "survey"
        return Response(data, media_type="text/csv", headers={"Cache-Control": "private, no-store",
                        "Content-Disposition": f'attachment; filename="{prefix}-{crs.removeprefix("EPSG:")}-{height}.csv"'})

    @app.post("/v1/venue-versions/{version_id}/floors/{floor_id}/site-preview")
    def site_preview(version_id: uuid.UUID, floor_id: str, draft: SiteSurveyDraft, db: Db) -> SiteSurveyPreview:
        version = get_or_404(db, VenueVersion, version_id)
        if not any(f["id"] == floor_id for f in version.geometry["floors"]):
            raise HTTPException(404, "선택한 층을 찾을 수 없습니다")
        try:
            return preview_site(draft)
        except ValueError as error:
            raise HTTPException(422, str(error)) from error

    @app.post("/v1/venues", status_code=201)
    def create_venue(body: dto.VenueCreate, db: Db) -> dto.VenueOut:
        if "expected_workspace_id" in body.model_fields_set and body.expected_workspace_id != db.info["workspace_id"]:
            raise HTTPException(409, "워크스페이스가 변경되었습니다. 도면을 저장할 팀을 다시 확인하세요.")
        fields = body.model_dump(exclude={"expected_workspace_id", "request_id"})
        venue = Venue(**fields)
        version = VenueVersion(number=1, geometry=empty_geometry().model_dump(mode="json"),
                               editor=EditorState().model_dump(mode="json"))
        if body.request_id is not None:
            namespace = db.info["workspace_id"] or uuid.NAMESPACE_URL
            venue.id = uuid.uuid5(namespace, f"groundplan/drawing-start/{body.request_id}")
            # The first version ID preserves the original request fingerprint after the venue is renamed.
            version.id = uuid.uuid5(venue.id, json.dumps(fields, sort_keys=True, ensure_ascii=False, separators=(",", ":")))
            db.execute(text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"), {"key": str(venue.id)})
            previous = db.get(Venue, venue.id)
            if previous is not None:
                if not any(v.number == 1 and v.id == version.id for v in previous.versions):
                    raise HTTPException(409, "이 요청 번호는 다른 공간 등록에 이미 사용되었습니다.")
                return venue_out(previous)
        venue.versions.append(version)
        db.add(venue)
        db.commit()
        return venue_out(venue)

    @app.get("/v1/venues/{venue_id}")
    def get_venue(venue_id: uuid.UUID, db: Db) -> dto.VenueOut:
        return venue_out(get_or_404(db, Venue, venue_id))

    @app.get("/v1/workspace/storage")
    def workspace_storage(db: Db, response: Response) -> storage_usage.WorkspaceUsage:
        response.headers["Cache-Control"] = "private, no-store"
        return storage_usage.measure(db, settings, storage)

    @app.get("/v1/workspace/simulation-usage")
    def workspace_simulations(db: Db, response: Response, previous_month: bool = False) -> simulation_usage.SimulationUsage:
        response.headers["Cache-Control"] = "private, no-store"
        return simulation_usage.measure(db, previous_month)

    def file_limit(kind: str) -> int:
        if kind not in ALLOWED:
            raise HTTPException(422, "지원하지 않는 자료 종류입니다")
        return VIDEO_LIMIT_BYTES if kind.startswith("video_") else PLAN_LIMIT_BYTES

    @app.get("/v1/venues/{venue_id}/upload-capacity")
    def upload_capacity(venue_id: uuid.UUID, kind: str, db: Db, response: Response) -> storage_usage.UploadCapacity:
        get_or_404(db, Venue, venue_id)
        response.headers["Cache-Control"] = "private, no-store"
        limit = file_limit(kind)
        return storage_usage.UploadCapacity(remaining_bytes=storage_usage.remaining(db, settings, storage), file_limit_bytes=limit)

    @app.post("/v1/venues/{venue_id}/assets", status_code=201)
    def upload_asset(venue_id: uuid.UUID, kind: Annotated[str, Form()], file: Annotated[UploadFile, File()], db: Db,
                     upload_id: Annotated[uuid.UUID | None, Form()] = None) -> dto.AssetOut:
        venue = get_or_404(db, Venue, venue_id)
        limit = file_limit(kind)
        if file.size is not None:
            storage_usage.check_size(file.size, limit, None)
        head = file.file.read(4096)
        file.file.seek(0)
        extension = floorplan.sniff_extension(head, file.filename or "")
        if extension not in ALLOWED[kind]:
            raise HTTPException(415, f"이 자료에 쓸 수 없는 파일 형식입니다. 허용: {', '.join(sorted(ALLOWED[kind]))}")

        asset_id = uuid.uuid5(venue.id, "upload/" + str(upload_id)) if upload_id else uuid.uuid4()
        if upload_id:
            db.execute(text("SELECT pg_advisory_xact_lock(hashtextextended(:id, 0))"), {"id": str(asset_id)})
            previous = db.get(VenueAsset, asset_id)
            if previous:
                if previous.kind != kind or previous.meta.get("filename") != file.filename or hashlib.file_digest(file.file, "sha256").hexdigest() != previous.sha256:
                    raise HTTPException(409, "같은 업로드 번호에 서로 다른 파일을 사용할 수 없습니다")
                if not storage.path(previous.uri).is_file():
                    raise HTTPException(409, "등록한 원본 파일을 찾을 수 없습니다")
                return dto.AssetOut.from_asset(previous)
        key = workspace_key(db, f"venues/{venue.id}/{asset_id}.{extension}")
        available = storage_usage.remaining(db, settings, storage)
        if file.size is not None:
            storage_usage.check_size(file.size, limit, available)
        try:
            size, sha256 = storage.save_stream(key, file.file, limit)
        except TooLarge as error:
            raise HTTPException(413, "파일이 너무 큽니다") from error

        try:
            meta = inspect_upload(key, extension, kind, file.filename)
            storage_usage.check_size(size, limit, storage_usage.remaining(db, settings, storage, lock=True))
            asset = VenueAsset(id=asset_id, venue_id=venue.id, kind=kind, uri=key, mime=MIME[extension], sha256=sha256, meta=meta, source_bytes=size)
            db.add(asset)
            db.flush()
        except Exception:
            for suffix in ("", ".preview.png", ".outline.json", ".parsed.json", ".draft.json"):
                storage.path(key + suffix).unlink(missing_ok=True)
            raise
        db.commit()
        return dto.AssetOut.from_asset(asset)

    def inspect_upload(key: str, extension: str, kind: str, filename: str | None) -> dict:
        meta: dict = {"filename": filename, "extension": extension}
        source = str(storage.path(key))
        try:
            if extension in ("png", "jpg"):
                meta["image_size"] = floorplan.run_limited(floorplan.image_size, source)
                meta["display_key"] = key
                if kind == "floor_plan":
                    meta["warnings"] = floorplan.image_warnings(tuple(meta["image_size"]))
            elif extension == "pdf":
                preview = f"{key}.preview.png"
                inspected = floorplan.run_limited(floorplan.inspect_pdf, source, str(storage.path(preview)))
                meta.update(inspected["meta"])
                meta["display_key"] = preview
                if inspected["outline"] is not None:
                    outline_key = f"{key}.outline.json"
                    storage.write_bytes(outline_key, json.dumps(inspected["outline"]).encode("utf-8"))
                    meta["outline_key"] = outline_key
            elif extension == "dxf":
                parsed_key = f"{key}.parsed.json"
                parsed = floorplan.run_limited(floorplan.parse_dxf, source)
                storage.write_bytes(parsed_key, json.dumps(parsed).encode("utf-8"))
                meta["dxf_key"] = parsed_key
                meta["cad_reference"] = parsed["cad_reference"]
                # 벽·문·기둥·치수를 읽어 공간 초안을 만듭니다. 실패해도 업로드는 유지하고 이유만 남깁니다.
                try:
                    draft = floorplan.run_limited(dxf_draft.extract, source, parsed["unit_to_m"], tuple(parsed["origin"]))
                except floorplan.ParseFailed as error:
                    meta["draft_error"] = str(error).split(": ", 1)[-1]
                else:
                    draft_key = f"{key}.draft.json"
                    storage.write_bytes(draft_key, json.dumps(draft).encode("utf-8"))
                    meta["draft_key"] = draft_key
                    meta["draft_summary"] = draft["summary"]
        except floorplan.ParseFailed as error:
            raise HTTPException(422, f"파일을 읽을 수 없습니다: {error}") from error
        return meta

    @app.get("/v1/assets/{asset_id}/content", response_class=FileResponse)
    def asset_content(asset_id: uuid.UUID, db: Db) -> FileResponse:
        asset = get_or_404(db, VenueAsset, asset_id)
        key = asset.meta.get("display_key", asset.uri)
        media = "image/png" if key.endswith(".png") else asset.mime
        return FileResponse(storage.path(key), media_type=media)

    @app.get("/v1/assets/{asset_id}/dxf")
    def asset_dxf(asset_id: uuid.UUID, db: Db) -> dto.DxfPreview:
        asset = get_or_404(db, VenueAsset, asset_id)
        # DXF, 또는 축척을 찾은 벡터 PDF의 외곽선(미터 좌표)
        key = asset.meta.get("dxf_key") or asset.meta.get("outline_key")
        if not key:
            raise HTTPException(404, "외곽선을 뽑을 수 있는 도면이 아닙니다")
        return dto.DxfPreview.model_validate_json(storage.path(key).read_bytes())

    @app.post("/v1/venues/{venue_id}/versions", status_code=201)
    def create_version(venue_id: uuid.UUID, body: dto.VersionCreate, db: Db) -> dto.VersionOut:
        venue = get_or_404(db, Venue, venue_id)
        parent = get_or_404(db, VenueVersion, body.parent_version_id)
        if parent.venue_id != venue.id:
            raise HTTPException(422, "다른 공간의 버전입니다")
        if any(v.status == "draft" for v in venue.versions):
            raise HTTPException(409, "이미 작성 중인 초안이 있습니다")
        version = VenueVersion(
            number=max(v.number for v in venue.versions) + 1,
            parent_version_id=parent.id,
            geometry=parent.geometry,
            editor=parent.editor,
            measurements=[
                Measurement(target_ref=m.target_ref, measured_m=m.measured_m, modelled_m=m.modelled_m, method=m.method)
                for m in parent.measurements
            ],
        )
        venue.versions.append(version)
        db.commit()
        return version_out(version)

    @app.get("/v1/venue-versions/{version_id}")
    def get_version(version_id: uuid.UUID, db: Db, floor_id: str | None = None) -> dto.VersionOut:
        return version_out(get_or_404(db, VenueVersion, version_id), floor_id)

    @app.post("/v1/venue-versions/{version_id}/floors", status_code=201)
    def create_floor(version_id: uuid.UUID, body: FloorCreate, db: Db) -> dto.VersionOut:
        version = db.get(VenueVersion, version_id, with_for_update=True)
        if version is None:
            raise HTTPException(404, "공간 버전을 찾을 수 없습니다")
        require_draft(version)
        if body.revision != version.revision:
            raise HTTPException(409, "도면이 변경되었습니다. 새로고침 후 층을 추가하세요")
        geometry = VenueGeometry.model_validate(version.geometry)
        name = body.name.strip()
        if not name or any(f.name.casefold() == name.casefold() for f in geometry.floors):
            raise HTTPException(422, "다른 층과 구별되는 층 이름을 입력하세요")
        floor = Floor(id="fl_" + uuid.uuid4().hex, name=name, elevation_m=body.elevation_m, spaces=[])
        updated = geometry.model_copy(update={"floors": [*geometry.floors, floor]})
        replace_geometry(db, version, updated.model_dump(mode="json"))
        version.revision += 1
        version.venue.floor_count = max(version.venue.floor_count, len(updated.floors))
        db.commit()
        return version_out(version, floor.id)

    @app.put("/v1/venue-versions/{version_id}/vertical-links")
    def save_connections(version_id: uuid.UUID, body: dto.ConnectionsSave, db: Db, floor_id: str | None = None) -> dto.VersionOut:
        version = db.get(VenueVersion, version_id, with_for_update=True)
        if version is None:
            raise HTTPException(404, "공간 버전을 찾을 수 없습니다")
        require_draft(version)
        if body.revision != version.revision:
            raise HTTPException(409, "도면이 변경되었습니다. 새로고침 후 통로를 저장하세요")
        try:
            geometry = VenueGeometry.model_validate({**version.geometry, "vertical_links": body.links})
            floor_plans.floor_geometry(geometry, floor_id)
            if any(link.from_pos for link in geometry.vertical_links):
                build_tour(geometry, {})
        except (CompileError, ValueError) as error:
            raise HTTPException(422, str(error)) from error
        data = geometry.model_dump(mode="json")
        if version.geometry != data:
            replace_geometry(db, version, data)
            version.revision += 1
        db.commit()
        return version_out(version, floor_id)

    def asset_cad_reference(asset: VenueAsset | None, venue_id) -> DxfReference | None:
        if asset is None or asset.venue_id != venue_id or "dxf_key" not in asset.meta:
            return None
        if "cad_reference" not in asset.meta:
            # Old previews stored the origin but did not record the entity coordinate systems.
            try:
                parsed = floorplan.run_limited(floorplan.parse_dxf, str(storage.path(asset.uri)))
            except floorplan.ParseFailed as error:
                raise HTTPException(422, f"이전 DXF의 좌표 기준을 확인하지 못했습니다: {error}") from error
            asset.meta = {**asset.meta, "cad_reference": parsed["cad_reference"]}
        ref = asset.meta.get("cad_reference")
        return DxfReference.model_validate(ref) if ref is not None else None

    @app.put("/v1/venue-versions/{version_id}/geometry")
    def save_geometry(version_id: uuid.UUID, body: dto.GeometrySave, db: Db, floor_id: str | None = None) -> dto.VersionOut:
        version = db.get(VenueVersion, version_id, with_for_update=True)
        if version is None:
            raise HTTPException(404, "공간 버전을 찾을 수 없습니다")
        require_draft(version)
        if body.revision != version.revision:
            raise HTTPException(409, "다른 곳에서 먼저 수정되었습니다. 새로고침 후 다시 시도하세요")
        underlay = body.editor.underlay
        try:
            source_id = uuid.UUID(underlay.asset_id) if underlay else None
        except ValueError:
            source_id = None
        reference = asset_cad_reference(db.get(VenueAsset, source_id) if source_id else None, version.venue_id)
        previous = VenueGeometry.model_validate(version.geometry)
        references = {f.id: f.cad_reference for f in previous.floors}
        primary = body.geometry.floors[0]
        references[primary.id] = reference
        updated = body.geometry.model_copy(update={"floors": [
            f.model_copy(update={"cad_reference": references.get(f.id)}) for f in body.geometry.floors
        ]})
        if floor_id is not None:
            floor_plans.floor_geometry(previous, floor_id)
            if len(updated.floors) != 1 or updated.floors[0].id != floor_id:
                raise HTTPException(422, "선택한 층의 도면을 지정하세요")
            updated = floor_plans.replace_floor(previous, updated.floors[0])
        elif len(version.geometry["floors"]) > 1 and [f.id for f in updated.floors] != [f["id"] for f in version.geometry["floors"]]:
            raise HTTPException(409, "여러 층이 있는 도면의 변경은 층을 선택해 저장하세요")
        previous_names = {f["id"]: f["name"] for f in version.geometry["floors"]}
        names = [f.name.strip().casefold() for f in updated.floors]
        for f in updated.floors:
            if previous_names.get(f.id) != f.name and (not f.name.strip() or names.count(f.name.strip().casefold()) > 1):
                raise HTTPException(422, "다른 층과 구별되는 층 이름을 입력하세요")
        try:
            if body.editor.survey_reference:
                SiteGrid(body.editor.survey_reference)
            replace_geometry(db, version, updated.model_dump(mode="json"))
        except ValueError as error:
            raise HTTPException(422, str(error)) from error
        floor_plans.set_editor_state(version, body.geometry.floors[0], body.editor)
        version.revision += 1
        db.commit()
        return version_out(version, floor_id)

    @app.post("/v1/venue-versions/{version_id}/import-draft")
    def import_draft(version_id: uuid.UUID, body: dto.DraftImport, db: Db, floor_id: str | None = None) -> dto.VersionOut:
        """Use the selected DXF as the plan and its coordinate reference."""
        version = db.get(VenueVersion, version_id, with_for_update=True)
        if version is None:
            raise HTTPException(404, "공간 버전을 찾을 수 없습니다")
        require_draft(version)
        if body.revision != version.revision:
            raise HTTPException(409, "다른 곳에서 먼저 수정되었습니다. 새로고침 후 다시 시도하세요")
        asset = get_or_404(db, VenueAsset, body.asset_id)
        if asset.venue_id != version.venue_id or "draft_key" not in asset.meta:
            raise HTTPException(422, "이 공간의 도면 초안이 아닙니다")
        draft = json.loads(storage.path(asset.meta["draft_key"]).read_bytes())
        current = VenueGeometry.model_validate(version.geometry)
        imported = VenueGeometry.model_validate(draft["geometry"])
        source_floor = imported.floors[0].model_copy(update={"cad_reference": asset_cad_reference(asset, version.venue_id)})
        imported = floor_plans.replace_floor(imported, source_floor)
        prior_editor = floor_plans.editor_state(version, floor_plans.floor_geometry(current, floor_id).floors[0])
        if len(current.floors) > 1 or floor_id is not None:
            selected = floor_plans.floor_geometry(current, floor_id).floors[0]
            selected = imported.floors[0].model_copy(update={"id": selected.id, "name": selected.name, "elevation_m": selected.elevation_m})
            imported = floor_plans.replace_floor(current, selected)
        replace_geometry(db, version, imported.model_dump(mode="json"))
        floor = floor_plans.floor_geometry(imported, floor_id).floors[0]
        if not prior_editor.underlay or prior_editor.underlay.asset_id != str(asset.id):
            prior_editor = prior_editor.model_copy(update={
                "underlay": Underlay(asset_id=str(asset.id), image_size=(0, 0)), "calibrations": [],
            })
        floor_plans.set_editor_state(version, floor, prior_editor)
        floor_plans.set_measurements(db, version, floor, [MeasurementInput.model_validate(m) for m in draft["measurements"]])
        version.revision += 1
        db.commit()
        return version_out(version, floor_id)

    @app.put("/v1/venue-versions/{version_id}/measurements")
    def save_measurements(version_id: uuid.UUID, body: dto.MeasurementsSave, db: Db, floor_id: str | None = None) -> dto.VersionOut:
        version = db.get(VenueVersion, version_id, with_for_update=True)
        if version is None:
            raise HTTPException(404, "공간 버전을 찾을 수 없습니다")
        require_draft(version)
        floor = floor_plans.floor_geometry(VenueGeometry.model_validate(version.geometry), floor_id).floors[0]
        floor_plans.set_measurements(db, version, floor, body.measurements)
        db.commit()
        return version_out(version, floor_id)

    @app.post("/v1/venue-versions/{version_id}/compile")
    def compile_version(version_id: uuid.UUID, db: Db, floor_id: str | None = None, design_preview: bool = False) -> dto.CompileOut:
        version = get_or_404(db, VenueVersion, version_id)
        geometry = floor_plans.floor_geometry(VenueGeometry.model_validate(version.geometry), floor_id)
        compiled = compile_space(geometry, require_portals=not design_preview)
        report = build_report(version, floor_id)
        if not compiled.ok:
            return dto.CompileOut(report=report, unbuilt_floor_ids=unbuilt_floor_ids(version), artifacts=[], walkable_area_m2=None)

        digest = input_hash(version, floor_id)
        artifact = next((a for a in version.artifacts if a.kind == "visual_glb" and a.input_sha256 == digest), None)
        if artifact is None:
            key = workspace_key(db, f"venues/{version.venue_id}/versions/{version.id}/{digest}.glb")
            storage.write_bytes(key, build_glb(geometry))
            artifact = DerivedArtifact(kind="visual_glb", compiler_version=GLB_COMPILER_VERSION, input_sha256=digest, uri=key)
            version.artifacts.append(artifact)
            db.commit()
        return dto.CompileOut(
            unbuilt_floor_ids=unbuilt_floor_ids(version),
            report=report,
            closed_doors=list(compiled.closed_doors),
            artifacts=[dto.ArtifactOut(id=artifact.id, kind=artifact.kind, input_sha256=artifact.input_sha256)],
            walkable_area_m2=round(compiled.walkable.area, 2),
        )

    @app.get("/v1/artifacts/{artifact_id}/content", response_class=FileResponse)
    def artifact_content(artifact_id: uuid.UUID, db: Db) -> FileResponse:
        artifact = get_or_404(db, DerivedArtifact, artifact_id)
        return FileResponse(storage.path(artifact.uri), media_type="model/gltf-binary")

    @app.post("/v1/venue-versions/{version_id}/approve")
    def approve_version(version_id: uuid.UUID, db: Db, floor_id: str | None = None) -> dto.VersionOut:
        version = db.get(VenueVersion, version_id, with_for_update=True)
        if version is None:
            raise HTTPException(404, "공간 버전을 찾을 수 없습니다")
        require_draft(version)
        geometry = VenueGeometry.model_validate(version.geometry)
        floor_plans.floor_geometry(geometry, floor_id)
        qualities = []
        unbuilt = set(unbuilt_floor_ids(version))
        for floor in geometry.floors:
            report = build_report(version, floor.id)
            if not report.compiled_ok:
                raise HTTPException(422, f"{floor.name} 구조 오류를 먼저 해결하세요")
            if report.quality.tier is None:
                raise HTTPException(422, f"{floor.name}에서 최소 Basic 등급 조건을 충족해야 승인할 수 있습니다")
            if floor.id in unbuilt:
                raise HTTPException(422, f"{floor.name} 현재 내용의 3D 모델을 먼저 생성해 확인하세요")
            scoped = geometry.on_floor(floor.id)
            for measurement, ref in floor_plans.measured_rows(version, floor):
                measurement.modelled_m = resolve_target(scoped, ref)
            qualities.append(report.quality)
        for sibling in version.venue.versions:
            if sibling.status == "approved":
                sibling.status = "superseded"
        version.status = "approved"
        version.fidelity_tier = "basic" if any(q.tier == "basic" for q in qualities) else "standard"
        version.quality_report = {**qualities[0].model_dump(mode="json"), "tier": version.fidelity_tier,
                                  "max_residual_m": max((q.max_residual_m for q in qualities if q.max_residual_m is not None), default=None)}
        version.approved_at = datetime.now(UTC)
        db.commit()
        return version_out(version, floor_id)

    return app


def export_openapi() -> None:
    """프런트엔드 타입 생성에 쓰는 스키마 파일을 씁니다. DB 연결은 필요 없습니다."""
    from .settings import REPO_ROOT

    target = REPO_ROOT / "packages" / "api-types" / "openapi.json"
    target.write_text(json.dumps(create_app().openapi(), ensure_ascii=False, indent=2), encoding="utf-8")


def serve() -> None:
    import uvicorn

    uvicorn.run("edt_api.main:create_app", factory=True, host="127.0.0.1", port=4320)
