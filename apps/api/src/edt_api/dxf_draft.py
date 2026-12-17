"""DXF → 공간 초안(VenueGeometry + 도면 치수 실측값). AI·OCR 없이 벡터 데이터만 해석합니다.

1. 레이어 이름과 객체 종류로 벽·문·기둥·치수·문자·무시(가구 등)를 나눕니다.
2. 벽선에 문 블록의 문턱선을 더해 면(polygonize)을 만들고, 두꺼운 면은 실, 얇은 면은 벽으로 봅니다.
   문턱선이 실 경계의 한 변이 되므로 그 변에 문을 둡니다. 양쪽 실/바깥으로 connects_to를 정합니다.
3. 문 근처 문자(비상구, 주출입구, 반입구)로 용도를, 실 안의 가장 큰 문자로 실 이름을 정합니다.
4. 치수 객체는 실제 기하 길이와 표시 글자를 비교해 덮어쓴 치수를 찾고, 표시 값을 실측(method=drawing)으로 등록합니다.

좌표 원점은 parse_dxf와 같게(모든 선의 최소 x, y) 맞춰 트레이서의 DXF 밑그림과 겹치게 합니다.
결과는 초안입니다. 천장 높이는 평면에 없어 기본값으로 두고, 승인 전 사람이 검수합니다.
"""

from __future__ import annotations

import itertools
import math
import re

LAYER_RULES = [
    ("ignore", ("FURN", "FUR", "가구", "EQUIP", "집기", "GRID", "그리드")),
    ("wall", ("WALL", "벽", "WAL")),
    ("door", ("DOOR", "문", "DR")),
    ("column", ("COL", "기둥")),
    ("dim", ("DIM", "치수")),
    ("text", ("TEXT", "TXT", "문자", "ROOM", "실명", "NAME")),
]
EXIT_WORDS = re.compile(r"비상구|피난|EXIT|非常", re.IGNORECASE)
MAIN_WORDS = re.compile(r"주\s*출입구|정문|MAIN|ENTRANCE|(?<!반)입구", re.IGNORECASE)
LOADING_WORDS = re.compile(r"반입|하역|LOADING", re.IGNORECASE)
MIN_ROOM_AREA_M2 = 2.0
THIN_FACE_M = 0.4  # 이보다 얇게 깎이면 벽 조각
THRESHOLD_EXTEND_M = 0.02  # 문턱선을 늘려 문설주와 확실히 만나게 함(부동소수 오차)
LABEL_RADIUS_M = 3.0
DEFAULT_CEILING_M = 3.0


def extract(source: str, unit_to_m: float, origin: tuple[float, float]) -> dict:
    import ezdxf
    from edt_domain.schema import VenueGeometry
    from ezdxf import bbox as ezbbox
    from shapely.geometry import LineString, MultiLineString, Point, Polygon
    from shapely.geometry.polygon import orient
    from shapely.ops import polygonize, unary_union

    doc = ezdxf.readfile(source)
    k = unit_to_m
    ox, oy = origin
    to_m = lambda v: ((float(v[0]) - ox) * k, (float(v[1]) - oy) * k)

    def kind_of(entity) -> str:
        t = entity.dxftype()
        if t == "DIMENSION":
            return "dim"
        if t in ("TEXT", "MTEXT"):
            return "text"
        layer = entity.dxf.layer.upper()
        for kind, keys in LAYER_RULES:
            if any(key.upper() in layer for key in keys):
                return kind
        if t == "INSERT" and any(e.dxftype() == "ARC" for e in doc.blocks[entity.dxf.name]):
            return "door"  # 레이어가 엉뚱해도 원호가 든 블록은 문으로 봅니다.
        return "other"

    groups: dict[str, list] = {}
    for entity in doc.modelspace():
        groups.setdefault(kind_of(entity), []).append(entity)

    def segments(entity):
        t = entity.dxftype()
        if t == "LINE":
            yield to_m(entity.dxf.start), to_m(entity.dxf.end)
        elif t == "LWPOLYLINE":
            points = [to_m(p) for p in entity.get_points("xy")]
            if entity.closed:
                points.append(points[0])
            yield from itertools.pairwise(points)
        elif t == "POLYLINE":
            points = [to_m(v.dxf.location) for v in entity.vertices]
            if entity.is_closed:
                points.append(points[0])
            yield from itertools.pairwise(points)
        elif t == "ARC":
            points = [to_m(p) for p in entity.flattening(0.01 / k)]
            yield from itertools.pairwise(points)

    walls = [LineString(s) for e in groups.get("wall", []) for s in segments(e) if s[0] != s[1]]
    if not walls:
        raise ValueError("벽 레이어(WALL·벽)를 찾지 못했습니다")

    doors_raw = []
    for insert in groups.get("door", []):
        if insert.dxftype() != "INSERT":
            continue
        block = doc.blocks[insert.dxf.name]
        extent = ezbbox.extents(block)
        width = (extent.extmax.x - extent.extmin.x) * abs(insert.dxf.xscale) * k
        if width <= 0:
            continue
        angle = math.radians(insert.dxf.rotation)
        ux, uy = math.cos(angle), math.sin(angle)
        a = to_m(insert.dxf.insert)
        b = (a[0] + width * ux, a[1] + width * uy)
        e = THRESHOLD_EXTEND_M
        doors_raw.append(
            {
                "threshold": LineString([a, b]),
                "cutter": LineString([(a[0] - e * ux, a[1] - e * uy), (b[0] + e * ux, b[1] + e * uy)]),
                "width": width,
                "leaves": max(1, sum(1 for x in block if x.dxftype() == "ARC")),
            }
        )

    faces = list(polygonize(unary_union(MultiLineString(walls + [d["cutter"] for d in doors_raw]))))
    rooms = sorted((f for f in faces if f.area >= MIN_ROOM_AREA_M2 and not f.buffer(-THIN_FACE_M).is_empty), key=lambda f: -f.area)
    if not rooms:
        raise ValueError("벽으로 닫힌 실을 찾지 못했습니다. 문 블록이 벽 틈에 놓였는지 확인하세요")

    texts = []
    for t in groups.get("text", []):
        if t.dxftype() == "MTEXT":
            content, position, height = t.plain_text(), t.dxf.insert, t.dxf.char_height
        else:
            aligned = t.dxf.hasattr("align_point") and (t.dxf.get("halign", 0) or t.dxf.get("valign", 0))
            content, position, height = t.dxf.text, (t.dxf.align_point if aligned else t.dxf.insert), t.dxf.height
        if content.strip():
            texts.append({"text": content.strip(), "at": Point(to_m(position)), "height": height * k})

    spaces = []
    for index, face in enumerate(rooms, 1):
        inside = sorted((t for t in texts if face.contains(t["at"])), key=lambda t: -t["height"])
        polygon = orient(face.simplify(0.005), 1.0)
        spaces.append(
            {
                "id": f"sp_{index}",
                "name": inside[0]["text"] if inside else f"실 {index}",
                "kind": "hall" if index == 1 else "room",
                "boundary": [[round(x, 3), round(y, 3)] for x, y in polygon.exterior.coords[:-1]],
                "ceiling_m": DEFAULT_CEILING_M,
                "clear_height_m": DEFAULT_CEILING_M - 0.2,
                "source": "drawing",
                "_face": face,
            }
        )

    openings, unmatched = [], 0
    for number, door in enumerate(doors_raw, 1):
        threshold = door["threshold"]
        middle = threshold.interpolate(0.5, normalized=True)
        sides = [s for s in spaces if s["_face"].exterior.buffer(0.01).contains(threshold)]
        if not sides:
            unmatched += 1
            continue
        host, other = sides[0], (sides[1]["id"] if len(sides) > 1 else "outside")
        ring = host["boundary"]
        jambs = [Point(p) for p in threshold.coords]
        edges = [LineString([a, b]) for a, b in zip(ring, ring[1:] + ring[:1])]
        # Both jambs must lie on the host edge, which can extend far beyond the door.
        errors = [max(wall.distance(jamb) for jamb in jambs) for wall in edges]
        edge = min(range(len(edges)), key=errors.__getitem__)
        if errors[edge] > 0.01:
            unmatched += 1
            continue
        wall = edges[edge]
        length = wall.length
        # 좌표를 mm 단위로 반올림해 변 길이가 2.3999…가 될 수 있습니다. door_frame 허용 오차(1e-9) 안이면 2.4 그대로 둡니다.
        width = round(min(door["width"], length), 3)
        if width > length + 1e-9:
            width = math.floor(length * 1000) / 1000
        start = min(wall.project(jamb) for jamb in jambs)
        near = [t["text"] for t in texts if t["at"].distance(middle) <= LABEL_RADIUS_M]
        roles: list[str] = []
        if other == "outside" and not any(LOADING_WORDS.search(s) for s in near):
            if any(EXIT_WORDS.search(s) for s in near):
                roles = ["exit", "emergency_exit"]
            elif any(MAIN_WORDS.search(s) for s in near):
                roles = ["main_entrance", "entrance", "exit"]
        openings.append(
            {
                "id": f"op_{number}",
                "kind": "door",
                "space_id": host["id"],
                "edge_index": edge,
                "offset_m": math.floor(max(0.0, min(start, length - width)) * 1000) / 1000,
                "width_m": width,
                "height_m": 2.1,
                "connects_to": other,
                "roles": roles,
                "passable": True,
                "source": "drawing",
            }
        )
    guessed = None
    if not any("main_entrance" in o["roles"] for o in openings):
        candidates = [o for o in openings if o["connects_to"] == "outside" and not o["roles"]]
        if candidates:
            main = max(candidates, key=lambda o: o["width_m"])
            main["roles"] = ["main_entrance", "entrance", "exit"]
            guessed = main["id"]

    columns, seen = [], []
    for entity in groups.get("column", []):
        if entity.dxftype() == "LWPOLYLINE" and entity.closed:
            shape = Polygon([to_m(p) for p in entity.get_points("xy")])
        elif entity.dxftype() == "HATCH" and entity.paths.paths:
            vertices = [to_m(v) for v in getattr(entity.paths.paths[0], "vertices", [])]
            if len(vertices) < 3:
                continue
            shape = Polygon(vertices)
        else:
            continue
        if not shape.is_valid or shape.area <= 0:
            continue
        centre = shape.centroid
        if any(centre.distance(s) < 0.01 for s in seen):
            continue
        seen.append(centre)
        corners = list(shape.minimum_rotated_rectangle.exterior.coords)
        rotation = math.degrees(math.atan2(corners[1][1] - corners[0][1], corners[1][0] - corners[0][0])) % 90
        columns.append(
            {
                "id": f"col_{len(columns) + 1}",
                "footprint": {
                    "shape": "rect",
                    "center": [round(centre.x, 3), round(centre.y, 3)],
                    "size": [round(math.dist(corners[0], corners[1]), 3), round(math.dist(corners[1], corners[2]), 3)],
                    "rotation_deg": round(rotation, 1),
                },
                "source": "drawing",
            }
        )

    measurements, overridden = [], []
    for dim in groups.get("dim", []):
        try:
            actual = float(dim.get_measurement()) * k
        except Exception:  # noqa: BLE001, S112 - 각도·반경 치수 등은 건너뜁니다.
            continue
        if not math.isfinite(actual) or actual <= 0 or not dim.dxf.hasattr("defpoint2"):
            continue
        label = dim.dxf.get("text", "<>")
        shown = actual
        if label not in ("", "<>"):
            match = re.search(r"\d+(?:\.\d+)?", label.replace(",", ""))
            shown = float(match.group()) * k if match else actual
        if abs(shown - actual) > 0.005:
            overridden.append({"shown_m": round(shown, 3), "actual_m": round(actual, 3)})
        p1, p2 = to_m(dim.dxf.defpoint2), to_m(dim.dxf.defpoint3)
        angle = math.radians(dim.dxf.get("angle", 0.0))
        u = (math.cos(angle), math.sin(angle))
        sign = 1 if (p2[0] - p1[0]) * u[0] + (p2[1] - p1[1]) * u[1] >= 0 else -1
        q = (p1[0] + u[0] * actual * sign, p1[1] + u[1] * actual * sign)
        target = None
        for space in spaces:
            ring = space["boundary"]
            for i in range(len(ring)):
                a, b = ring[i], ring[(i + 1) % len(ring)]
                vx, vy = b[0] - a[0], b[1] - a[1]
                length = math.hypot(vx, vy)
                if length and abs(length - actual) < 0.01 and abs(vx * u[1] - vy * u[0]) / length < 0.01:
                    target = f"space/{space['id']}/edge/{i}"
                    break
            if target:
                break
        target = target or f"span/{round(p1[0], 3)},{round(p1[1], 3)},{round(q[0], 3)},{round(q[1], 3)}"
        if all(m["target_ref"] != target for m in measurements):
            measurements.append({"target_ref": target, "measured_m": round(shown, 3), "method": "drawing"})

    clean = lambda rows: [{key: value for key, value in row.items() if not key.startswith("_")} for row in rows]
    geometry = {
        "schema_version": "1.0",
        "units": "m",
        "origin_note": "DXF 자동 추출 초안. 원점 = 도면 선 전체의 왼쪽 아래",
        "floors": [{"id": "fl_1", "name": "1F", "elevation_m": 0, "spaces": clean(spaces), "openings": openings, "columns": columns}],
    }
    VenueGeometry.model_validate(geometry)
    counts = {key: len(value) for key, value in groups.items()}
    return {
        "geometry": geometry,
        "measurements": measurements,
        "summary": {
            "spaces": len(spaces),
            "doors": len(openings),
            "doors_unmatched": unmatched,
            "columns": len(columns),
            "dimensions": len(measurements),
            "overridden_dimensions": overridden,
            "main_entrance_guessed": guessed,
            "ignored_entities": counts.get("ignore", 0) + counts.get("other", 0),
        },
    }
