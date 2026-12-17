"""Private JPEG renders of a saved layout. The worker never retains the request's DB session."""

import json
import logging
import os
import struct
import subprocess
import uuid
from contextlib import ExitStack, contextmanager
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from typing import Literal

from edt_domain.geometry import surface_level
from edt_domain.mesh import build_glb
from fastapi import FastAPI, HTTPException, Query, Response
from fastapi.responses import FileResponse
from PIL import Image
from pydantic import BaseModel
from shapely.geometry import Point, Polygon
from sqlalchemy import select

from .event_models import Layout, LayoutRevision
from .layout_scope import read_floor
from .settings import REPO_ROOT, Settings
from .shared_designs import NO_CACHE, customer_models
from .storage import LocalStorage, workspace_key
from .team_props import installation_props
from .walkthrough import _build

LOGGER = logging.getLogger(__name__)
SCRIPT = REPO_ROOT / "tools/render_layout.py"
TIMEOUT_SECONDS = 600
ROUTE = "/v1/layouts/{layout_id}/revisions/{number}/render"
JPEG = {200: {"content": {"image/jpeg": {"schema": {"type": "string", "format": "binary"}}}}}
QUALITY = "quality-v3"


def render_directory(layout_id: uuid.UUID, revision: int, panorama: bool, stop: int = 0) -> str:
    directory = f"renders/{layout_id}/{revision}"
    if stop:
        directory += f"/point-{stop}"
    return directory + "/panorama" if panorama else directory


class RenderStatus(BaseModel):
    status: Literal["unavailable", "idle", "running", "ready", "failed"]
    detail: str | None = None
    legacy: bool | None = None


def blender_path() -> Path | None:
    configured = os.environ.get("EDT_BLENDER_PATH")
    if not configured and os.name != "nt":
        return None
    binary = Path(configured or "C:/tools/blender-4.3.2/blender.exe")
    return binary if binary.is_absolute() and binary.is_file() and SCRIPT.is_file() else None


@contextmanager
def slot(path: Path):
    """An OS lock is released on crash, so a pending marker alone never means running."""
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a+b") as handle:
        try:
            if os.name == "nt":
                import msvcrt

                handle.seek(0)
                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl

                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except (BlockingIOError, PermissionError):
            yield False
        else:
            yield True


def check_embedded_model(path: Path) -> None:
    """Only import GLB 2.0 files containing their own textures and buffers."""
    try:
        with path.open("rb") as stream:
            magic, version, total, size, kind = struct.unpack("<4sIII4s", stream.read(20))
            if (magic, version, total, kind) != (b"glTF", 2, path.stat().st_size, b"JSON") or not 0 < size <= total - 20:
                raise ValueError
            document = json.loads(stream.read(size).decode("utf-8"))
            for group in ("buffers", "images"):
                for entry in document.get(group, []):
                    if "uri" in entry and not entry["uri"].startswith("data:"):
                        raise ValueError
    except (ValueError, TypeError, AttributeError, struct.error, RecursionError) as exc:
        raise HTTPException(422, "외부 파일을 참조하지 않는 GLB 2.0 모델을 사용하세요.") from exc


def panorama_pose(layout, walk, index=0):
    # A panorama has a level horizon. Keep the recorded heading at image centre.
    stops = layout.tour or [walk.spawn]
    if not 0 <= index < len(stops):
        raise HTTPException(422, "저장된 투어 지점을 선택하세요.")
    stop = stops[index]
    if stop is None or not any(Polygon(p.outer, p.holes).covers(Point(stop.pos)) for p in walk.polygons):
        raise HTTPException(422, f"걸을 수 있는 위치에서 {index + 1}번 투어 지점을 지정하세요.")
    level = next((surface_level(zone, stop.pos) for zone in walk.walk_levels
                  if Polygon(zone.boundary).covers(Point(stop.pos))), 0.0)
    return {"pos": stop.pos, "heading_deg": stop.heading_deg, "pitch_deg": 0, "level_m": level}


def prepare(db, selected, storage, settings, folder, panorama=False, stop=0):
    geometry = selected.geometry.on_floor(selected.floor.id)
    specs = installation_props(db, selected.doc, selected.layout.venue_version.venue_id)
    layout, catalog = customer_models(db, selected.layout, selected.doc, specs, folder, storage,
                                      settings.prop_catalog_dir, copied={})
    for entry in catalog:
        check_embedded_model(folder / entry["glb"])
    walk = _build(geometry, layout)
    (folder / "room.glb").write_bytes(build_glb(geometry))
    scene = {"layout": layout.model_dump(mode="json"), "catalog": catalog,
             "geometry": geometry.model_dump(mode="json"), "walk": walk.model_dump(mode="json")}
    if panorama:
        scene["panorama"] = panorama_pose(layout, walk, stop)
    (folder / "scene.json").write_text(json.dumps(scene, ensure_ascii=False, allow_nan=False), encoding="utf-8")


def run_blender(binary: Path, folder: Path) -> None:
    with (folder / "blender.log").open("wb") as log:
        result = subprocess.run(
            [str(binary), "-b", "--factory-startup", "--disable-autoexec", "--python-exit-code", "1",
             "-P", str(SCRIPT), "--", str(folder)],
            cwd=folder, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT,
            timeout=TIMEOUT_SECONDS, check=False, env={**os.environ, "PYTHONUTF8": "1"},
        )
    if result.returncode:
        with (folder / "blender.log").open("rb") as log:
            log.seek(max(0, log.seek(0, os.SEEK_END) - 2048))
            LOGGER.error("Blender exit %s: %s", result.returncode, log.read().decode("utf-8", errors="replace"))
        raise RuntimeError("Blender render failed")


def render(resources: ExitStack, binary: Path, folder: Path, output: Path, storage: LocalStorage, key: str):
    with resources:
        try:
            run_blender(binary, folder)
            image = folder / "result.jpg"
            with Image.open(image, formats=("JPEG",)) as jpeg:
                if output.name == "panorama" and jpeg.width != 2 * jpeg.height:
                    raise ValueError("Expected a 2:1 equirectangular panorama")
                jpeg.load()
            image.replace(output / "result.jpg")
            (output / (QUALITY + ".pending")).replace(output / QUALITY)
            return
        except subprocess.TimeoutExpired:
            detail = "렌더링 제한 시간을 초과했습니다. 잠시 후 다시 시도하세요."
        except Exception:
            LOGGER.exception("Rendering layout revision failed")
            detail = "렌더링에 실패했습니다. 모델과 렌더러 설정을 확인한 후 다시 시도하세요."
        storage.write_bytes(key + "/failure.txt", detail.encode("utf-8"))


def status(output: Path) -> RenderStatus:
    # Old jobs also left job.lock after success. Only a pending quality marker
    # means a refresh started. Keep serving the previous JPEG during the job.
    cached = (output / "result.jpg").is_file()
    if cached and not (output / (QUALITY + ".pending")).exists():
        return RenderStatus(status="ready", legacy=not (output / QUALITY).is_file())
    if (output / "job.lock").exists():
        with slot(output / "job.lock") as free:
            if not free:
                return RenderStatus(status="running", legacy=cached)
            if (output / "result.jpg").is_file() and (output / QUALITY).is_file():
                return RenderStatus(status="ready", legacy=False)
            failure = output / "failure.txt"
            return RenderStatus(status="failed", legacy=cached, detail=failure.read_text(encoding="utf-8") if failure.is_file()
                                else "렌더링이 중단됐습니다. 다시 시도하세요.")
    if not blender_path():
        return RenderStatus(status="unavailable", detail="현재 서버에는 실사 렌더러가 설정되지 않았습니다.")
    return RenderStatus(status="idle")


def register(app: FastAPI, db_dependency, storage: LocalStorage, get_or_404, settings: Settings):
    def target(db, layout_id, number, panorama, stop):
        layout = get_or_404(db, Layout, layout_id)
        revision = db.execute(select(LayoutRevision.id, LayoutRevision.doc["tour"]).where(
            LayoutRevision.layout_id == layout_id, LayoutRevision.number == number,
        )).one_or_none()
        if revision is None:
            raise HTTPException(404, "배치 리비전을 찾을 수 없습니다")
        if stop and (not panorama or stop >= len(revision[1] or [])):
            raise HTTPException(422, "이 배치에 저장된 파노라마 투어 지점을 선택하세요.")
        # Preserve both legacy keys. Only additional stops get a new parent.
        key = workspace_key(db, render_directory(layout_id, number, panorama, stop))
        return layout, key, storage.path(key)

    @app.get(ROUTE)
    def render_status(layout_id: uuid.UUID, number: int, response: Response, db: db_dependency,
                      panorama: bool = False, stop: int = Query(0, ge=0)) -> RenderStatus:
        response.headers.update(NO_CACHE)
        return status(target(db, layout_id, number, panorama, stop)[2])

    @app.get(ROUTE + "/image", response_class=FileResponse, responses=JPEG)
    def render_image(layout_id: uuid.UUID, number: int, db: db_dependency, panorama: bool = False,
                     stop: int = Query(0, ge=0)):
        image = target(db, layout_id, number, panorama, stop)[2] / "result.jpg"
        if not image.is_file():
            raise HTTPException(404, "아직 렌더링된 이미지가 없습니다.", headers=NO_CACHE)
        return FileResponse(image, media_type="image/jpeg", headers=NO_CACHE)

    @app.post(ROUTE)
    def start_render(layout_id: uuid.UUID, number: int, response: Response, db: db_dependency,
                     panorama: bool = False, stop: int = Query(0, ge=0)) -> RenderStatus:
        response.headers.update(NO_CACHE)
        layout, key, output = target(db, layout_id, number, panorama, stop)
        current = status(output)
        if current.status in ("running", "unavailable") or (current.status == "ready" and not current.legacy):
            return current
        binary = blender_path()
        if not binary:
            return RenderStatus(status="unavailable", legacy=current.legacy, detail="현재 서버에는 실사 렌더러가 설정되지 않았습니다.")
        with ExitStack() as stack:
            if not stack.enter_context(slot(storage.path("renders/.gpu.lock"))):
                latest = status(output)
                if latest.status == "running":
                    return latest
                raise HTTPException(409, "다른 렌더링이 진행 중입니다. 잠시 후 다시 시도하세요.")
            if (output / "result.jpg").is_file() and (output / QUALITY).is_file():
                return RenderStatus(status="ready", legacy=False)
            if not stack.enter_context(slot(output / "job.lock")):
                # A parallel status check can briefly hold this lock. We already own the GPU.
                raise HTTPException(409, "렌더 상태를 확인 중입니다. 잠시 후 다시 시도하세요.")
            (output / "failure.txt").unlink(missing_ok=True)
            (output / (QUALITY + ".pending")).touch()
            folder = Path(stack.enter_context(TemporaryDirectory(dir=output)))
            try:
                prepare(db, read_floor(db, layout, number), storage, settings, folder, panorama, stop)
            except HTTPException as exc:
                storage.write_bytes(key + "/failure.txt", str(exc.detail).encode("utf-8"))
                raise
            resources = stack.pop_all()
            try:
                Thread(target=render, args=(resources, binary, folder, output, storage, key), daemon=False).start()
            except RuntimeError:
                resources.close()
                raise
        return RenderStatus(status="running", legacy=bool(current.legacy))
