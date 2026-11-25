"""Phase 3: 웹 뷰어 설정(output/web/viewer_config.json)을 venue.json·room_parts.json·collision.json에서 만듭니다.

    uv run python spikes/indoor_lookdev/pipeline/p3_viewer_config.py

담는 것
- spawn: 주 출입구(roles에 main_entrance)로 들어와 전실을 지나 가장 큰 공간(홀)으로 들어서는 문 안쪽 위치와 바라보는 방향.
  방향은 문 안쪽 법선 ±75° 안에서 시야(65° 부채꼴) 안 평균 가시 거리가 가장 긴 쪽(간이 isovist)입니다.
- viewpoints: room_parts.json의 사진 대조 카메라(위치·목표·렌즈). 사진 파일 경로는 넣지 않습니다.
- dollhouse: 전체 공간의 바운딩 박스와 중심(돌하우스 궤도·탑뷰 맞춤용)
- env_emitters: 환경광(PMREM Lightformer)으로 쓸 광원·발광면(조명 기구, 스크린, 선반 LED)
- prop_lights: 가구 보조광. 공간별로 조명을 모아(넓이 40㎡당 1개, 전체 12개 이하) 출력 합계·평균 색온도로 만든 점광원

좌표는 venue (x, y, 높이)입니다. Three.js에서는 (x, 높이, -y)로 바꿉니다(common.py와 같은 규칙).
"""

from __future__ import annotations

import math

import common

FOV_HALF_DEG = 32.5
SEARCH_HALF_DEG = 75.0
STEP_IN_M = 1.2
CLEARANCE_M = 0.5
PROP_LIGHT_LIMIT = 12
PROP_LIGHT_AREA_M2 = 40.0


def kelvin_hex(kelvin: float) -> str:
    """흑체 색(Tanner Helland 근사)을 sRGB 16진수로. 최대 채널을 255로 맞춥니다."""
    t = kelvin / 100.0
    r = 255.0 if t <= 66 else 329.698727446 * ((t - 60) ** -0.1332047592)
    g = 99.4708025861 * math.log(t) - 161.1195681661 if t <= 66 else 288.1221695283 * ((t - 60) ** -0.0755148492)
    b = 255.0 if t >= 66 else (0.0 if t <= 19 else 138.5177312231 * math.log(t - 10) - 305.0447927307)
    rgb = [max(0.0, min(255.0, c)) for c in (r, g, b)]
    top = max(rgb) or 1.0
    return "#" + "".join(f"{round(c / top * 255):02x}" for c in rgb)


def light_color(light: dict) -> str:
    return light.get("color_srgb") or kelvin_hex(light.get("cct_k", 3000))


def heading_deg(dx: float, dy: float) -> float:
    return math.degrees(math.atan2(dy, dx))


def ray_length(region, origin, angle_rad: float, limit: float = 30.0) -> float:
    from shapely.geometry import LineString, Point

    end = (origin[0] + math.cos(angle_rad) * limit, origin[1] + math.sin(angle_rad) * limit)
    hit = LineString([origin, end]).intersection(region.boundary)
    if hit.is_empty:
        return limit
    points = [hit] if hit.geom_type == "Point" else [g for g in getattr(hit, "geoms", []) if g.geom_type == "Point"]
    if not points:
        return limit
    return min(Point(origin).distance(p) for p in points)


def best_heading(region, origin, center_deg: float) -> tuple[float, float]:
    """center_deg ± SEARCH_HALF_DEG 안에서 시야 부채꼴 평균 가시 거리가 가장 긴 방향."""
    rays = {a: ray_length(region, origin, math.radians(a)) for a in range(-180, 180, 2)}

    def ray_at(deg: float) -> float:
        key = round(deg / 2) * 2
        return rays[((key + 180) % 360) - 180]

    def view(deg: float) -> float:
        samples = [ray_at(deg + o) for o in range(-int(FOV_HALF_DEG), int(FOV_HALF_DEG) + 1, 2)]
        return sum(samples) / len(samples)

    candidates = [center_deg + o for o in range(-int(SEARCH_HALF_DEG), int(SEARCH_HALF_DEG) + 1, 2)]
    candidates = [((c + 180) % 360) - 180 for c in candidates]
    best = max(candidates, key=view)
    return best, view(best)


def spawn_point(venue, walk_region) -> dict:
    from edt_domain.geometry import door_frame
    from shapely.geometry import Point, Polygon

    floor = venue.floors[0]
    spaces = {s.id: s for s in floor.spaces}
    polys = {s.id: Polygon(s.boundary) for s in floor.spaces}
    entrance = next((o for o in floor.openings if "main_entrance" in o.roles), None)
    if entrance is None:
        entrance = next((o for o in floor.openings if o.connects_to == "outside" and o.passable), None)
    if entrance is None:
        raise SystemExit("주 출입구(main_entrance)나 외부 출입문이 없습니다")
    first = entrance.space_id
    via = [entrance.id]
    target, door = first, entrance
    if polys[first].area < 20.0:  # 전실처럼 작은 공간이면 이어진 가장 큰 공간으로 한 칸 더 들어갑니다
        nexts = [o for o in floor.openings if o.passable and o.kind == "door" and first in (o.space_id, o.connects_to) and o.id != entrance.id and o.connects_to != "outside"]
        if nexts:
            door = max(nexts, key=lambda o: polys[o.connects_to if o.space_id == first else o.space_id].area)
            target = door.connects_to if door.space_id == first else door.space_id
            via.append(door.id)
    frame = door_frame(spaces[door.space_id].boundary, door)
    mid = ((frame.start[0] + frame.end[0]) / 2, (frame.start[1] + frame.end[1]) / 2)
    normal = frame.normal
    probe = (mid[0] + normal[0] * 0.5, mid[1] + normal[1] * 0.5)
    if not polys[target].contains(Point(probe)):
        normal = (-normal[0], -normal[1])
    pos = (mid[0] + normal[0] * STEP_IN_M, mid[1] + normal[1] * STEP_IN_M)
    for extra in (0.0, 0.3, 0.6, 0.9):
        cand = (pos[0] + normal[0] * extra, pos[1] + normal[1] * extra)
        if walk_region.contains(Point(cand)) and walk_region.boundary.distance(Point(cand)) >= CLEARANCE_M:
            pos = cand
            break
    heading, view = best_heading(polys[target], pos, heading_deg(*normal))
    return {
        "id": "entrance",
        "label": "입구(ENT) → " + (spaces[target].name or target),
        "pos": [round(pos[0], 3), round(pos[1], 3)],
        "heading_deg": round(heading, 1),
        "via": via,
        "space_id": target,
        "mean_view_m": round(view, 2),
    }


def cluster_lights(lights: list[dict], spaces: dict) -> list[dict]:
    """공간별로 조명을 모아 가구용 점광원을 만듭니다(파랑 LED·숨은 보조광 제외)."""
    from shapely.geometry import Point

    usable = [lt for lt in lights if lt["collection"] in ("lights_track", "lights_pendant", "lights_room") and not lt.get("color_srgb")]
    by_space: dict[str, list[dict]] = {}
    for lt in usable:
        sid = next((sid for sid, poly in spaces.items() if poly.contains(Point(lt["pos"][0], lt["pos"][1]))), None)
        if sid:
            by_space.setdefault(sid, []).append(lt)
    budget = PROP_LIGHT_LIMIT
    out = []
    for sid, group in sorted(by_space.items(), key=lambda kv: -spaces[kv[0]].area):
        k = max(1, min(budget - (len(by_space) - len(out) - 1), round(spaces[sid].area / PROP_LIGHT_AREA_M2), len(group)))
        k = max(1, k)
        centers = farthest_seeds(group, k)
        for _ in range(25):
            buckets: list[list[dict]] = [[] for _ in centers]
            for lt in group:
                i = min(range(len(centers)), key=lambda j: (lt["pos"][0] - centers[j][0]) ** 2 + (lt["pos"][1] - centers[j][1]) ** 2)
                buckets[i].append(lt)
            centers = [weighted_center(b) if b else c for b, c in zip(buckets, centers, strict=True)]
        for bucket in buckets:
            if not bucket:
                continue
            power = sum(lt["power_w"] for lt in bucket)
            cct = sum(lt.get("cct_k", 3000) * lt["power_w"] for lt in bucket) / power
            cx, cy, ch = weighted_center(bucket)
            out.append({"space_id": sid, "pos": [round(cx, 3), round(cy, 3), round(ch - 0.25, 3)], "power_w": round(power, 1), "cct_k": round(cct), "color": kelvin_hex(cct), "count": len(bucket)})
        budget -= len([b for b in buckets if b])
    return out


def farthest_seeds(group: list[dict], k: int) -> list[tuple[float, float, float]]:
    pts = [tuple(lt["pos"]) for lt in group]
    seeds = [max(pts, key=lambda p: p[0] + p[1])]
    while len(seeds) < k:
        seeds.append(max(pts, key=lambda p: min((p[0] - s[0]) ** 2 + (p[1] - s[1]) ** 2 for s in seeds)))
    return seeds


def weighted_center(bucket: list[dict]) -> tuple[float, float, float]:
    total = sum(lt["power_w"] for lt in bucket)
    return tuple(sum(lt["pos"][i] * lt["power_w"] for lt in bucket) / total for i in range(3))


def env_emitters(parts: dict) -> list[dict]:
    out = []
    for lt in parts["lights"]:
        name, col = lt["name"], lt["collection"]
        lamp = (lt.get("lamp") or {}).get("type")
        if col == "lights_accent" and lt["type"] == "AREA":
            continue  # 선반 아래 숨은 보조광: 보이는 쪽은 선반 LED 발광면(아래)으로 넣습니다
        if lamp == "led_blue":
            kind = "led_blue"
        elif lamp in ("globe", "edison"):
            kind = lamp
        elif name == "light_chandelier":
            kind = "chandelier"
        elif col == "lights_room":
            kind = "panel"
        elif col == "lights_fill":
            kind = "fill"
        else:
            kind = "spot"
        size = lt.get("size") or (2 * lt["radius"] if lt.get("radius") else 0.12)
        out.append({"name": name, "kind": kind, "pos": [round(v, 3) for v in lt["pos"]], "size": [round(size, 3), round(lt.get("size_y") or size, 3)], "color": light_color(lt), "power_w": lt["power_w"]})
    emissive = {"screen_emissive": "screen", "led_warm": "led_strip"}
    colors = {"screen": "#e9b48c", "led_strip": kelvin_hex(2700)}
    for part in parts["parts"]:
        kind = emissive.get(part["material"])
        if not kind:
            continue
        for solid in part["solids"]:
            xs = [p[0] for ring in solid["rings"] for p in ring]
            ys = [p[1] for ring in solid["rings"] for p in ring]
            w = max(max(xs) - min(xs), max(ys) - min(ys))
            h = max(solid["z1"] - solid["z0"], 0.03)
            out.append({"name": part["name"], "kind": kind, "pos": [round((min(xs) + max(xs)) / 2, 3), round((min(ys) + max(ys)) / 2, 3), round((solid["z0"] + solid["z1"]) / 2, 3)], "size": [round(w, 3), round(h, 3)], "color": colors[kind], "power_w": None})
    return out


def main() -> int:
    common.utf8_console()
    from edt_domain.schema import VenueGeometry
    from shapely.geometry import MultiPolygon, Polygon
    from shapely.ops import unary_union

    venue_doc = common.read_json(common.OUTPUT / "venue.json")
    parts = common.read_json(common.OUTPUT / "room_parts.json")
    collision = common.read_json(common.OUTPUT / "web" / "collision.json")
    venue = VenueGeometry.model_validate(venue_doc)
    floor = venue.floors[0]
    spaces = {s.id: Polygon(s.boundary) for s in floor.spaces}
    walk = unary_union([Polygon(p["outer"], p["holes"]) for p in collision["polygons"]])
    if isinstance(walk, MultiPolygon):
        walk = max(walk.geoms, key=lambda g: g.area)
    allspace = unary_union(list(spaces.values()))
    minx, miny, maxx, maxy = allspace.bounds
    spawn = spawn_point(venue, walk)
    viewpoints = []
    for cam in parts["cameras"]:
        if cam.get("hide_ceiling"):
            continue
        label = cam["name"].removeprefix("cam_").replace("_", " ")
        viewpoints.append({"id": cam["name"], "label": label, "pos": [round(v, 3) for v in cam["pos"]], "target": [round(v, 3) for v in cam["target"]], "lens_mm": cam["lens_mm"]})
    data = {
        "_readme": "p3_viewer_config.py가 만든 웹 뷰어 설정. 좌표는 venue (x, y, 높이), Three.js는 (x, 높이, -y). heading_deg는 venue +x에서 반시계 각도",
        "version": 1,
        "units": "m",
        "bounds": {"min": [round(minx, 3), round(miny, 3)], "max": [round(maxx, 3), round(maxy, 3)]},
        "dollhouse": {"center": [round((minx + maxx) / 2, 3), round((miny + maxy) / 2, 3)], "size": [round(maxx - minx, 3), round(maxy - miny, 3)]},
        "spawn": spawn,
        "viewpoints": viewpoints,
        "env_emitters": env_emitters(parts),
        "prop_lights": cluster_lights(parts["lights"], spaces),
    }
    common.write_json(common.OUTPUT / "web" / "viewer_config.json", data)
    print(f"[p3_viewer_config] 스폰 {spawn['label']} {spawn['pos']} 방향 {spawn['heading_deg']}° (평균 가시 거리 {spawn['mean_view_m']} m, 경유 {spawn['via']})")
    print(f"  환경 발광체 {len(data['env_emitters'])}개 · 가구 보조광 {len(data['prop_lights'])}개 · 시점 {len(viewpoints)}개")
    print(f"  출력: {common.rel(common.OUTPUT / 'web' / 'viewer_config.json')}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
