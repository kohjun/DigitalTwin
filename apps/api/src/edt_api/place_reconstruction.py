"""One-time media discovery and analysis. Edits and saves replay an immutable snapshot."""
import hashlib
import logging
import os
import sqlite3
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from dataclasses import dataclass
from pathlib import Path
from threading import BoundedSemaphore
from typing import Literal

from edt_domain.layout_report import validate_layout
from edt_domain.schema import LayoutDoc, VenueGeometry
from pydantic import BaseModel, Field

from .place_coverage import coverage
from .place_drafts import DecorPreset, PlaceDraft
from .place_scene import compose
from .place_sources import Credit, Material, material, public_name, published_media

_LOG = logging.getLogger(__name__)
_SLOTS = BoundedSemaphore(2)


class OpeningEstimate(BaseModel):
    kind: Literal["window", "door"]
    side: Literal["left", "rear", "right"]
    width_m: float
    height_m: float
    sill_m: float
    views: int


class CameraEstimate(BaseModel):
    view: int
    yaw_deg: float
    assumed_lens: bool
    matches: int
    # Each baseline has its own arbitrary length. Never expose it as metres.
    direction: tuple[float, float, float] | None = None
    # Relative to the reference camera, in fractions of floor width and depth.
    floor_delta: tuple[float, float] | None = Field(default=None, exclude_if=lambda v: v is None)
    parallax_deg: float | None = None
    reprojection_px: float | None = None
    floor_matches: int = 0


class FloorCoverage(BaseModel):
    """Photo coverage of the walkable shell. CCW, hole-free rings in metres."""
    method: Literal["floor", "plan", "unregistered"]
    unseen: list[list[tuple[float, float]]]
    visible_percent: float
    rooms: int
    partitions: int
    columns: int
    connections: int
    shape: Literal["rectangle", "l", "u", "other"]


class Evidence(BaseModel):
    stair_candidates: list[tuple[float, float, float, float, float]] = Field(default_factory=list, exclude_if=lambda v: not v)
    measured_ceiling_m: float | None = Field(default=None, exclude_if=lambda v: v is None)
    measured_wall_m: float | None = Field(default=None, exclude_if=lambda v: v is None)
    status: Literal["applied", "missing", "unavailable", "unusable", "skipped", "busy"]
    sources: list[Credit] = Field(default_factory=list)
    candidates: int = 0
    reviewed: int = 0
    frames: int = 0
    views: int = 0
    landmarks: int = 0
    repeated: int = 0
    duplicates: int = 0
    observed: int = 0
    surface_views: int = 0
    openings: list[OpeningEstimate] = Field(default_factory=list)
    decor: list[DecorPreset] = Field(default_factory=list)
    omitted_decor: list[DecorPreset] = Field(default_factory=list, exclude_if=lambda v: not v)
    room_width_m: float | None = Field(default=None, exclude_if=lambda v: v is None)
    room_depth_m: float | None = Field(default=None, exclude_if=lambda v: v is None)
    measured_width_m: float | None = Field(default=None, exclude_if=lambda v: v is None)
    measured_depth_m: float | None = Field(default=None, exclude_if=lambda v: v is None)
    cameras: list[CameraEstimate] = Field(default_factory=list, exclude_if=lambda v: not v)
    floor_contacts: int = Field(default=0, exclude_if=lambda v: not v)
    floor_aspect: bool = Field(default=False, exclude_if=lambda v: not v)
    coverage: FloorCoverage | None = Field(default=None, exclude_if=lambda v: v is None)
    scaled: bool = False
    door_detected: bool = False
    aspect_estimated: bool = False
    partial: bool = False


class Snapshot(BaseModel):
    place: PlaceDraft
    geometry: VenueGeometry
    doc: LayoutDoc
    evidence: Evidence


def _baseline(place: PlaceDraft, evidence: Evidence) -> Snapshot:
    geometry, doc = place.generate()
    return Snapshot(place=place, geometry=geometry, doc=doc, evidence=evidence)


def _with_openings(geometry, doc, structure) -> tuple[VenueGeometry, list[OpeningEstimate]]:
    """Keep the original furniture, main entrance, aisle and spawn unmodified."""
    from .place_structure import fit
    floor = geometry.floors[0]
    fitted = fit(floor.spaces[0], structure.spans)
    if not fitted:
        return geometry, []
    openings = [*floor.openings, *(o for o, _ in fitted)]
    floor = floor.model_copy(update={"openings": openings})
    proposal = geometry.model_copy(update={"floors": [floor]})
    if validate_layout(proposal, doc).blocked:
        return geometry, []
    sides = {1: "right", 2: "rear", 3: "left"}
    return proposal, [OpeningEstimate(kind=o.kind, side=sides[o.edge_index], width_m=o.width_m,
                                      height_m=o.height_m, sill_m=o.sill_m or 0, views=n)
                      for o, n in fitted]


@dataclass(frozen=True)
class Discovery:
    files: list[Material]
    searched: bool = True
    partial: bool = False


def _commons(place: PlaceDraft) -> list[Material]:
    from .place_commons import find_media
    sources = []
    for file in find_media(place.name, place.address, place.floor_label):
        try:
            source = material(file, file.payload, file.suffix)
            if source.credit.url and source.credit.license_url:
                sources.append(source)
        except ValueError:
            continue
    return sources


def discover(place: PlaceDraft) -> Discovery:
    # An approved room package is self-contained. Never augment it with unverified
    # views of a different floor or building, or publish its name to search services.
    local = published_media(place)
    if local:
        return Discovery(local)
    if not public_name(place):
        return Discovery([], searched=False)
    providers = []
    if os.getenv("EDT_PLACE_COMMONS", "1") != "0":
        providers.append(_commons)
    if os.getenv("EDT_TOUR_API_KEY", "").strip():
        from .place_korea import find_media
        providers.append(find_media)
    if not providers:
        return Discovery([], searched=False)
    files, failed = [], False
    with ThreadPoolExecutor(max_workers=len(providers)) as pool:
        jobs = [pool.submit(provider, place) for provider in providers]
        # Consistent source order even when the two providers finish out of order.
        for job in jobs:
            try:
                files.extend(job.result())
            except (OSError, ValueError, RuntimeError):
                failed = True
    if failed and not files:
        raise OSError("공개 자료 조회 실패")
    return Discovery(files, partial=failed)


def analyze(place: PlaceDraft, sources: list[Material], *, partial: bool = False,
            private_upload: bool = False) -> Snapshot:
    plan = plan_credit = fusion = None
    scenes, credits = [], []
    structural = []
    frames = reviewed = duplicates = 0
    videos = plans = visuals = total_bytes = 0
    seen = set()
    model_failure = False
    for source in sources:
        digest = hashlib.sha256(source.payload).digest()
        if digest in seen:
            duplicates += 1
            continue
        seen.add(digest)
        is_video = source.credit.kind == "video"
        is_plan = source.credit.kind == "plan"
        if (total_bytes + len(source.payload) > 80 * 1024**2 or (is_video and videos >= 2)
                or (is_plan and plans >= 2) or (not is_plan and visuals >= 12)):
            partial = True
            continue
        total_bytes += len(source.payload)
        videos += is_video
        plans += is_plan
        visuals += not is_plan
        try:
            if is_plan:
                from .place_plan import analyze_plan
                estimate_size = "공개 실사용 규격" not in place.source_label and place.source_label != "사용자 수정"
                candidate = analyze_plan(source.payload, source.suffix, place.width_m, place.depth_m, estimate_size)
                if candidate and (not plan or (candidate.scaled, candidate.door_detected, len(candidate.rooms),
                                                len(candidate.items))
                                  > (plan.scaled, plan.door_detected, len(plan.rooms), len(plan.items))):
                    plan, plan_credit = candidate, source.credit
                if not candidate:
                    partial = True
            else:
                from .place_vision import analyze as detect
                view = detect(source.payload, source.suffix)
                frames += view.frame_count
                # Numbered storefront, food and product photos can accompany interior
                # photos in the same set. A palette alone cannot establish a room.
                kinds = {item.kind for frame in (view, *view.alternatives) for item in frame.items}
                if place.category != "reading":
                    kinds.discard("bookcase")
                if not kinds.difference({"plant", "tv"}):
                    # Empty corridors and rear walls can corroborate the shape
                    # of a furnished room. Never trust an isolated public shot.
                    if place.category != "outdoor" and view.structure.labels is not None:
                        structural.append((view, source.credit))
                    reviewed += 1
                    continue
                scenes.append(view)
                credits.append(source.credit)
            reviewed += 1
        except (OSError, ValueError, RuntimeError) as error:
            model_failure |= isinstance(error, RuntimeError) and not is_plan
            partial = True
    counts = {"candidates": len(sources), "reviewed": reviewed, "frames": frames, "duplicates": duplicates}
    furnished = len(scenes)
    # A user may supply an empty interior to furnish. Require a segmented wall
    # and floor/ceiling (Structure.labels), even when a drawing is also present.
    if structural and (not plan or (private_upload and not furnished)):
        for view, credit in structural:
            scenes.append(view)
            credits.append(credit)
    if not plan and not scenes:
        if private_upload and model_failure:
            raise RuntimeError("사진 인식 모델을 불러올 수 없습니다.")
        return _baseline(place, Evidence(status="unusable", **counts))
    if scenes:
        from .place_multiview import fuse
        fusion = fuse(scenes, base_aspect=place.width_m / place.depth_m,
                      calibrate_views=not plan and place.category != "outdoor")
        if (not plan and not fusion.floor_aspect and not any(i < furnished for i in fusion.used)
                and not (private_upload and not furnished)):
            if not furnished:
                return _baseline(place, Evidence(status="unusable", **counts))
            fusion = fuse(scenes[:furnished], base_aspect=place.width_m/place.depth_m)
    # A public plan can be of another room. Only a vetted room package may combine
    # imagery with its plan. Keep the photo hypothesis if the plan cannot be used.
    use_views = bool(fusion and not (plan_credit and "commons.wikimedia.org" in plan_credit.url))
    try:
        resolved, geometry, doc, observed = compose(place, plan, fusion.scene if use_views else None)
    except ValueError:
        if not (plan and fusion):
            return _baseline(place, Evidence(status="unusable", **counts))
        plan, plan_credit = None, None
        partial = use_views = True
        resolved, geometry, doc, observed = compose(place, None, fusion.scene)
    applied = [plan_credit] if plan_credit else []
    openings = []
    decor = []
    surface_views = 0
    if use_views:
        applied.extend(credits[i] for i in fusion.used)
        if place.category != "outdoor":
            surface_views = fusion.scene.structure.views
            floor = geometry.floors[0]
            if not plan and surface_views and len(floor.spaces) == 1 and len(floor.spaces[0].boundary) == 4:
                from .place_decor import decorate
                geometry, openings = _with_openings(geometry, doc, fusion.scene.structure)
                extra = decorate(geometry.floors[0], doc, fusion.scene.structure.decor)
                if extra:
                    proposal = doc.model_copy(update={"objects": [*doc.objects, *extra]})
                    if not validate_layout(geometry, proposal).blocked:
                        doc = proposal
                        decor = [o.model_preset for o in extra]
    cameras = fusion.cameras if use_views and not plan else ()
    floor_aspect = (bool(cameras) and fusion.floor_aspect and "공개 실사용 규격" not in place.source_label
                    and abs(resolved.width_m/resolved.depth_m - fusion.scene.aspect) < .01)
    contacts = sum(o.floor_uv is not None for o in fusion.scene.items) if cameras else 0
    mapped = (coverage(geometry.floors[0], fusion.scene if use_views else None, plan is not None)
              if place.category != "outdoor" else None)
    evidence = Evidence(status="applied", sources=applied, observed=observed, partial=partial, **counts,
                        coverage=mapped, stair_candidates=plan.stairs if plan else [],
                        measured_ceiling_m=plan.ceiling_m if plan and place.category != "outdoor" else None,
                        measured_wall_m=geometry.floors[0].wall_thickness_m,
                        cameras=list(cameras), floor_contacts=contacts, floor_aspect=floor_aspect,
                        surface_views=surface_views, openings=openings, decor=decor,
                        views=fusion.views if use_views else 0,
                        landmarks=fusion.landmarks if use_views else 0,
                        repeated=fusion.repeated if use_views else 0,
                        scaled=bool(plan and plan.scaled), door_detected=bool(plan and plan.door_detected),
                        aspect_estimated=not plan and resolved.width_m != place.width_m)
    return Snapshot(place=resolved, geometry=geometry, doc=doc, evidence=evidence)


class Reconstructions:
    """Only derived drafts are retained. Keys bind a result to its exact input and version."""

    def __init__(self, storage: Path):
        self.path = storage / "place-previews.sqlite3"

    def _db(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        db = sqlite3.connect(self.path, timeout=3)
        db.execute("CREATE TABLE IF NOT EXISTS previews (id TEXT PRIMARY KEY, created INTEGER, body TEXT)")
        return db

    @staticmethod
    def _cache_key(data: str, workspace_id: uuid.UUID | None) -> str:
        if workspace_id is not None:
            return "w-" + hashlib.sha256(f"{workspace_id}\0{data}".encode()).hexdigest()
        return hashlib.sha256(data.encode()).hexdigest()

    def _remember(self, result: Snapshot, *, workspace_id: uuid.UUID | None = None) -> str:
        data = result.model_dump_json()
        key = self._cache_key(data, workspace_id)
        now = int(time.time())
        with closing(self._db()) as db, db:
            db.execute("DELETE FROM previews WHERE created < ?", (now - 7 * 86400,))
            db.execute("INSERT OR REPLACE INTO previews VALUES(?,?,?)", (key, now, data))
            db.execute("DELETE FROM previews WHERE id IN "
                       "(SELECT id FROM previews ORDER BY created DESC, rowid DESC LIMIT -1 OFFSET 2000)")
        return key

    def load(self, key: str, place: PlaceDraft, *, workspace_id: uuid.UUID | None = None) -> Snapshot | None:
        with closing(self._db()) as db:
            row = db.execute("SELECT body FROM previews WHERE id = ? AND created >= ?",
                             (key, int(time.time()) - 7 * 86400)).fetchone()
        if row and self._cache_key(row[0], workspace_id) == key:
            result = Snapshot.model_validate_json(row[0])
            if result.place == place:
                return result
        return None

    def build(self, place: PlaceDraft) -> tuple[Snapshot, str | None]:
        if not _SLOTS.acquire(blocking=False):
            return _baseline(place, Evidence(status="busy")), None
        try:
            found = discover(place)
            if not found.files:
                return _baseline(place, Evidence(status="missing" if found.searched else "skipped")), None
            result = analyze(place, found.files, partial=found.partial)
            if result.evidence.status == "applied":
                return result, self._remember(result)
            return result, None
        except (OSError, sqlite3.Error):
            _LOG.warning("장소 자료 공급자 또는 초안 저장소에 연결할 수 없습니다.")
            return _baseline(place, Evidence(status="unavailable")), None
        except (ValueError, RuntimeError):
            return _baseline(place, Evidence(status="unusable")), None
        finally:
            _SLOTS.release()
