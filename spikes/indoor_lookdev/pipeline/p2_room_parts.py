"""Phase 2-1: venue.json → room_parts.json(Blender 메시·조명·카메라 입력) + collision.json(둘러보기 충돌 경계).

    uv run python spikes/indoor_lookdev/pipeline/p2_room_parts.py

좌표는 venue 그대로(미터, Z-up)이고 Blender도 같은 좌표를 씁니다(common.venue_to_blender는 항등 변환).
기하 계산(벽 띠, 문 구멍, 걸레받이, 문틀)은 여기서 shapely로 하고, Blender 쪽은 받은 단면을 돌출만 합니다.

부품(parts) 이름 규칙
- 고정 뼈대: floor_*, wall_*, ceiling_*(천장·덕트·레일·에어컨, 돌하우스에서 숨김), col_*, fix_*(BAR·카운터·무대·걸레받이·문틀·스크린)
- 가변 가구: props(prop_* 컬렉션별 매개변수). 라이트맵 베이크 때 숨깁니다
- 조명 기구 메시(lamp_*)와 Blender 조명(light_*)은 lights 컬렉션

천장 덕트·레일·조명 배치는 도면에 없어서, 가구 배치와 사진(style_spec)을 바탕으로 정한 추정 배치입니다.

출력(output/)
- room_parts.json   parts / props / lights / cameras / materials 키
- collision.json    compile_space 보행 영역을 실내 기준으로 자른 다각형 링(둘러보기 충돌, 원-선분 판정용)
"""

from __future__ import annotations

import math

import common

WALL_T = 0.25  # 벽 띠 두께(공간 경계 바깥). 공간 사이 0.5m 이하 틈은 벽으로 채워집니다
BASEBOARD = (0.012, 0.08)  # 두께, 높이
FRAME = (0.06, 0.02)  # 문틀 폭, 벽면 밖으로 나온 정도
STATIC_CATS = ("floor", "wall", "ceiling", "col", "fix")


def ring_list(geom) -> list[dict]:
    """shapely (Multi)Polygon → [{'rings': [외곽(반시계), 구멍(시계)...]}], 좌표 mm 단위 반올림."""
    from shapely.geometry.polygon import orient

    out = []
    for poly in getattr(geom, "geoms", [geom]):
        if poly.is_empty or poly.geom_type != "Polygon" or poly.area < 1e-4:
            continue
        poly = orient(poly.simplify(0.0005), 1.0)  # 0.5mm: 바운딩 박스 1mm 검증 여유
        rings = [[[round(x, 4), round(y, 4)] for x, y in poly.exterior.coords[:-1]]]
        rings += [[[round(x, 4), round(y, 4)] for x, y in ring.coords[:-1]] for ring in poly.interiors]
        out.append({"rings": rings})
    return out


class Parts:
    def __init__(self):
        self.items: list[dict] = []
        self.names: set[str] = set()

    def add(self, name: str, category: str, material: str, geom, z0: float, z1: float, **extra) -> None:
        solids = [{**s, "z0": round(z0, 4), "z1": round(z1, 4)} for s in ring_list(geom)] if geom is not None else []
        if not solids and "primitive" not in extra:
            return
        if name in self.names:
            raise ValueError(f"부품 이름 중복: {name}")
        self.names.add(name)
        self.items.append({"name": name, "category": category, "material": material, "solids": solids, **extra})

    def extend(self, name: str, geom, z0: float, z1: float) -> None:
        """같은 부품에 돌출 단면을 더합니다(문 위 인방 등)."""
        part = next(p for p in self.items if p["name"] == name)
        part["solids"] += [{**s, "z0": round(z0, 4), "z1": round(z1, 4)} for s in ring_list(geom)]


def build(venue_doc: dict, props_doc: dict, style: dict, partitions: list[dict]) -> dict:
    from edt_domain.compiler import MAX_WALL_GAP_M
    from edt_domain.geometry import door_frame, footprint_polygon
    from edt_domain.schema import VenueGeometry
    from shapely.geometry import LineString, Point, Polygon, box
    from shapely.ops import unary_union

    venue = VenueGeometry.model_validate(venue_doc)
    floor = venue.floors[0]
    spaces = {s.id: Polygon(s.boundary) for s in floor.spaces}
    meta = {s.id: s for s in floor.spaces}
    all_spaces = unary_union(list(spaces.values()))
    parts = Parts()

    # 문 구멍 띠 ---------------------------------------------------------------
    door_strips: dict[str, tuple] = {}
    for opening in floor.openings:
        frame = door_frame(meta[opening.space_id].boundary, opening)
        if frame is None:
            continue
        depth = WALL_T
        if opening.connects_to in spaces:
            gap = spaces[opening.connects_to].distance(Point(frame.midpoint))
            depth = max(depth, min(gap, MAX_WALL_GAP_M))
        door_strips[opening.id] = (frame, frame.strip(-0.01, depth + 0.02), opening)

    # 벽: 천장이 높은 공간부터 벽 띠를 차지(edt_domain.mesh와 같은 규칙), 공간 사이 틈(≤ 2×WALL_T)은 벽으로 채움
    fixed_cut = unary_union([footprint_polygon(f.footprint) for f in floor.fixed_objects]) if floor.fixed_objects else Polygon()
    claimed = Polygon()
    all_strips = unary_union([s for _, s, _ in door_strips.values()]) if door_strips else Polygon()
    for space in sorted(floor.spaces, key=lambda s: -s.ceiling_m):
        band = spaces[space.id].buffer(WALL_T, join_style="mitre").difference(all_spaces).difference(claimed).difference(fixed_cut)
        claimed = claimed.union(band)
        solid = band.difference(all_strips)
        name = f"wall_{space.id}"
        parts.add(name, "wall", "wall_charcoal", solid, 0.0, space.ceiling_m, space=space.id)
        for opening_id, (_frame, strip, opening) in door_strips.items():
            hole = band.intersection(strip)
            if hole.is_empty or hole.area < 1e-4:
                continue
            top = opening.height_m
            if name not in parts.names:
                parts.add(name, "wall", "wall_charcoal", hole, top, space.ceiling_m, space=space.id)
            else:
                parts.extend(name, hole, top, space.ceiling_m)
            parts.add(f"floor_threshold_{opening_id}_{space.id}", "floor", "floor_threshold", hole, -0.05, 0.0)

    # 바닥·천장 ---------------------------------------------------------------
    exposed = {"hall", "room"}  # 노출 천장(높은 실). 낮은 부속실은 평천장으로 추정
    for space in floor.spaces:
        parts.add(f"floor_{space.id}", "floor", "floor_lvt", spaces[space.id], -0.05, 0.0, space=space.id)
        ceiling_mat = "ceiling_exposed_black" if space.ceiling_m >= 3.0 else "ceiling_flat_gray"
        parts.add(f"ceiling_{space.id}", "ceiling", ceiling_mat, spaces[space.id].buffer(WALL_T * 0.5, join_style="mitre").intersection(spaces[space.id].buffer(WALL_T, join_style="mitre")), space.ceiling_m, space.ceiling_m + 0.08, space=space.id)
    del exposed

    # 기둥: 바 양 끝 기둥은 원목 마감 ------------------------------------------------
    bar = next((f for f in floor.fixed_objects if f.kind == "bar"), None)
    bar_poly = footprint_polygon(bar.footprint) if bar else None
    for column in floor.columns:
        poly = footprint_polygon(column.footprint)
        top = max((meta[sid].ceiling_m for sid, p in spaces.items() if p.buffer(0.3).intersects(poly)), default=3.0)
        wood = bar_poly is not None and poly.distance(bar_poly) < 0.6
        parts.add(f"col_{column.id.removeprefix('col_')}", "col", "column_wood" if wood else "wall_charcoal", poly, 0.0, top)

    # 고정 시설 ---------------------------------------------------------------
    backbars = []
    for item in floor.fixed_objects:
        poly = footprint_polygon(item.footprint)
        h = item.height_m
        if item.kind == "bar":
            parts.add("fix_bar_base", "fix", "bar_base", poly.buffer(-0.04, join_style="mitre"), 0.0, h - 0.05)
            parts.add("fix_bar_top", "fix", "bar_top", poly.buffer(0.02, join_style="mitre"), h - 0.05, h)
            parts.add("fix_bar_footrail", "fix", "metal_black", poly.buffer(0.08, join_style="mitre").difference(poly.buffer(0.05, join_style="mitre")), 0.18, 0.21)
        else:
            parts.add(f"fix_{item.id.removeprefix('fx_')}_base", "fix", "counter_base", poly, 0.0, h - 0.04)
            parts.add(f"fix_{item.id.removeprefix('fx_')}_top", "fix", "counter_top", poly.buffer(0.015, join_style="mitre"), h - 0.04, h)
            # 백바 선반(카운터 뒤 벽면): 카운터 긴 변 중 벽에 붙은 쪽에 두 단
            rect = poly.minimum_rotated_rectangle
            c = list(rect.exterior.coords)
            edges = [LineString([c[i], c[i + 1]]) for i in range(4)]
            long_edges = sorted(edges, key=lambda e: -e.length)[:2]
            wall_edge = max(long_edges, key=lambda e: e.buffer(0.3).intersection(claimed).area)
            shelf = wall_edge.buffer(0.14, single_sided=True) if wall_edge.buffer(0.14, single_sided=True).intersection(poly).area > 1e-3 else wall_edge.buffer(-0.14, single_sided=True)
            shelf = shelf.intersection(poly.buffer(0.01))
            for z in (1.45, 1.8):
                parts.add(f"fix_{item.id.removeprefix('fx_')}_shelf_{int(z * 100)}", "fix", "shelf_wood", shelf, z, z + 0.035)
                # 선반 아래 따뜻한 LED 띠(백바 간접 조명). 이름이 fix_*_shelf로 시작해 아틀라스 B
                parts.add(f"fix_{item.id.removeprefix('fx_')}_shelfled_{int(z * 100)}", "fix", "led_warm", shelf.buffer(-0.035, join_style="mitre"), z - 0.008, z)
            backbars.append((wall_edge, poly, item.height_m))

    for zone in floor.floor_zones:
        poly = Polygon(zone.boundary)
        parts.add(f"floor_{zone.id}", "floor", "stage_top", poly, 0.0, zone.level_m)
        open_edges = poly.exterior.difference(claimed.buffer(0.05))
        nosing = open_edges.buffer(0.03, cap_style="flat").intersection(poly)
        parts.add(f"fix_{zone.id}_nosing", "fix", "metal_black", nosing, zone.level_m - 0.04, zone.level_m + 0.005)

    # 걸레받이: 벽이 있는 경계만(문·트인 경계 제외) -----------------------------------------
    for space in floor.spaces:
        poly = spaces[space.id]
        ring = poly.difference(poly.buffer(-BASEBOARD[0], join_style="mitre"))
        others = unary_union([p for sid, p in spaces.items() if sid != space.id]).buffer(0.03)
        ring = ring.difference(others).difference(all_strips.buffer(0.02)).difference(fixed_cut.buffer(0.01))
        parts.add(f"fix_baseboard_{space.id}", "fix", "baseboard_black", ring, 0.0, BASEBOARD[1])

    # 문틀(양 옆 문설주 + 위 인방 테) ---------------------------------------------------------
    for opening_id, (frame, strip, opening) in door_strips.items():
        (ax, ay), (bx, by), (nx, ny) = frame.start, frame.end, frame.normal
        width = math.dist(frame.start, frame.end)
        ux, uy = (bx - ax) / width, (by - ay) / width
        depth = strip.bounds and max(Point(p).distance(LineString([frame.start, frame.end])) for p in strip.exterior.coords)
        w, out = FRAME
        h = opening.height_m
        # 문틀은 세로 단면(뒤집힌 U)을 벽 두께 방향으로 돌출한 한 덩어리. 문설주·인방을 따로 세우면 면이 겹칩니다.
        profile = [[-w, 0.0], [0.0, 0.0], [0.0, h], [width, h], [width, 0.0], [width + w, 0.0], [width + w, h + w], [-w, h + w]]
        name = f"fix_doorframe_{opening_id}"
        parts.names.add(name)
        parts.items.append(
            {
                "name": name,
                "category": "fix",
                "material": "door_frame",
                "solids": [],
                "profile": {"points": profile, "origin": [round(ax, 4), round(ay, 4)], "u": [round(ux, 6), round(uy, 6)], "n": [round(nx, 6), round(ny, 6)], "d0": -out, "d1": round(depth + out, 4)},
            }
        )

    # 빔 스크린(남쪽 벽, 도면 선) ---------------------------------------------------------
    screen = next((p for p in props_doc.get("props", []) if p["kind"] == "object" and p["size_m"][1] < 0.05 and p["size_m"][0] > 1.5), None)
    if screen:
        cx, cy = screen["center"]
        half = screen["size_m"][0] / 2
        parts.add("fix_screen", "fix", "screen_emissive", box(cx - half, cy + 0.005, cx + half, cy + 0.03), 0.9, 2.6)

    # 천장 설비(추정 배치): 덕트·에어컨·트랙 레일 ---------------------------------------------------
    hall_id = next(s.id for s in floor.spaces if s.kind == "hall")
    hall = meta[hall_id]
    ceil = hall.ceiling_m
    props = props_doc.get("props", [])
    tables = [p for p in props if p["kind"] == "table"]
    rounds = [p for p in props if p["kind"] == "round_table"]
    table_x = sum(p["center"][0] for p in tables) / len(tables) if tables else 11.6
    table_y = (min(p["center"][1] for p in tables) - 1.5, max(p["center"][1] for p in tables) + 1.5) if tables else (6, 17)
    bar_box = bar_poly.bounds if bar_poly is not None else (14.8, 7.0, 15.8, 15.6)
    aisle_x = (table_x + 0.5 + bar_box[0]) / 2
    fixtures = []

    def duct(name, a, b, r, z):
        fixtures.append({"name": name, "category": "ceiling", "material": "duct_black", "primitive": {"type": "cylinder", "a": [*a, z], "b": [*b, z], "radius": r}})

    def rail(name, a, b, z):
        fixtures.append({"name": name, "category": "ceiling", "material": "metal_black", "primitive": {"type": "bar", "a": [*a, z], "b": [*b, z], "width": 0.04, "height": 0.035}})

    def ac(name, x, y, z):
        fixtures.append({"name": name, "category": "ceiling", "material": "ac_white", "primitive": {"type": "box", "center": [x, y, z], "size": [0.95, 0.95, 0.28]}})

    holdem = meta.get("sp_3") and next((s for s in floor.spaces if s.kind == "room" and spaces[s.id].area > 15), None)
    duct("ceiling_duct_1", (aisle_x - 0.8, 1.2), (aisle_x - 0.8, table_y[1] + 2.5), 0.25, ceil - 0.4)
    if holdem:
        hc = spaces[holdem.id].centroid
        duct("ceiling_duct_2", (hc.x - 2.0, hc.y - 0.8), (aisle_x - 0.8, hc.y - 0.8), 0.2, ceil - 0.45)
        ac("ceiling_ac_3", hc.x - 0.6, hc.y - 1.6, ceil - 0.14)
    ac("ceiling_ac_1", table_x, (table_y[0] + table_y[1]) / 2 - 2.4, ceil - 0.14)
    ac("ceiling_ac_2", table_x, (table_y[0] + table_y[1]) / 2 + 3.4, ceil - 0.14)
    ac("ceiling_ac_4", 18.0, 4.3, ceil - 0.14)
    rail("ceiling_rail_tables", (table_x, table_y[0]), (table_x, table_y[1]), ceil - 0.25)
    if rounds:
        rx = rounds[0]["center"][0]
        rail("ceiling_rail_wallwash", (rx, table_y[0]), (rx, table_y[1]), ceil - 0.25)
    rail("ceiling_rail_aisle", (aisle_x, 2.5), (aisle_x, table_y[1] + 2.0), ceil - 0.25)
    bar_cx = (bar_box[0] + bar_box[2]) / 2
    rail("ceiling_rail_bar", (bar_cx + 0.3, bar_box[1] + 0.2), (bar_cx + 0.3, bar_box[3] - 0.2), ceil - 0.25)
    for fx in fixtures:
        if fx["name"] in parts.names:
            raise ValueError(fx["name"])
        parts.names.add(fx["name"])
        parts.items.append({**fx, "solids": []})

    # 조명(style_spec 기반 추정 배치) --------------------------------------------------------
    # LookDev 1차 보정(2026-11-25 승인): 테이블·격자 스팟은 약하고 넓게(빛 웅덩이 완화), 벽 월워시와 간접 필라이트를 늘림,
    # 샹들리에 2400K·55W, 백바 선반 간접광, 무대 뒤 따뜻한 강조광.
    cct = {f["id"]: f for f in style.get("lighting", {}).get("fixtures", [])}
    lights = []
    n = max(2, int((table_y[1] - table_y[0]) / 1.3))
    for i in range(n + 1):
        y = table_y[0] + (table_y[1] - table_y[0]) * i / n
        lights.append({"name": f"light_track_t{i + 1}", "type": "SPOT", "pos": [table_x, y, ceil - 0.32], "aim": [table_x, y, 0.75], "cct_k": cct.get("lt_track_spot", {}).get("cct_k", 3000), "power_w": 55, "spot_deg": 55, "blend": 1.0, "collection": "lights_track"})
    for i, y in enumerate([v for v in (4.0, 6.5, 9.0, 11.5, 14.0, 16.5) if v < table_y[1] + 2]):
        lights.append({"name": f"light_globe_{i + 1}", "type": "SPOT", "pos": [aisle_x, y, 2.55], "aim": [aisle_x, y, 0.0], "cct_k": cct.get("lt_globe_pendant", {}).get("cct_k", 3000), "power_w": 45, "spot_deg": 80, "blend": 1.0, "collection": "lights_pendant", "lamp": {"type": "globe", "radius": 0.17, "cord_top": ceil - 0.25}})
    count = max(4, int((bar_box[3] - bar_box[1]) / 0.85))
    for i in range(count):
        y = bar_box[1] + 0.4 + (bar_box[3] - bar_box[1] - 0.8) * i / (count - 1)
        lights.append({"name": f"light_edison_{i + 1}", "type": "POINT", "pos": [bar_cx + 0.3, y, 2.3], "radius": 0.03, "cct_k": cct.get("lt_edison_pendant", {}).get("cct_k", 2400), "power_w": 12, "collection": "lights_pendant", "lamp": {"type": "edison", "cord_top": ceil - 0.25}})
    poker = next((p for p in props if p["kind"] in ("poker_table", "furniture") and 1.4 < p["size_m"][0] < 3.0), None)
    if poker:
        px, py = poker["center"]
        lights.append({"name": "light_chandelier", "type": "POINT", "pos": [px, py, 2.25], "radius": 0.35, "cct_k": 2400, "power_w": 55, "collection": "lights_pendant"})
    for i, (x, y) in enumerate([(x, y) for x in (16.6, 17.9, 19.2) for y in (1.6, 3.3, 5.0, 6.6)]):
        if spaces[hall_id].contains(Point(x, y)):
            lights.append({"name": f"light_blue_{i + 1}", "type": "POINT", "pos": [x, y, 2.85], "radius": 0.05, "color_srgb": "#2f4dff", "power_w": 6, "collection": "lights_accent", "lamp": {"type": "led_blue", "cord_top": ceil - 0.25}})
    for space in floor.spaces:
        if space.ceiling_m >= 3.0:
            continue
        c = spaces[space.id].representative_point()
        lights.append({"name": f"light_room_{space.id}", "type": "AREA", "pos": [c.x, c.y, space.ceiling_m - 0.02], "size": 0.6, "cct_k": 3500, "power_w": 35, "collection": "lights_room"})

    # 벽 월워시: 홀·홀덤룸 경계 중 벽이 있는 변(다른 공간과 맞닿지 않은 곳)에 2.2m 간격, 벽에서 0.7m 안쪽에서 벽 1.6m 높이를 겨냥
    high_ids = [s.id for s in floor.spaces if s.ceiling_m >= 3.0]
    for sid in high_ids:
        poly = spaces[sid]
        others = unary_union([p for k, p in spaces.items() if k != sid]).buffer(0.05)
        ring = list(poly.exterior.coords)
        k = 0
        for a, b in zip(ring, ring[1:], strict=False):
            edge = LineString([a, b])
            if edge.length < 2.0 or edge.difference(others).length < 0.6 * edge.length:
                continue
            ex, ey = (b[0] - a[0]) / edge.length, (b[1] - a[1]) / edge.length
            nx_, ny_ = -ey, ex  # 반시계 경계의 안쪽
            steps = max(1, int(edge.length / 2.2))
            for i in range(steps):
                t = (i + 0.5) / steps * edge.length
                wx, wy = a[0] + ex * t, a[1] + ey * t
                pos = (wx + nx_ * 0.7, wy + ny_ * 0.7)
                if not poly.buffer(-0.3).contains(Point(pos)):
                    continue
                k += 1
                lights.append({"name": f"light_wallwash_{sid}_{k}", "type": "SPOT", "pos": [pos[0], pos[1], meta[sid].ceiling_m - 0.32], "aim": [wx, wy, 1.6], "cct_k": 3000, "power_w": 30, "spot_deg": 60, "blend": 1.0, "collection": "lights_track"})

    # 천장 격자 다운라이트(사진의 촘촘한 트랙 스팟): 약하고 넓게
    for sid in high_ids:
        poly = spaces[sid]
        x0, y0, x1, y1 = poly.bounds
        k = 0
        y = y0 + 1.2
        while y < y1:
            x = x0 + 1.2
            while x < x1:
                if poly.buffer(-0.8).contains(Point(x, y)) and all(math.dist((x, y), l["pos"][:2]) > 1.0 for l in lights if l["collection"] != "lights_track" or "wallwash" not in l["name"]):
                    k += 1
                    lights.append({"name": f"light_grid_{sid}_{k}", "type": "SPOT", "pos": [x, y, meta[sid].ceiling_m - 0.32], "aim": [x, y, 0.0], "cct_k": 3000, "power_w": 35, "spot_deg": 75, "blend": 1.0, "collection": "lights_track"})
                x += 2.4
            y += 2.4

    # 간접 필라이트: 노출 천장·벽에서 튀는 빛과 사진의 HDR 그늘 들림을 대신하는 넓은 면광원(실제 기구 아님)
    for sid in high_ids:
        poly = spaces[sid]
        x0, y0, x1, y1 = poly.bounds
        k = 0
        y = y0 + 2.0
        while y < y1:
            x = x0 + 2.0
            while x < x1:
                if poly.buffer(-1.0).contains(Point(x, y)):
                    k += 1
                    lights.append({"name": f"light_fill_{sid}_{k}", "type": "AREA", "pos": [x, y, meta[sid].ceiling_m - 0.5], "size": 3.5, "cct_k": 3200, "power_w": 30, "collection": "lights_fill"})
                x += 4.0
            y += 4.0

    # 백바 간접광: 선반 아래 LED 띠 앞에서 카운터·뒷벽으로 은은하게
    for i, (wall_edge, poly_bb, _height) in enumerate(backbars):
        (ax_, ay_), (bx_, by_) = wall_edge.coords[0], wall_edge.coords[-1]
        length = wall_edge.length
        cx_, cy_ = poly_bb.centroid.x, poly_bb.centroid.y
        mx_, my_ = (ax_ + bx_) / 2, (ay_ + by_) / 2
        toward = (cx_ - mx_, cy_ - my_)
        norm = math.hypot(*toward) or 1.0
        offset = (toward[0] / norm * 0.25, toward[1] / norm * 0.25)
        lights.append({"name": f"light_backbar_{i + 1}", "type": "AREA", "shape": "RECTANGLE", "size": length * 0.95, "size_y": 0.12, "pos": [mx_ + offset[0], my_ + offset[1], 1.42], "aim": [mx_ + offset[0], my_ + offset[1], 0.0], "align_x": [(bx_ - ax_) / length, (by_ - ay_) / length], "cct_k": 2700, "power_w": 70, "collection": "lights_accent"})
        lights.append({"name": f"light_backbar_wall_{i + 1}", "type": "AREA", "shape": "RECTANGLE", "size": length * 0.95, "size_y": 0.1, "pos": [mx_ + offset[0], my_ + offset[1], 2.2], "aim": [mx_ - offset[0] * 4, my_ - offset[1] * 4, 1.8], "align_x": [(bx_ - ax_) / length, (by_ - ay_) / length], "cct_k": 2700, "power_w": 40, "collection": "lights_accent"})

    # 무대: 앞에서 비추는 스팟 + 뒤 벽 따뜻한 강조광(앰버, 가볍게)
    st = next((z for z in floor.floor_zones), None)
    if st:
        zone = Polygon(st.boundary)
        sc = zone.centroid
        back_y = zone.bounds[1]
        lights.append({"name": "light_stage", "type": "SPOT", "pos": [sc.x, sc.y + 2.2, ceil - 0.32], "aim": [sc.x, sc.y, 1.2], "cct_k": 3000, "power_w": 50, "spot_deg": 50, "blend": 1.0, "collection": "lights_track"})
        for j, dx in enumerate((-0.7, 0.7)):
            lights.append({"name": f"light_stage_accent_{j + 1}", "type": "SPOT", "pos": [sc.x + dx, back_y + 0.35, st.level_m + 0.1], "aim": [sc.x + dx * 1.3, back_y, 2.6], "color_srgb": "#ffb35c", "power_w": 25, "spot_deg": 45, "blend": 1.0, "collection": "lights_accent"})

    # 가구(prop_*): 매개변수만 넘기고 모델은 Blender가 만듭니다 ---------------------------------------
    def nearest(point, candidates):
        return min(candidates, key=lambda c: math.dist(point, c["center"])) if candidates else None

    prop_items = []
    sp3 = spaces.get(holdem.id) if holdem else None
    for p in props:
        kind = p["kind"]
        at = p["center"]
        if kind == "chair":
            if sp3 is not None and sp3.contains(Point(at)):
                group, model = "prop_poker", "armchair"
                target = poker["center"] if poker else at
            else:
                near_table = nearest(at, tables + rounds)
                d = math.dist(at, near_table["center"]) if near_table else 99
                if near_table and d < 1.6:
                    group = "prop_tables" if near_table["kind"] == "table" else "prop_round_tables"
                    model = "bentwood_chair" if group == "prop_tables" else "bar_stool"
                    target = near_table["center"]
                else:
                    arcade = nearest(at, [q for q in props if q["kind"] == "arcade_machine"])
                    if arcade and math.dist(at, arcade["center"]) < 1.5:
                        group, model, target = "prop_arcade", "arcade_stool", arcade["center"]
                    else:
                        group, model, target = "prop_misc", "bentwood_chair", None
            facing = math.degrees(math.atan2(target[1] - at[1], target[0] - at[0])) if target else p["rotation_deg"]
            prop_items.append({"name": p["id"], "model": model, "collection": group, "center": at, "facing_deg": round(facing, 1)})
        elif kind == "table":
            prop_items.append({"name": p["id"], "model": "long_table", "collection": "prop_tables", "center": at, "size": p["size_m"], "rotation_deg": p["rotation_deg"], "height": 0.76})
        elif kind == "round_table":
            prop_items.append({"name": p["id"], "model": "round_high_table", "collection": "prop_round_tables", "center": at, "diameter": p["size_m"][0], "height": 1.05})
        elif kind == "billiard_table":
            prop_items.append({"name": p["id"], "model": "billiard_table", "collection": "prop_billiard", "center": at, "size": p["size_m"], "rotation_deg": p["rotation_deg"]})
        elif kind == "dart_board":
            prop_items.append({"name": p["id"], "model": "dart_machine", "collection": "prop_dart", "center": at, "size": p["size_m"], "facing_deg": 90.0})
        elif kind == "arcade_machine":
            prop_items.append({"name": p["id"], "model": "arcade_cabinet", "collection": "prop_arcade", "center": at, "size": p["size_m"], "rotation_deg": p["rotation_deg"], "facing_deg": 180.0})
        elif poker is not None and p["id"] == poker["id"]:
            prop_items.append({"name": "prop_poker_table", "model": "poker_table", "collection": "prop_poker", "center": at, "size": p["size_m"], "rotation_deg": p["rotation_deg"]})
            prop_items.append({"name": "prop_chandelier", "model": "chandelier", "collection": "prop_poker", "center": at, "height": 2.3, "cord_top": meta[holdem.id].ceiling_m if holdem else 3.0})

    # 카메라(참고 사진과 비슷한 시점, 추정) -----------------------------------------------------
    photos = sorted((common.INPUT / "photos").glob("*.jp*g"))
    ph = [common.rel(p) for p in photos] + [None] * 4
    poker_c = poker["center"] if poker else (5.7, 6.2)
    # 평면 좌표로 맞춘 추정 시점. 사진 1: 바 쪽 통로에서 스크린 정면, 2: 홀덤 테이블 서쪽 끝에서 동남동(바·오락기),
    # 3: 무대 옆 남서쪽에서 북동(초광각), 4: 홀덤룸 북서쪽에서 동남동(무대·금색 커튼 쪽, 초광각)
    aisle_mid = (table_x + 0.5 + bar_box[0]) / 2
    cameras = [
        {"name": "cam_photo1_hall_south", "ref_photo": ph[0], "pos": [aisle_mid + 0.1, table_y[1] + 3.0, 1.45], "target": [table_x + 0.5, 0.4, 1.35], "lens_mm": 21},
        {"name": "cam_photo2_poker_east", "ref_photo": ph[1], "pos": [poker_c[0] - 1.45, poker_c[1] - 0.75, 1.55], "target": [20.0, 4.6, 1.25], "lens_mm": 22},
        {"name": "cam_photo3_southwest_ne", "ref_photo": ph[2], "pos": [9.3, 2.6, 1.55], "target": [17.0, 10.0, 1.3], "lens_mm": 16},
        {"name": "cam_photo4_poker_wide", "ref_photo": ph[3], "pos": [poker_c[0] - 1.7, poker_c[1] + 1.1, 1.5], "target": [14.0, 3.5, 1.6], "lens_mm": 14},
        {"name": "cam_dollhouse", "ref_photo": None, "pos": [3.0, -9.0, 22.0], "target": [13.0, 9.0, 0.0], "lens_mm": 30, "hide_ceiling": True},
    ]

    materials = materials_from_style(style)
    return {
        "_readme": "p2_room_parts.py 생성. 좌표 = venue 미터(Z-up). 천장 설비·조명·카메라는 추정 배치",
        "units": "m",
        "static_categories": list(STATIC_CATS),
        "parts": parts.items,
        "props": prop_items,
        "lights": lights,
        "cameras": cameras,
        "materials": materials,
        "partitions": partitions,
    }


def materials_from_style(style: dict) -> dict:
    """style_spec → Blender 재질 매개변수. 색은 sRGB 16진수, 거칠기 0–1."""
    s = style.get("surfaces", {})

    def get(key, field, default):
        value = (s.get(key) or {}).get(field)
        return value if value is not None else default

    return {
        "floor_lvt": {"kind": "wood_plank", "base": get("floor", "base_color_srgb", "#383532"), "roughness": get("floor", "roughness", 0.35), "plank": [1.2, 0.2], "groove": 0.003, "variation": 0.06, "grain": [0.94, 1.03], "bump": 0.2},
        "floor_threshold": {"kind": "plain", "base": "#2b2927", "roughness": 0.5},
        "wall_charcoal": {"kind": "paint", "base": get("wall", "base_color_srgb", "#3e3f41"), "roughness": get("wall", "roughness", 0.8)},
        "ceiling_exposed_black": {"kind": "paint", "base": get("ceiling", "base_color_srgb", "#151515"), "roughness": get("ceiling", "roughness", 0.9)},
        "ceiling_flat_gray": {"kind": "paint", "base": "#bdbcb8", "roughness": 0.85},
        "column_wood": {"kind": "wood_vertical", "base": get("column", "base_color_srgb", "#6b3f25"), "roughness": get("column", "roughness", 0.55), "plank": [0.14, 2.4]},
        "bar_base": {"kind": "wood_vertical", "base": "#2a2522", "roughness": 0.6, "plank": [0.12, 1.2]},
        "bar_top": {"kind": "plain", "base": get("fixed", "base_color_srgb", "#1c1c1e"), "roughness": get("fixed", "roughness", 0.35)},
        "counter_base": {"kind": "plain", "base": "#2e2c2a", "roughness": 0.6},
        "counter_top": {"kind": "plain", "base": "#7d7a75", "roughness": 0.4},
        "shelf_wood": {"kind": "wood_plank", "base": "#6e4a2c", "roughness": 0.55, "plank": [1.2, 0.035], "groove": 0.0},
        "stage_top": {"kind": "plain", "base": "#161616", "roughness": 0.6},
        "metal_black": {"kind": "metal", "base": "#151515", "roughness": 0.4, "metallic": 0.8},
        "baseboard_black": {"kind": "plain", "base": "#121212", "roughness": 0.4},
        "door_frame": {"kind": "plain", "base": "#d8d4cc", "roughness": 0.45},
        "duct_black": {"kind": "spiral_duct", "base": "#141414", "roughness": 0.55},
        "ac_white": {"kind": "plain", "base": "#d9d9d6", "roughness": 0.5},
        "screen_emissive": {"kind": "emissive", "base": "#1a1410", "emission_srgb": "#e9b48c", "strength": 0.5},
        "led_warm": {"kind": "emissive", "base": "#1a1410", "emission_cct_k": 2700, "strength": 6.0},
    }


def collision(venue_doc: dict) -> dict:
    from edt_domain.schema import VenueGeometry

    venue = VenueGeometry.model_validate(venue_doc)
    region, compiled = common.walkthrough_region(venue)
    rings = []
    for poly in getattr(region, "geoms", [region]) if region is not None else []:
        if poly.geom_type != "Polygon":
            continue
        rings.append({"outer": [[round(x, 4), round(y, 4)] for x, y in poly.exterior.coords[:-1]], "holes": [[[round(x, 4), round(y, 4)] for x, y in ring.coords[:-1]] for ring in poly.interiors]})
    return {
        "_readme": "둘러보기 충돌 경계. compile_space() 보행 영역(시뮬레이션과 동일)에서 외부 출입문 바깥 2m 완충 구역을 벽 두께까지 자른 것. venue 좌표(x, y), Three.js에서는 (x, -y)",
        "source": "compile_space.walkable ∩ (spaces ∪ door holes)",
        "area_m2": round(region.area, 2) if region is not None else 0.0,
        "walkable_area_m2": round(compiled.walkable.area, 2) if compiled.walkable is not None else 0.0,
        "polygons": rings,
        "segment_count": sum(len(r["outer"]) + sum(len(h) for h in r["holes"]) for r in rings),
    }


def main() -> int:
    common.utf8_console()
    venue_path = common.OUTPUT / "venue.json"
    report_path = common.OUTPUT / "venue_report.json"
    if not venue_path.exists():
        print("output/venue.json이 없습니다. p1_venue.py를 먼저 실행하세요")
        return 2
    report = common.read_json(report_path)
    if not report.get("ready_for_phase2"):
        print("venue_report.json의 ready_for_phase2가 false입니다(미확인·차단 항목). p1_venue.py 결과를 먼저 해결하세요")
        return 1
    venue_doc = common.read_json(venue_path)
    props_doc = common.read_json(common.OUTPUT / "props_reference.json") if (common.OUTPUT / "props_reference.json").exists() else {"props": []}
    style, _ = common.load_config("style_spec.json")
    partitions = (report.get("pdf") or {}).get("partitions", [])
    data = build(venue_doc, props_doc, style, partitions)
    common.write_json(common.OUTPUT / "room_parts.json", data)
    col = collision(venue_doc)
    common.write_json(common.OUTPUT / "collision.json", col)
    from collections import Counter

    cats = Counter(p["category"] for p in data["parts"])
    print(f"[p2_room_parts] 부품 {len(data['parts'])}개 {dict(cats)} · 가구 {len(data['props'])} · 조명 {len(data['lights'])} · 카메라 {len(data['cameras'])}")
    print(f"  충돌 경계: 다각형 {len(col['polygons'])}개, 선분 {col['segment_count']}개, 면적 {col['area_m2']}㎡ (시뮬레이션 보행 영역 {col['walkable_area_m2']}㎡)")
    print(f"  출력: {common.rel(common.OUTPUT / 'room_parts.json')}, {common.rel(common.OUTPUT / 'collision.json')}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
