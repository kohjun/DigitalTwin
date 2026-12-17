"""Non-destructive measurement and region-guided furniture proposals."""
from typing import Annotated, Literal

from edt_domain.geometry import footprint_polygon
from edt_domain.layout_report import validate_layout
from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field
from shapely.geometry import box

from .place_actions import editable_area
from .place_alignment import Point
from .place_reconstruction import Snapshot
from .places import PlacePreview, PlaceSketch


class Refinement(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    sketch: PlaceSketch
    ceiling_m: float | None = Field(default=None, ge=2.1, le=12, strict=True)
    wall_thickness_m: float | None = Field(default=None, ge=.05, le=.6, strict=True)
    observation: PlaceSketch | None = None
    region: tuple[Point, Point] | None = None
    turn: Literal[0, 90, 180, 270] = 0
    keepout: list[Annotated[list[Point], Field(min_length=3, max_length=512)]] = Field(default_factory=list, max_length=16)


class RefinedPreview(BaseModel):
    preview: PlacePreview
    added: int
    skipped: int


def _measure(source: Snapshot, request: Refinement) -> Snapshot:
    ceiling, wall = request.ceiling_m, request.wall_thickness_m
    if ceiling is None and wall is None:
        return source
    floor = source.geometry.floors[0]
    rooms = floor.spaces
    if not any(not r.is_outdoor for r in rooms):
        raise HTTPException(422, "실내 층에서 천장 높이와 벽 두께를 지정하세요.")
    evidence, doc = source.evidence, source.doc
    if ceiling is not None:
        if any((o.sill_m or 0) + o.height_m > ceiling + 1e-6 for o in floor.openings):
            raise HTTPException(422, "천장 높이가 문이나 창문보다 낮습니다. 실측 높이를 확인하세요.")
        updated_rooms = [r if r.is_outdoor else r.model_copy(update={
            "ceiling_m": ceiling, "clear_height_m": min(ceiling, r.clear_height_m)
            if r.clear_height_m < r.ceiling_m else ceiling,
        }) for r in rooms]
        # Auto lighting belongs to a particular room. Keep its drop from the
        # usable ceiling, including a cove rail's deliberate gap below it.
        rises = {str(i): updated_rooms[i].clear_height_m - min(room.clear_height_m, room.ceiling_m)
                 for i, room in enumerate(rooms) if not room.is_outdoor}
        objects = []
        for item in doc.objects:
            rise = rises.get(item.id.split("_", 2)[1]) if item.id.startswith("style_") else None
            if rise is not None and item.model_preset in ("pendant_lamp", "flush_light", "cove_light"):
                base = item.mount_offset_m + rise
            elif item.model_preset == "pendant_lamp" and item.mount_offset_m:
                base = ceiling - item.height_m
            else:
                base = None
            if base is not None:
                clearance = 1.85 if item.model_preset == "cove_light" else 2.1
                if base < clearance - 1e-6:
                    raise HTTPException(422, "천장을 낮추면 조명이 통로를 가립니다. 조명을 먼저 확인하세요.")
                item = item.model_copy(update={"mount_offset_m": round(base, 5)})
            if item.mount_offset_m + item.height_m > ceiling + 1e-6:
                raise HTTPException(422, f"천장보다 높은 집기가 있습니다. {item.label}의 높이를 확인하세요.")
            objects.append(item)
        if any(o.height_m and o.height_m > ceiling for o in floor.fixed_objects):
            raise HTTPException(422, "고정 집기보다 천장이 낮습니다.")
        rooms = updated_rooms
        doc = doc.model_copy(update={"objects": objects})
        evidence = evidence.model_copy(update={"measured_ceiling_m": ceiling})
    if wall is not None:
        evidence = evidence.model_copy(update={"measured_wall_m": wall})
    updated = floor.model_copy(update={"spaces": rooms, "wall_thickness_m": wall or floor.wall_thickness_m})
    geometry = source.geometry.model_copy(update={"floors": [updated]})
    return source.model_copy(update={"geometry": geometry, "doc": doc, "evidence": evidence})


def _bounds(snapshot):
    points = [p for s in snapshot.geometry.floors[0].spaces for p in s.boundary]
    xs, ys = zip(*points, strict=True)
    return (min(xs), min(ys)), (max(xs), max(ys))


def _supplement(source: Snapshot, observation: Snapshot, request: Refinement):
    if (observation.evidence.status != "applied" or not observation.evidence.sources
            or any(c.kind not in ("photo", "video") for c in observation.evidence.sources)):
        raise HTTPException(422, "추가 촬영한 실내 사진이나 영상을 사용하세요.")
    (left, bottom), (right, top) = _bounds(source)
    (x0, y0), (x1, y1) = request.region or ((left, bottom), (right, top))
    if not (left <= x0 < x1 <= right and bottom <= y0 < y1 <= top):
        raise HTTPException(422, "도면 안에서 보정할 범위를 지정하세요.")
    free = editable_area(source, request.keepout).intersection(box(x0, y0, x1, y1))
    (ax, ay), (bx, by) = _bounds(observation)
    objects = list(source.doc.objects)
    ids = {o.id for o in objects}
    occupied = [footprint_polygon(o.footprint) for o in objects if o.blocks_walking]
    added = skipped = 0
    for item in observation.doc.objects:
        fp = item.footprint
        if not item.id.startswith("observed_") or fp.shape != "rect" or not item.blocks_walking:
            continue
        # The operator specifies the photographed rectangle and orientation.
        # Map contact points only. Keep physical object sizes and the original
        # visibility mask, since no camera-to-plan registration is implied.
        u, v = (fp.center[0]-ax)/(bx-ax), (fp.center[1]-ay)/(by-ay)
        for _ in range(request.turn//90):
            u, v = 1-v, u
        center = (round(x0+u*(x1-x0), 5), round(y0+v*(y1-y0), 5))
        mapped = fp.model_copy(update={"center": center, "rotation_deg": (fp.rotation_deg+request.turn+180)%360-180})
        shape = footprint_polygon(mapped)
        if (len(objects) >= 256 or not free.covers(shape)
                or any(shape.distance(other) < .05 for other in occupied)):
            skipped += 1
            continue
        serial = len(objects)
        while f"supplement_{serial}" in ids:
            serial += 1
        key = f"supplement_{serial}"
        ids.add(key)
        label = item.label.split(" · ")[0] + " · 추가 촬영 추정"
        objects.append(item.model_copy(update={"id": key, "label": label, "footprint": mapped}))
        occupied.append(shape)
        added += 1
    return source.model_copy(update={"doc": source.doc.model_copy(update={"objects": objects})}), added, skipped


def refine(source: Snapshot, observation: Snapshot | None, request: Refinement):
    if len(source.geometry.floors) != 1:
        raise HTTPException(422, "보정할 층을 하나만 선택하세요.")
    result = _measure(source, request)
    added = skipped = 0
    if observation:
        result, added, skipped = _supplement(result, observation, request)
    if (result == source and request.sketch.measured_width_m is None and request.sketch.measured_depth_m is None):
        if observation:
            raise HTTPException(422, "추가할 가구가 없습니다. 기존 배치와 겹치지 않는 구역이나 다른 각도의 사진을 선택하세요.")
        raise HTTPException(422, "새 실측값이나 사진을 입력하세요.")
    report = validate_layout(result.geometry, result.doc)
    if report.blocked:
        raise HTTPException(422, next(issue.message for issue in report.issues if issue.severity == "error"))
    return result, added, skipped
