"""공간 등록 API. 경로는 docs/02-architecture.md 9절을 따릅니다.

create_app 안의 지역 타입(Db)을 FastAPI가 해석해야 하므로 지연 주석(__future__ annotations)을 쓰지 않습니다.
"""

import hashlib
import json
import uuid
from collections.abc import Iterator
from datetime import UTC, datetime
from typing import Annotated

from edt_domain.compiler import compile_space
from edt_domain.mesh import build_glb
from edt_domain.quality import EditorState, MeasurementInput, assess, resolve_target
from edt_domain.schema import Floor, VenueGeometry
from fastapi import Depends, FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session, sessionmaker

from . import agent, dto, dxf_draft, events, field, floorplan, simulations, walkthrough
from .models import DerivedArtifact, Measurement, Venue, VenueAsset, VenueVersion
from .settings import Settings, load_settings
from .storage import LocalStorage, TooLarge

COMPILER_VERSION = "0.1.3"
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
    engine = create_engine(settings.database_url, pool_pre_ping=True)
    make_session = sessionmaker(engine, expire_on_commit=False)
    storage = LocalStorage(settings.storage_dir)
    app = FastAPI(title="AI Event Digital Twin API", version="0.1.0", separate_input_output_schemas=False)
    app.state.engine = engine
    # 큰 파일은 웹 서버 프록시를 거치면 끊기므로 브라우저가 API로 바로 올립니다.
    app.add_middleware(CORSMiddleware, allow_origins=settings.web_origins, allow_methods=["POST"], allow_headers=["*"])

    def session_scope() -> Iterator[Session]:
        with make_session() as session:
            yield session

    Db = Annotated[Session, Depends(session_scope)]

    def get_or_404(db: Session, model, row_id: uuid.UUID):
        row = db.get(model, row_id)
        if row is None:
            raise HTTPException(404, "찾을 수 없습니다")
        return row

    def require_draft(version: VenueVersion) -> None:
        if version.status != "draft":
            raise HTTPException(409, "승인된 버전은 수정할 수 없습니다. 새 버전을 만드세요")

    def inputs(version: VenueVersion) -> tuple[VenueGeometry, EditorState, list[MeasurementInput]]:
        return (
            VenueGeometry.model_validate(version.geometry),
            EditorState.model_validate(version.editor),
            [MeasurementInput(target_ref=m.target_ref, measured_m=m.measured_m, method=m.method) for m in version.measurements],
        )

    def build_report(version: VenueVersion) -> dto.ReportOut:
        geometry, editor, measurements = inputs(version)
        compiled = compile_space(geometry)
        quality, extra = assess(geometry, measurements, editor)
        issues = [dto.IssueOut(code=i.code, severity=i.severity, message=i.message, ref=i.ref) for i in (*compiled.issues, *extra)]
        return dto.ReportOut(issues=issues, quality=quality, compiled_ok=compiled.ok)

    def version_out(version: VenueVersion) -> dto.VersionOut:
        geometry, editor, measurements = inputs(version)
        return dto.VersionOut(
            id=version.id,
            venue_id=version.venue_id,
            number=version.number,
            status=version.status,
            revision=version.revision,
            parent_version_id=version.parent_version_id,
            geometry=geometry,
            editor=editor,
            measurements=measurements,
            fidelity_tier=version.fidelity_tier,
            approved_at=version.approved_at,
            report=build_report(version),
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
            assets=[dto.AssetOut(id=a.id, kind=a.kind, mime=a.mime, meta=a.meta, created_at=a.created_at) for a in venue.assets],
        )

    def input_hash(version: VenueVersion) -> str:
        payload = json.dumps(version.geometry, sort_keys=True, ensure_ascii=False) + COMPILER_VERSION
        return hashlib.sha256(payload.encode("utf-8")).hexdigest()

    events.register(app, Db, get_or_404)
    simulations.register(app, Db, get_or_404, storage, COMPILER_VERSION)
    field.register(app, Db, get_or_404, storage, settings.event_utc_offset_min)
    agent.register(app, Db, get_or_404, storage, COMPILER_VERSION, settings)
    walkthrough.register(app, Db, get_or_404)

    @app.get("/v1/health")
    def health() -> dict[str, str]:
        return {"status": "ok"}

    @app.get("/v1/venues")
    def list_venues(db: Db) -> list[dto.VenueOut]:
        return [venue_out(v) for v in db.scalars(select(Venue).order_by(Venue.created_at.desc()))]

    @app.post("/v1/venues", status_code=201)
    def create_venue(body: dto.VenueCreate, db: Db) -> dto.VenueOut:
        venue = Venue(**body.model_dump())
        venue.versions.append(
            VenueVersion(number=1, geometry=empty_geometry().model_dump(mode="json"), editor=EditorState().model_dump(mode="json"))
        )
        db.add(venue)
        db.commit()
        return venue_out(venue)

    @app.get("/v1/venues/{venue_id}")
    def get_venue(venue_id: uuid.UUID, db: Db) -> dto.VenueOut:
        return venue_out(get_or_404(db, Venue, venue_id))

    @app.post("/v1/venues/{venue_id}/assets", status_code=201)
    def upload_asset(venue_id: uuid.UUID, kind: Annotated[str, Form()], file: Annotated[UploadFile, File()], db: Db) -> dto.AssetOut:
        venue = get_or_404(db, Venue, venue_id)
        if kind not in ALLOWED:
            raise HTTPException(422, "지원하지 않는 자료 종류입니다")
        head = file.file.read(4096)
        file.file.seek(0)
        extension = floorplan.sniff_extension(head, file.filename or "")
        if extension not in ALLOWED[kind]:
            raise HTTPException(415, f"이 자료에 쓸 수 없는 파일 형식입니다. 허용: {', '.join(sorted(ALLOWED[kind]))}")

        asset_id = uuid.uuid4()
        key = f"venues/{venue.id}/{asset_id}.{extension}"
        limit = VIDEO_LIMIT_BYTES if kind.startswith("video_") else PLAN_LIMIT_BYTES
        try:
            _, sha256 = storage.save_stream(key, file.file, limit)
        except TooLarge as error:
            raise HTTPException(413, "파일이 너무 큽니다") from error

        meta: dict = {"filename": file.filename, "extension": extension}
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
            storage.path(key).unlink(missing_ok=True)
            raise HTTPException(422, f"파일을 읽을 수 없습니다: {error}") from error

        asset = VenueAsset(id=asset_id, venue_id=venue.id, kind=kind, uri=key, mime=MIME[extension], sha256=sha256, meta=meta)
        db.add(asset)
        db.commit()
        return dto.AssetOut(id=asset.id, kind=asset.kind, mime=asset.mime, meta=asset.meta, created_at=asset.created_at)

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
    def get_version(version_id: uuid.UUID, db: Db) -> dto.VersionOut:
        return version_out(get_or_404(db, VenueVersion, version_id))

    @app.put("/v1/venue-versions/{version_id}/geometry")
    def save_geometry(version_id: uuid.UUID, body: dto.GeometrySave, db: Db) -> dto.VersionOut:
        version = get_or_404(db, VenueVersion, version_id)
        require_draft(version)
        if body.revision != version.revision:
            raise HTTPException(409, "다른 곳에서 먼저 수정되었습니다. 새로고침 후 다시 시도하세요")
        version.geometry = body.geometry.model_dump(mode="json")
        version.editor = body.editor.model_dump(mode="json")
        version.revision += 1
        db.commit()
        return version_out(version)

    @app.post("/v1/venue-versions/{version_id}/import-draft")
    def import_draft(version_id: uuid.UUID, body: dto.DraftImport, db: Db) -> dto.VersionOut:
        """도면(DXF)에서 만든 공간 초안으로 이 버전의 구조와 실측값을 바꿉니다. 편집기 상태(밑그림 등)는 유지합니다."""
        version = get_or_404(db, VenueVersion, version_id)
        require_draft(version)
        if body.revision != version.revision:
            raise HTTPException(409, "다른 곳에서 먼저 수정되었습니다. 새로고침 후 다시 시도하세요")
        asset = get_or_404(db, VenueAsset, body.asset_id)
        if asset.venue_id != version.venue_id or "draft_key" not in asset.meta:
            raise HTTPException(422, "이 공간의 도면 초안이 아닙니다")
        draft = json.loads(storage.path(asset.meta["draft_key"]).read_bytes())
        version.geometry = VenueGeometry.model_validate(draft["geometry"]).model_dump(mode="json")
        version.measurements.clear()
        db.flush()
        version.measurements.extend(
            Measurement(target_ref=m["target_ref"], measured_m=m["measured_m"], method=m["method"]) for m in draft["measurements"]
        )
        version.revision += 1
        db.commit()
        return version_out(version)

    @app.put("/v1/venue-versions/{version_id}/measurements")
    def save_measurements(version_id: uuid.UUID, body: dto.MeasurementsSave, db: Db) -> dto.VersionOut:
        version = get_or_404(db, VenueVersion, version_id)
        require_draft(version)
        refs = [m.target_ref for m in body.measurements]
        if len(set(refs)) != len(refs):
            raise HTTPException(422, "같은 대상의 실측값이 중복되었습니다")
        version.measurements.clear()
        db.flush()
        version.measurements.extend(
            Measurement(target_ref=m.target_ref, measured_m=m.measured_m, method=m.method) for m in body.measurements
        )
        db.commit()
        return version_out(version)

    @app.post("/v1/venue-versions/{version_id}/compile")
    def compile_version(version_id: uuid.UUID, db: Db) -> dto.CompileOut:
        version = get_or_404(db, VenueVersion, version_id)
        geometry = VenueGeometry.model_validate(version.geometry)
        compiled = compile_space(geometry)
        report = build_report(version)
        if not compiled.ok:
            return dto.CompileOut(report=report, artifacts=[], walkable_area_m2=None)

        digest = input_hash(version)
        artifact = next((a for a in version.artifacts if a.kind == "visual_glb" and a.input_sha256 == digest), None)
        if artifact is None:
            key = f"venues/{version.venue_id}/versions/{version.id}/{digest}.glb"
            storage.write_bytes(key, build_glb(geometry))
            artifact = DerivedArtifact(kind="visual_glb", compiler_version=COMPILER_VERSION, input_sha256=digest, uri=key)
            version.artifacts.append(artifact)
            db.commit()
        return dto.CompileOut(
            report=report,
            artifacts=[dto.ArtifactOut(id=artifact.id, kind=artifact.kind, input_sha256=artifact.input_sha256)],
            walkable_area_m2=round(compiled.walkable.area, 2),
        )

    @app.get("/v1/artifacts/{artifact_id}/content", response_class=FileResponse)
    def artifact_content(artifact_id: uuid.UUID, db: Db) -> FileResponse:
        artifact = get_or_404(db, DerivedArtifact, artifact_id)
        return FileResponse(storage.path(artifact.uri), media_type="model/gltf-binary")

    @app.post("/v1/venue-versions/{version_id}/approve")
    def approve_version(version_id: uuid.UUID, db: Db) -> dto.VersionOut:
        version = get_or_404(db, VenueVersion, version_id)
        require_draft(version)
        report = build_report(version)
        if not report.compiled_ok:
            raise HTTPException(422, "구조 오류를 먼저 해결하세요")
        if report.quality.tier is None:
            raise HTTPException(422, "최소 Basic 등급 조건을 충족해야 승인할 수 있습니다")
        digest = input_hash(version)
        if not any(a.kind == "visual_glb" and a.input_sha256 == digest for a in version.artifacts):
            raise HTTPException(422, "현재 내용의 3D 모델을 먼저 생성해 확인하세요")

        geometry = VenueGeometry.model_validate(version.geometry)
        for measurement in version.measurements:
            measurement.modelled_m = resolve_target(geometry, measurement.target_ref)
        for sibling in version.venue.versions:
            if sibling.status == "approved":
                sibling.status = "superseded"
        version.status = "approved"
        version.fidelity_tier = report.quality.tier
        version.quality_report = report.quality.model_dump(mode="json")
        version.approved_at = datetime.now(UTC)
        db.commit()
        return version_out(version)

    return app


def export_openapi() -> None:
    """프런트엔드 타입 생성에 쓰는 스키마 파일을 씁니다. DB 연결은 필요 없습니다."""
    from .settings import REPO_ROOT

    target = REPO_ROOT / "packages" / "api-types" / "openapi.json"
    target.write_text(json.dumps(create_app().openapi(), ensure_ascii=False, indent=2), encoding="utf-8")


def serve() -> None:
    import uvicorn

    uvicorn.run("edt_api.main:create_app", factory=True, host="127.0.0.1", port=4320)
