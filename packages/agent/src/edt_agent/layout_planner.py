"""행사 목적별로 가구 묶음의 자리를 탐색한다. 원본과 운영 시설의 좌표는 고정한다."""

from __future__ import annotations

import math

import shapely
from edt_domain.compiler import compile_space
from edt_domain.geometry import footprint_polygon
from edt_domain.layout_report import LayoutReport, validate_layout
from edt_domain.schema import LayoutDoc, LayoutObject, OpenService, RectFootprint, VenueGeometry
from shapely.geometry import LineString, Point, Polygon
from shapely.ops import unary_union

from .spatial import CATALOG, DESTINATION_TYPES

# 목표 좌석 비율은 행사 운영 가정이다. 실제 확보한 접근 가능 좌석만 반환한다.
_PROGRAM = {
    "party": ("photo_zone", 0.7),
    "wedding": ("stage", 1.0),
    "exhibition": ("booth", 0.35),
    "sports": ("stage", 0.5),
    "festival": ("food", 0.3),
}
_LIMIT = 24  # 큰 야외 도면에서도 한 번의 제안이 추가하는 가구 묶음 수를 제한한다.


def available_furniture_area(venue, layout, space, *, relocating=False):
    floor = venue.floors[0]
    rooms = [Polygon(s.boundary) for s in floor.spaces if s.kind not in ("corridor", "stairs", "hallway")]
    # 건물 밖 출입구 완충 영역은 보행 영역에 포함돼 있으므로 방 경계로 다시 자른다.
    area = space.walkable.intersection(unary_union(rooms))
    reserved = [p.apron for p in space.portals] + list(space.door_passages)
    reserved.extend(Polygon(z.boundary) for z in floor.floor_zones)
    reserved.extend(Point(s.position).buffer(0.3) for s in layout.staff)
    reserved.extend(Point(asset.position).buffer(0.15) for asset in floor.safety_assets)
    # 폴리곤에서 폭 없는 선을 빼면 영역이 그대로 남는다. 동선과 대기열은 폭을 먼저 만든다.
    reserved.extend(LineString(path.points).buffer(0.01) for path in layout.aisle_paths)
    furniture = [footprint_polygon(item.footprint) for item in layout.objects]
    for item in layout.objects:
        if isinstance(item.service, OpenService):
            reserved.append(Polygon(item.service.area))
        elif item.service:
            reserved.append(LineString([item.service.access_point, *item.service.queue.path]).buffer(0.3))
    if relocating:
        # Existing furniture may stand against a wall. Protect circulation features
        # here and verify the widths of the actual routes on the finished floor.
        circulation = unary_union(reserved).buffer(layout.min_aisle_m, join_style="mitre")
        return area.difference(circulation).difference(unary_union(furniture)).buffer(-0.05, join_style="mitre")
    return area.difference(unary_union(reserved + furniture)).buffer(-layout.min_aisle_m, join_style="mitre")


def _spots(region, width, depth):
    """외곽선·기둥·예약 영역과 겹치지 않는 가구 묶음의 후보 중심을 일괄 계산한다."""
    if region.is_empty:
        return []
    x0, y0, x1, y1 = region.bounds
    cols = min(72, math.floor((x1 - x0 - width) / 0.35))
    rows = min(72, math.floor((y1 - y0 - depth) / 0.35))
    if cols < 0 or rows < 0:
        return []
    grid = [
        (round(x0 + width / 2 + (x1 - x0 - width) * (i / cols if cols else 0.5), 3),
         round(y0 + depth / 2 + (y1 - y0 - depth) * (j / rows if rows else 0.5), 3))
        for i in range(cols + 1) for j in range(rows + 1)
    ]
    boxes = shapely.box(*[[p[axis] + offset for p in grid] for axis, offset in
                          ((0, -width / 2), (1, -depth / 2), (0, width / 2), (1, depth / 2))])
    shapely.prepare(region)
    return [grid[i] for i in shapely.covers(region, boxes).nonzero()[0]]


def preserves_layout_constraints(before: LayoutReport, after: LayoutReport, added_seats: int) -> bool:
    original = {(i.code, i.ref, i.message) for i in before.issues}
    if after.blocked or any((i.code, i.ref, i.message) not in original for i in after.issues):
        return False
    if any(row.meets_minimum and not other.meets_minimum for row, other in zip(before.aisle_paths, after.aisle_paths, strict=True)):
        return False
    if any(row.status == "clear" and other.status != "clear" for row, other in zip(before.sightlines, after.sightlines, strict=True)):
        return False
    previous_contacts = {(d.opening_id, h.ref) for d in before.door_sweeps or [] for leaf in d.leaves for h in leaf.contacts}
    if any((d.opening_id, h.ref) not in previous_contacts for d in after.door_sweeps or [] for leaf in d.leaves for h in leaf.contacts):
        return False
    original_seats = before.seat_access.reachable if before.seat_access else 0
    reachable = after.seat_access.reachable if after.seat_access else 0
    return reachable >= original_seats + added_seats


def _item(ids, kind, label, center, size, *, angle=0, seats=None):
    ident = f"plan-{len(ids) + 1}"
    while ident in ids:
        ident += "x"
    ids.add(ident)
    return LayoutObject(
        id=ident, label=label, type=kind, model_preset="table_party" if kind == "table" else kind,
        footprint=RectFootprint(shape="rect", center=center, size=size, rotation_deg=angle),
        height_m=CATALOG[kind]["height_m"], seat_count=seats, seat_access_edge=2 if seats else None,
    )


def plan_layouts(venue: VenueGeometry, layout: LayoutDoc, *, kind: str, participants: int) -> list[dict]:
    """공간·좌석 접근 검사를 통과한 서로 다른 후보만 반환한다. 공간이 부족하면 빈 목록도 가능하다."""
    if kind not in _PROGRAM or participants < 1 or (not layout.floor_id and len(venue.floors) != 1):
        return []
    venue = venue.on_floor(layout.floor_id)
    before = validate_layout(venue, layout)
    space = compile_space(venue, layout)
    if before.blocked or space.walkable is None:
        return []
    area = available_furniture_area(venue, layout, space)
    if area.is_empty:
        return []
    program, fraction = _PROGRAM[kind]
    objects = list(layout.objects)
    ids = {item.id for item in objects}
    if not any(o.type != "reception" and (o.service or o.type in DESTINATION_TYPES) for o in objects):
        # 빈 도면도 실제 방문 목적지가 있어야 시뮬레이션을 실행할 수 있다.
        catalog = CATALOG[program]
        choices = _spots(area, *catalog["size"])
        if not choices:
            return []
        midpoint = area.centroid.x
        center = max(choices, key=lambda p: (p[1], -abs(p[0] - midpoint)))
        anchor = _item(ids, program, catalog["label"], center, catalog["size"])
        objects.append(anchor)
        area = area.difference(footprint_polygon(anchor.footprint).buffer(layout.min_aisle_m, join_style="mitre"))
    if area.is_empty:
        return []

    existing = before.seat_access.reachable if before.seat_access else 0
    center = area.centroid.coords[0]
    stage = next((footprint_polygon(o.footprint).centroid.coords[0] for o in objects if o.type == "stage"), None)
    results = []
    # 앞쪽에 모으기, 중앙 비우기, 여러 구역으로 분산하기를 서로 다른 목적함수로 탐색한다.
    for strategy, title, ratio in [(0, "대화형 테이블", fraction), (1, "중앙 통로형", fraction), (2, "좌석 우선형", 1.0)]:
        target = math.ceil(participants * ratio) - existing
        if target <= 0:
            continue
        dining = strategy == 0 or (strategy == 1 and kind in ("party", "wedding"))
        group_size = 6 if dining else 5
        width, depth = (1.8, 2.1) if dining else (round(min(group_size, target) * 0.56, 2), 0.55)
        centers = _spots(area, width, depth)
        if strategy == 0:
            centers.sort(key=lambda p: math.dist(p, center))
        elif strategy == 1:
            centers = [p for p in centers if abs(p[0] - center[0]) >= (width + layout.min_aisle_m) / 2]
            centers.sort(key=lambda p: (-abs(p[0] - center[0]), p[1]))
        else:
            centers.sort(key=lambda p: (math.dist(p, stage), p[0]) if stage else (-p[1], p[0]))

        groups = []
        for x, y in centers:
            if any(abs(x - sx) < width + layout.min_aisle_m and abs(y - sy) < depth + layout.min_aisle_m for sx, sy in groups):
                continue
            groups.append((x, y))
            if len(groups) >= min(_LIMIT, math.ceil(target / group_size)):
                break
        if not groups:
            continue
        # 일곱 명을 6+1인 테이블로 나누지 않고 4+3으로 배분한다.
        base, extra = divmod(min(target, len(groups) * group_size), len(groups))
        counts = [base + int(index < extra) for index in range(len(groups))]
        remaining = target - sum(counts)
        if strategy == 2 and remaining > 0 and len(groups) < _LIMIT:
            # 온전한 열이 안 들어갈 때 남는 폭에 맞는 짧은 열도 탐색한다.
            for n in range(min(remaining, group_size - 1), 0, -1):
                row_width = round(n * 0.56, 2)
                for x, y in _spots(area, row_width, depth):
                    if remaining < n or len(groups) == _LIMIT:
                        break
                    if all(abs(x - sx) >= (row_width + count * 0.56) / 2 + layout.min_aisle_m
                           or abs(y - sy) >= depth + layout.min_aisle_m
                           for (sx, sy), count in zip(groups, counts, strict=True)):
                        groups.append((x, y))
                        counts.append(n)
                        remaining -= n
                if not remaining or len(groups) == _LIMIT:
                    break
        used = ids.copy()
        additions = []
        for index, ((x, y), seats) in enumerate(zip(groups, counts, strict=True)):
            if dining:
                additions.append(_item(used, "table", f"교류 테이블 {index + 1}", (x, y), (1.8, 0.8)))
                for sign, count in [(1, (seats + 1) // 2), (-1, seats // 2)]:
                    if count:
                        additions.append(_item(used, "chair_row", f"테이블 {index + 1} · {count}석",
                                               (x, round(y + sign * 0.76, 3)), (round(count * 0.56, 2), 0.55),
                                               angle=0 if sign == 1 else 180, seats=count))
            else:
                additions.append(_item(used, "chair_row", f"객석 {index + 1}열 · {seats}석",
                                       (x, y), (round(seats * 0.56, 2), 0.55), angle=180 if stage and y < stage[1] else 0, seats=seats))
        if not additions:
            continue
        candidate = layout.model_copy(update={"objects": [*objects, *additions]})
        if any(r["layout"] == candidate for r in results):
            continue
        report = validate_layout(venue, candidate)
        if not preserves_layout_constraints(before, report, sum(o.seat_count or 0 for o in additions)):
            continue
        seats = report.seat_access.reachable
        detail = f"{'테이블' if dining else '객석'} {len(groups)}묶음 · 접근 가능 {seats}석 / 참가자 {participants}명"
        results.append({"title": title, "detail": detail, "layout": candidate, "seats": seats})
    return results
