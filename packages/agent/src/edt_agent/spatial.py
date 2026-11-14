"""에이전트용 공간 조회: 현재 상태 요약, 위치 표현 해석, 빈자리 탐색.

좌표는 m 단위이고 x는 동쪽, y는 북쪽입니다. 시설물의 앞면은 회전 전 기준 -y 쪽입니다(commands.SIDE_NORMALS).
"""

from __future__ import annotations

import math
from dataclasses import dataclass

from edt_domain.commands import SIDE_NORMALS, apply_commands
from edt_domain.compiler import compile_space
from edt_domain.geometry import door_frame, footprint_polygon
from edt_domain.layout_report import validate_layout
from edt_domain.schema import LayoutDoc, LayoutObject, Point, RectFootprint, VenueGeometry
from shapely.affinity import rotate as rotate_geometry
from shapely.affinity import translate
from shapely.geometry import Point as ShapelyPoint
from shapely.geometry import Polygon, box

# apps/web/src/lib/catalog.ts와 같은 목록입니다. 한쪽을 바꾸면 다른 쪽도 바꿉니다.
CATALOG: dict[str, dict] = {
    "reception": {"label": "접수대", "size": (2.4, 0.7), "height_m": 1.0, "blocks_walking": True},
    "gate": {"label": "입장 게이트", "size": (1.2, 0.4), "height_m": 1.1, "blocks_walking": True},
    "queue_area": {"label": "대기 구역", "size": (4.0, 1.5), "height_m": 0.02, "blocks_walking": False},
    "booth": {"label": "부스", "size": (3.0, 2.0), "height_m": 2.4, "blocks_walking": True},
    "stage": {"label": "무대", "size": (6.0, 3.0), "height_m": 0.6, "blocks_walking": True},
    "photo_zone": {"label": "포토존", "size": (2.5, 2.5), "height_m": 2.2, "blocks_walking": True},
    "food": {"label": "음식 배부대", "size": (3.0, 1.0), "height_m": 1.1, "blocks_walking": True},
    "rest_area": {"label": "휴게 공간", "size": (4.0, 3.0), "height_m": 0.02, "blocks_walking": False},
    "table": {"label": "테이블", "size": (1.8, 0.75), "height_m": 0.75, "blocks_walking": True},
    "chair_row": {"label": "의자 열", "size": (3.0, 0.5), "height_m": 0.9, "blocks_walking": True},
    "hq": {"label": "운영본부", "size": (3.0, 2.0), "height_m": 1.1, "blocks_walking": True},
    "screen": {"label": "스크린", "size": (3.0, 0.3), "height_m": 2.5, "blocks_walking": True},
    "signage": {"label": "안내판", "size": (0.6, 0.1), "height_m": 1.8, "blocks_walking": True},
}
DESTINATION_TYPES = {"booth", "stage", "food", "photo_zone", "reception", "rest_area"}
ROLE_ALIASES = {
    "entrance": {"main_entrance", "entrance"},
    "main_entrance": {"main_entrance"},
    "exit": {"exit"},
    "emergency_exit": {"emergency_exit"},
}
RELATIONS = ("front", "back", "left", "right", "near", "center")
SEARCH_STEP_M = 0.5
MAX_VALIDATED = 12


def _r(value: float, digits: int = 2) -> float:
    return round(float(value), digits)


def _pt(point) -> list[float]:
    return [_r(point[0]), _r(point[1])]


def _bounds(geometry) -> list[float]:
    return [_r(v) for v in geometry.bounds]


@dataclass(frozen=True)
class Door:
    id: str
    space_id: str
    roles: tuple[str, ...]
    connects_to: str | None
    width_m: float
    center: Point
    inward: Point  # 공간 안쪽을 향하는 단위 벡터
    passable: bool

    @property
    def right(self) -> Point:
        """입구에서 안쪽을 바라볼 때 오른쪽."""
        fx, fy = self.inward
        return (fy, -fx)


def doors(venue: VenueGeometry, layout: LayoutDoc | None = None) -> list[Door]:
    floor = venue.floors[0]
    boundaries = {s.id: s.boundary for s in floor.spaces}
    states = {d.opening_id: d for d in layout.door_states} if layout else {}
    result = []
    for opening in floor.openings:
        if opening.kind != "door" or opening.space_id not in boundaries:
            continue
        frame = door_frame(boundaries[opening.space_id], opening)
        if frame is None:
            continue
        state = states.get(opening.id)
        roles = set(opening.roles)
        if state is not None and state.use is not None:
            roles = {r for r in roles if r == "emergency_exit"} | ({"entrance"} if "entry" in state.use else set()) | (
                {"exit"} if "exit" in state.use else set()
            )
        nx, ny = frame.normal
        result.append(
            Door(
                id=opening.id,
                space_id=opening.space_id,
                roles=tuple(sorted(roles)),
                connects_to=opening.connects_to,
                width_m=opening.width_m,
                center=frame.midpoint,
                inward=(-nx, -ny),
                passable=state.passable if state else opening.passable,
            )
        )
    return result


def _rect(item: LayoutObject) -> RectFootprint | None:
    return item.footprint if isinstance(item.footprint, RectFootprint) else None


def _object_frame(item: LayoutObject) -> tuple[Point, Point, Point, Point]:
    """중심, 앞면 법선, 앞에서 시설을 바라볼 때 오른쪽, (폭, 깊이)."""
    footprint = _rect(item)
    if footprint is None:
        shape = footprint_polygon(item.footprint)
        c = shape.centroid
        x0, y0, x1, y1 = shape.bounds
        return (c.x, c.y), (0.0, -1.0), (1.0, 0.0), (x1 - x0, y1 - y0)
    angle = math.radians(footprint.rotation_deg)
    cos, sin = math.cos(angle), math.sin(angle)
    lx, ly = SIDE_NORMALS["front"]
    front = (lx * cos - ly * sin, lx * sin + ly * cos)
    right = (cos, sin)  # 로컬 +x
    return footprint.center, front, right, footprint.size


def _service_summary(item: LayoutObject) -> dict | None:
    service = item.service
    if service is None:
        return None
    summary = {"mode": service.mode, "hours": [f"{h.start}-{h.end}" for h in service.hours], "source": service.source}
    if service.mode == "open":
        summary["density_target_pm2"] = service.density_target_pm2
    else:
        summary["units"] = service.units
        summary["capacity_per_unit"] = service.capacity_per_unit
    return summary


def describe_objects(layout: LayoutDoc) -> dict:
    objects = []
    for item in layout.objects:
        shape = footprint_polygon(item.footprint)
        footprint = _rect(item)
        objects.append(
            {
                "id": item.id,
                "type": item.type,
                "label": item.label,
                "center": _pt(footprint.center) if footprint else _pt((shape.centroid.x, shape.centroid.y)),
                "size": _pt(footprint.size) if footprint else None,
                "rotation_deg": _r(footprint.rotation_deg) if footprint else None,
                "bounds": _bounds(shape),
                "height_m": item.height_m,
                "blocks_walking": item.blocks_walking,
                "service": _service_summary(item),
            }
        )
    zones = [
        {"id": z.id, "label": z.label, "bounds": _bounds(Polygon(z.polygon)), "area_m2": _r(Polygon(z.polygon).area)} for z in layout.zones
    ]
    return {
        "objects": objects,
        "zones": zones,
        "staff_count": len(layout.staff),
        "door_states": [d.model_dump(mode="json") for d in layout.door_states],
        "min_aisle_m": layout.min_aisle_m,
    }


def describe_venue(venue: VenueGeometry, layout: LayoutDoc) -> dict:
    floor = venue.floors[0]
    spaces = [
        {"id": s.id, "name": s.name, "bounds": _bounds(Polygon(s.boundary)), "area_m2": _r(Polygon(s.boundary).area), "clear_height_m": s.clear_height_m}
        for s in floor.spaces
    ]
    door_list = [
        {
            "id": d.id,
            "space_id": d.space_id,
            "roles": list(d.roles),
            "connects_to": d.connects_to,
            "width_m": d.width_m,
            "center": _pt(d.center),
            "inward": _pt(d.inward),
            "right_when_facing_in": _pt(d.right),
            "passable": d.passable,
        }
        for d in doors(venue, layout)
    ]
    compiled = compile_space(venue, layout)
    return {
        "coordinates": "m, x=동쪽, y=북쪽. 사각형은 center와 size(폭, 깊이), rotation_deg는 반시계 방향",
        "spaces": spaces,
        "doors": door_list,
        "columns": [{"id": c.id, "bounds": _bounds(footprint_polygon(c.footprint))} for c in floor.columns],
        "fixed_objects": [{"id": f.id, "kind": f.kind, "bounds": _bounds(footprint_polygon(f.footprint))} for f in floor.fixed_objects],
        "no_go_zones": [{"id": z.id, "reason": z.reason, "bounds": _bounds(Polygon(z.boundary))} for z in floor.no_go_zones],
        "safety_assets": [{"id": a.id, "kind": a.kind, "position": _pt(a.position)} for a in floor.safety_assets],
        "walkable_area_m2": None if compiled.walkable is None else _r(compiled.walkable.area),
        "min_aisle_m": layout.min_aisle_m,
        "catalog": [
            {"type": t, **spec, "size": list(spec["size"]), "visited_by_participants": t in DESTINATION_TYPES} for t, spec in CATALOG.items()
        ],
    }


# 위치 해석 ---------------------------------------------------------------------


def _offset(origin: Point, *moves: tuple[Point, float]) -> Point:
    x, y = origin
    for (dx, dy), length in moves:
        x, y = x + dx * length, y + dy * length
    return (x, y)


def _inside(venue: VenueGeometry, point: Point) -> str | None:
    for space in venue.floors[0].spaces:
        if Polygon(space.boundary).covers(ShapelyPoint(point)):
            return space.id
    return None


def resolve_location(venue: VenueGeometry, layout: LayoutDoc, ref: str, relation: str, distance_m: float | None = None) -> dict:
    """"입구 오른쪽 3m" 같은 표현을 좌표 후보로 바꿉니다.

    문 기준은 문에서 공간 안쪽을 바라본 방향입니다. 시설 기준은 시설 앞면에서 시설을 바라본 방향입니다.
    """
    if relation not in RELATIONS:
        return {"error": f"relation은 {', '.join(RELATIONS)} 중 하나입니다"}
    candidates: list[dict] = []
    door_list = doors(venue, layout)
    spaces = {s.id: Polygon(s.boundary) for s in venue.floors[0].spaces}
    matched_doors = [d for d in door_list if d.id == ref or (ref in ROLE_ALIASES and set(d.roles) & ROLE_ALIASES[ref])]
    objects = {o.id: o for o in layout.objects}
    zones = {z.id: z for z in layout.zones}

    if matched_doors:
        # 큰 공간으로 들어가는 문을 먼저 둡니다.
        for door in sorted(matched_doors, key=lambda d: -spaces[d.space_id].area):
            depth = distance_m if relation == "front" and distance_m is not None else 2.0
            side = distance_m if relation in ("left", "right") and distance_m is not None else door.width_m / 2 + 2.5
            match relation:
                case "front" | "near" | "center":
                    point = _offset(door.center, (door.inward, depth))
                    rule = f"문 중앙에서 안쪽으로 {depth:g}m"
                case "right" | "left":
                    sign = 1 if relation == "right" else -1
                    point = _offset(door.center, (door.inward, 1.5), (door.right, sign * side))
                    rule = f"문에서 안쪽을 바라본 기준 {'오른쪽' if sign > 0 else '왼쪽'}으로 {side:g}m, 안쪽으로 1.5m"
                case "back":
                    continue
            candidates.append({"point": _pt(point), "space_id": _inside(venue, point), "basis": door.id, "rule": rule, "facing": _pt(door.inward)})
        if not candidates:
            return {"error": "문 뒤쪽은 공간 밖입니다. front, left, right, near 중에서 고르세요"}
    elif ref in objects:
        item = objects[ref]
        center, front, right, (w, d) = _object_frame(item)
        gap = distance_m if distance_m is not None else 1.5
        match relation:
            case "front" | "near":
                point, rule = _offset(center, (front, d / 2 + gap)), f"앞면에서 {gap:g}m"
            case "back":
                point, rule = _offset(center, (front, -(d / 2 + gap))), f"뒷면에서 {gap:g}m"
            case "right" | "left":
                sign = 1 if relation == "right" else -1
                point = _offset(center, (right, sign * (w / 2 + gap)))
                rule = f"앞에서 시설을 바라본 기준 {'오른쪽' if sign > 0 else '왼쪽'} 옆면에서 {gap:g}m"
            case "center":
                point, rule = center, "시설 중심"
        candidates.append({"point": _pt(point), "space_id": _inside(venue, point), "basis": ref, "rule": rule, "facing": _pt(front)})
    elif ref in zones or ref in spaces or ref == "center":
        shape = Polygon(zones[ref].polygon) if ref in zones else spaces.get(ref) or max(spaces.values(), key=lambda p: p.area)
        c = shape.centroid
        if relation not in ("center", "near"):
            return {"error": "구역과 공간은 center 또는 near만 지원합니다"}
        candidates.append({"point": _pt((c.x, c.y)), "space_id": _inside(venue, (c.x, c.y)), "basis": ref, "rule": "중심", "facing": None})
    else:
        return {"error": f"기준을 찾을 수 없습니다: {ref}. 문 ID, 역할(entrance, main_entrance, exit, emergency_exit), 시설 ID, 구역 ID, 공간 ID, center 중 하나입니다"}

    inside = [c for c in candidates if c["space_id"] is not None]
    candidates = inside or [{**c, "warning": "공간 밖 좌표입니다"} for c in candidates]
    note = "후보가 여럿이면 각각을 선택지로 제안해 사용자가 미리보기에서 고르게 하세요" if len(candidates) > 1 else None
    return {"candidates": candidates, "note": note}


# 빈자리 탐색 -------------------------------------------------------------------


def _issue_keys(layout_report) -> set[tuple[str, str | None]]:
    return {(i.code, i.ref) for i in layout_report.issues}


def find_free_space(
    venue: VenueGeometry,
    layout: LayoutDoc,
    size: Point,
    rotation_deg: float = 0.0,
    near: Point | None = None,
    within: str | None = None,
    clearance_m: float | None = None,
    count: int = 3,
    blocks_walking: bool = True,
) -> dict:
    """size 크기 시설을 놓아도 새 오류와 통로 경고가 생기지 않는 중심 좌표 후보를 찾습니다."""
    compiled = compile_space(venue, layout)
    if compiled.walkable is None:
        return {"error": "보행 영역을 만들 수 없습니다. 먼저 배치 오류를 해결하세요"}
    clearance = layout.min_aisle_m if clearance_m is None else clearance_m
    region = compiled.walkable
    if within:
        zones = {z.id: Polygon(z.polygon) for z in layout.zones}
        spaces = {s.id: Polygon(s.boundary) for s in venue.floors[0].spaces}
        target = zones.get(within) or spaces.get(within)
        if target is None:
            return {"error": f"within은 구역 ID나 공간 ID여야 합니다: {within}"}
        region = region.intersection(target)
    w, d = size
    template = rotate_geometry(box(-w / 2, -d / 2, w / 2, d / 2), rotation_deg, origin=(0, 0))
    radius = math.hypot(w, d) / 2
    x0, y0, x1, y1 = region.bounds
    inner = region.buffer(-clearance, join_style="mitre")
    entry_aprons = [ShapelyPoint(p) for portal in compiled.portals for p in portal.spawn_points]
    spots: list[tuple[float, Point]] = []
    y = y0 + d / 2
    while y <= y1 - d / 2 + 1e-9:
        x = x0 + w / 2
        while x <= x1 - w / 2 + 1e-9:
            shape = translate(template, x, y)
            if not inner.is_empty and inner.covers(shape):
                if near is not None:
                    score = math.dist((x, y), near)
                else:
                    # 기준점이 없으면 벽과 다른 시설에서 여유가 큰 곳을 먼저 봅니다.
                    score = -region.exterior.distance(ShapelyPoint(x, y)) if isinstance(region, Polygon) else 0.0
                if not any(a.distance(ShapelyPoint(x, y)) < radius + 2.0 for a in entry_aprons):
                    spots.append((score, (round(x, 2), round(y, 2))))
            x += SEARCH_STEP_M
        y += SEARCH_STEP_M
    spots.sort(key=lambda s: s[0])

    before = validate_layout(venue, layout)
    baseline = _issue_keys(before)
    found: list[dict] = []
    # 이미 통로가 좁은 배치안에서는 어디에 놓아도 새 통로 경고가 생길 수 있습니다. 새 오류가 없는 자리는 경고와 함께 따로 돌려줍니다.
    warned: list[dict] = []
    checked = 0
    probe_id = "__probe__"
    for _, center in spots:
        if len(found) >= count or checked >= MAX_VALIDATED:
            break
        if any(math.dist(center, f["center"]) < max(w, d) for f in [*found, *warned]):
            continue
        checked += 1
        probe = LayoutObject(
            id=probe_id,
            type="booth",
            label="후보",
            footprint=RectFootprint(shape="rect", center=center, size=size, rotation_deg=rotation_deg),
            height_m=0.5,
            blocks_walking=blocks_walking,
        )
        report = validate_layout(venue, layout.model_copy(update={"objects": [*layout.objects, probe]}))
        new = [i for i in report.issues if (i.code, i.ref) not in baseline]
        if (report.blocked and not before.blocked) or any(i.severity == "error" for i in new):
            continue
        spot = {"center": list(center), "distance_to_near_m": _r(math.dist(center, near)) if near else None}
        if new:
            if len(warned) < count:
                warned.append({**spot, "new_warnings": [f"{i.code} {i.message.replace(probe.label, '새 시설')}" for i in new]})
            continue
        found.append(spot)
    note = None
    if not found:
        note = "새 경고 없이 놓을 자리가 없습니다. 크기나 여유 폭을 줄이거나 다른 시설을 옮기는 안을 검토하세요"
        if warned:
            note += ". candidates_with_warnings는 새 오류는 없지만 통로 경고가 생기는 자리입니다. 쓰려면 경고를 사용자에게 알리세요"
    return {
        "candidates": found,
        "candidates_with_warnings": [] if found else warned,
        "existing_warnings": len([i for i in before.issues if i.severity == "warning"]),
        "size": list(size),
        "rotation_deg": rotation_deg,
        "clearance_m": clearance,
        "note": note,
    }


# 제안 검증 ---------------------------------------------------------------------


def _changes(before: LayoutDoc, after: LayoutDoc) -> dict:
    old = {o.id: o for o in before.objects}
    new = {o.id: o for o in after.objects}
    return {
        "added": [i for i in new if i not in old],
        "removed": [i for i in old if i not in new],
        "modified": [i for i in new if i in old and new[i] != old[i]],
        "zones_added": [z.id for z in after.zones if z.id not in {x.id for x in before.zones}],
        "zones_removed": [z.id for z in before.zones if z.id not in {x.id for x in after.zones}],
        "other": [k for k in ("staff", "door_states", "min_aisle_m") if getattr(before, k) != getattr(after, k)],
    }


def dry_run(venue: VenueGeometry, layout: LayoutDoc, commands: list) -> dict:
    """명령을 저장하지 않고 적용해 보고, 원래 배치안 대비 새로 생긴 문제와 해결된 문제를 돌려줍니다."""
    after = apply_commands(layout, commands)
    before_report = validate_layout(venue, layout)
    after_report = validate_layout(venue, after)
    key = lambda i: (i.code, i.ref, i.message)
    old = {key(i) for i in before_report.issues}
    current = {key(i) for i in after_report.issues}
    issue = lambda i: {"code": i.code, "severity": i.severity, "message": i.message, "ref": i.ref}
    return {
        "doc": after,
        "report": after_report,
        "summary": {
            "blocked": after_report.blocked,
            "new_issues": [issue(i) for i in after_report.issues if key(i) not in old],
            "resolved_issues": [issue(i) for i in before_report.issues if key(i) not in current],
            "remaining_errors": [issue(i) for i in after_report.issues if i.severity == "error"],
            "walkable_area_m2": {"before": before_report.walkable_area_m2, "after": after_report.walkable_area_m2},
            "changes": _changes(layout, after),
        },
    }
