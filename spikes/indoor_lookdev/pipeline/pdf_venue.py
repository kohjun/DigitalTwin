"""벡터 PDF 평면도 → venue.json v1.0 초안 (p1_venue.py의 PDF 경로).

기하는 pdf_extract(벡터 해석), 글자는 ocr(로컬 Tesseract, 사용자 허락)로 읽습니다. 글자는 이름·종류를 붙이는 데만
쓰고 위치·치수는 벡터에서만 가져옵니다.

overrides(manual_overrides.json) 중 이 모듈이 다루는 키
- pdf.reference_dims_mm: 축척을 잠글 기준 치수(mm). 없으면 OCR로 읽은 치수 숫자로 잠급니다
- pdf.style_roles: 스타일 역할 덮어쓰기 {"wall": [스타일 키], ...}
- pdf.disable_cuts: 자동으로 만든 닫는 선(문 없는 개구부·열린 경계) 중 끌 ID
- partitions.<id>.type: 열린 경계 종류 open | glass | wall (미확인이면 open으로 두고 경고)
- spaces.<id>.access: open | closed (사무실은 기본 closed → no_go_zone)
- floor_zones.<id>.level_m / walkable, fixed_objects.<id>.height_m, columns_exclude: [col_id]
"""

from __future__ import annotations

import math
import re
from difflib import SequenceMatcher
from pathlib import Path

import pdf_extract as X
from common import Findings
from pdf_plan import read_paths, seg_angle

ROOM_WORDS = [
    ("HALL", "hall"),
    ("화장실", "toilet"),
    ("파우더룸", "powder_room"),
    ("휴게실", "lounge"),
    ("사무실", "office"),
    ("창고", "storage"),
    ("탕비실", "pantry"),
]
FIXED_WORDS = [("BAR", "bar"), ("싱크대", "counter"), ("쇼케이스", "counter"), ("카운터", "counter"), ("냉장고", "counter")]
STAGE_WORDS = ["무대", "STAGE"]
PROP_WORDS = [("당구대", "billiard_table"), ("홀덤", "poker_table"), ("다트", "dart_board"), ("오락기", "arcade_machine"), ("테이블", "table")]
ENTRANCE_WORDS = ["ENT", "입구", "출입구", "ENTRANCE"]
NOTE_WORDS = ["디자인월", "스크린", "빔프로젝트", "음향", "비품"]
CLOSED_BY_DEFAULT = {"office"}
PLACEHOLDER = {"ceiling_m": 3.0, "stage_level_m": 0.3, "bar_height_m": 1.1, "counter_height_m": 0.9}
CHAIR_MAX_M = 0.8


def squash(text: str) -> str:
    """OCR이 한글 글자 사이에 넣은 띄어쓰기를 지웁니다('파 우 더 룸' → '파우더룸')."""
    return re.sub(r"(?<=[가-힣])\s+(?=[가-힣])", "", text).strip()


def has_word(text: str, word: str, ratio: float = 0.75) -> bool:
    plain = re.sub(r"\s+", "", text).upper()
    target = word.upper()
    if target in plain:
        return True
    n = len(target)
    return any(SequenceMatcher(None, plain[i : i + n], target).ratio() >= ratio for i in range(max(1, len(plain) - n + 1)))


def first_match(text: str, table):
    for word, kind in table:
        if has_word(text, word):
            return word, kind
    return None


def refine_scale(scale: dict, objs, roles, dim_values) -> dict:
    """값(mm) = k × 치수선 길이(pt) + c 로 다시 맞춥니다.

    CAD 치수선이 끝 표시(틱) 자리만큼 짧게 그려지면 길이와 상관없는 상수 c가 생기고, 비율(k)만으로 맞추면
    축척이 c/길이만큼 부풀어 보입니다. 기준 치수 + OCR로 읽은 치수(첫 k로 3% 안에 맞는 치수선과 짝지은 것)를
    모두 써서 k와 c를 최소제곱으로 구합니다. 점이 4개 미만이거나 c가 크면(±300mm) 처음 값을 씁니다.
    """
    from shapely.geometry import LineString

    k0 = scale["k_mm_per_pt"]
    pairs = [(row["reference_mm"], row["line_pt"], "reference") for row in scale["matches"] if row.get("used_for_fit")]
    lines = [LineString(seg) for seg in X.dim_segments(objs, roles, min_len_pt=3.0)]
    for value, label in dim_values:
        best = None
        for line in lines:
            diff = abs(seg_angle(*line.coords[:2]) - label.angle % 180)
            if min(diff, 180 - diff) > 8 or line.distance(label.footprint) > 4.0:
                continue
            error = abs(line.length * k0 - value)
            if best is None or error < best[0]:
                best = (error, line.length)
        if best and best[0] <= 0.03 * value and all(abs(v - value) > 0.5 or abs(L - best[1]) > 0.01 for v, L, _ in pairs):
            pairs.append((value, best[1], "ocr"))
    if len(pairs) < 4:
        return {**scale, "offset_mm": 0.0, "model": "ratio", "pairs": len(pairs)}
    n = len(pairs)
    sx = sum(L for _, L, _ in pairs)
    sy = sum(v for v, _, _ in pairs)
    sxx = sum(L * L for _, L, _ in pairs)
    sxy = sum(v * L for v, L, _ in pairs)
    k = (n * sxy - sx * sy) / (n * sxx - sx * sx)
    c = (sy - k * sx) / n
    if abs(c) > 300:
        return {**scale, "offset_mm": 0.0, "model": "ratio", "pairs": n, "rejected_offset_mm": round(c, 1)}
    residuals = [v - (k * L + c) for v, L, _ in pairs]
    rms = math.sqrt(sum(r * r for r in residuals) / n)
    matches = [{**row, "measured_mm": round(row["line_pt"] * k + c, 1), "residual_mm": round(row["line_pt"] * k + c - row["reference_mm"], 1)} for row in scale["matches"]]
    return {
        **scale,
        "k_mm_per_pt": k,
        "k_ratio_only_mm_per_pt": k0,
        "offset_mm": round(c, 1),
        "model": "affine",
        "pairs": n,
        "pairs_from_ocr": sum(1 for *_, src in pairs if src == "ocr"),
        "rms_mm": round(rms, 1),
        "max_abs_residual_mm": round(max(abs(r) for r in residuals), 1),
        "matches": matches,
    }


def build(source: Path, overrides: dict, findings: Findings, out_dir: Path) -> dict:
    import ocr
    from shapely.geometry import LineString, Point, Polygon
    from shapely.geometry.polygon import orient
    from shapely.ops import unary_union

    pdf_cfg = overrides.get("pdf") or {}
    objs, page_size = read_paths(str(source))
    roles, style_stats = X.detect_roles(objs, pdf_cfg.get("style_roles"))

    # 글자(로컬 OCR) -------------------------------------------------------------
    labels: list[X.Label] = []
    if ocr.available():
        cache = ocr.Cache(out_dir / "ocr_cache.json")
        labels = X.read_labels(objs, roles, cache)
        cache.save()
    else:
        findings.add("warning", "OCR_UNAVAILABLE", f"Tesseract를 찾지 못해 글자를 읽지 않았습니다({ocr.TESSERACT}). 실 이름은 overrides로 넣으세요")
    for label in labels:
        label.text = squash(label.text)
    dim_values = []
    for label in labels:
        if label.mode == "dim" and label.conf >= 80 and re.fullmatch(r"\d{1,3}(,\d{3})*|\d+", label.text):
            dim_values.append((int(label.text.replace(",", "")), label))

    # 축척 ---------------------------------------------------------------------
    references = pdf_cfg.get("reference_dims_mm") or []
    reference_source = "overrides" if references else "ocr"
    if not references:
        references = sorted({v for v, _ in dim_values if v >= 3000}, reverse=True)[:8]
    scale = X.lock_scale(objs, roles, references)
    if not scale.get("k_mm_per_pt") or scale.get("fit_count", 0) == 0:
        findings.add("blocking", "SCALE_UNLOCKED", "기준 치수와 맞는 치수선을 찾지 못해 축척을 잠그지 못했습니다. pdf.reference_dims_mm를 확인하세요", "pdf.reference_dims_mm")
        return {"draft": None, "pdf": {"roles": roles.__dict__, "scale": scale}}
    scale = refine_scale(scale, objs, roles, dim_values)
    k = scale["k_mm_per_pt"] / 1000.0
    dim_offset_m = scale.get("offset_mm", 0.0) / 1000.0
    for row in scale["matches"]:
        tolerance = max(50.0, 0.01 * row["reference_mm"])
        if abs(row["residual_mm"]) > tolerance:
            findings.add("warning", "REFERENCE_DIM_MISMATCH", f"기준 치수 {row['reference_mm']:,} mm가 가장 가까운 치수선 {row['measured_mm']:,.0f} mm와 {row['residual_mm']:+.0f} mm 다릅니다", "pdf.reference_dims_mm")

    # 기하 ---------------------------------------------------------------------
    lines, furniture, solids = X.wall_geometry(objs, roles, k)
    arcs = X.find_door_arcs(objs, roles, k, lines)
    doors = X.group_doors(arcs, tol_pt=0.15 / k)
    base = X.base_mass(lines, solids, k)
    gaps = X.doorless_gaps(X.face_segments(lines, solids), base, doors, k)

    def ordered(items, key):
        return sorted(items, key=key)

    door_cuts = [X.Cut(f"dr_{i + 1}", "door", d.a, d.b, d) for i, d in enumerate(ordered(doors, lambda d: (-round((d.a[1] + d.b[1]) / 2), (d.a[0] + d.b[0]) / 2)))]
    gap_cuts = [X.Cut(f"gp_{i + 1}", "doorless", *g) for i, g in enumerate(ordered(gaps, lambda g: (-round((g[0][1] + g[1][1]) / 2), (g[0][0] + g[1][0]) / 2)))]
    disabled = set(pdf_cfg.get("disable_cuts") or [])
    cuts = [c for c in door_cuts + gap_cuts if c.id not in disabled]
    candidates = X.open_side_cuts(lines, solids, base, k)
    opens = X.select_open_sides(lines, solids, cuts, candidates, k)
    open_cuts = [X.Cut(f"os_{i + 1}", "open_side", c.a, c.b) for i, c in enumerate(ordered(opens, lambda c: (-round((c.a[1] + c.b[1]) / 2), (c.a[0] + c.b[0]) / 2)))]
    cuts += [c for c in open_cuts if c.id not in disabled]
    mass = X.wall_mass(lines, solids, cuts, k)
    rooms, counters, _ = X.room_regions(mass, k)
    rooms.sort(key=lambda r: -r.area)

    ox, oy = mass.bounds[0], mass.bounds[1]

    def to_m(p) -> list[float]:
        return [round((p[0] - ox) * k, 3), round((p[1] - oy) * k, 3)]

    def poly_m(poly, tolerance_m=0.02) -> list[list[float]]:
        ring = orient(poly.simplify(tolerance_m / k), 1.0)
        pts = [to_m(p) for p in ring.exterior.coords[:-1]]
        return [p for i, p in enumerate(pts) if p != pts[i - 1]]

    def labels_in(geom, mode="label"):
        return [lb for lb in labels if lb.mode == mode and geom.contains(Point(lb.centre))]

    sources: dict[str, str] = {}

    # 실 ---------------------------------------------------------------------
    space_cfg = overrides.get("spaces") or {}
    spaces, space_polys = [], {}
    used_labels = set()
    for index, room in enumerate(rooms, 1):
        space_id = f"sp_{index}"
        named = [(lb, first_match(lb.text, ROOM_WORDS)) for lb in labels_in(room)]
        named = [(lb, m) for lb, m in named if m]
        if named:
            label, (_, kind) = max(named, key=lambda t: t[0].footprint.area)
            name = label.text
            used_labels.add(label.id)
            sources[f"spaces.{space_id}.name"] = "ocr"
        else:
            name, kind = f"실 {index}", "room"
        spaces.append(
            {
                "id": space_id,
                "name": name,
                "kind": kind,
                "boundary": poly_m(room),
                "ceiling_m": PLACEHOLDER["ceiling_m"],
                "clear_height_m": PLACEHOLDER["ceiling_m"] - 0.2,
                "source": "drawing",
            }
        )
        space_polys[space_id] = room

    # 이름 없는 실: 실 밖에 놓인 실 이름 라벨(말풍선 상자). 라벨 옆에 'N PY' 면적 표기가 있으면 3m 안의 이름 없는 실 중
    # 면적이 가장 가까운 실(±35%), 없으면 2m 안에서 가장 가까운 실에 붙입니다.
    def py_area(label) -> float | None:
        for other in labels:
            m = re.search(r"(\d+(?:\.\d+)?)\s*P\s*Y", other.text.upper().replace(" ", ""))
            if m and math.dist(other.centre, label.centre) * k <= 2.0:
                return float(m.group(1)) * 3.3058
        return None

    for label in labels:
        match_ = first_match(label.text, ROOM_WORDS) if label.mode == "label" else None
        if not match_ or label.id in used_labels or any(p.contains(Point(label.centre)) for p in space_polys.values()):
            continue
        unnamed = [s for s in spaces if s["name"].startswith("실 ")]
        near = [s for s in unnamed if space_polys[s["id"]].distance(Point(label.centre)) * k <= 3.0]
        area = py_area(label)
        target = None
        if area and near:
            best = min(near, key=lambda s: abs(space_polys[s["id"]].area * k * k - area))
            if abs(space_polys[best["id"]].area * k * k - area) <= 0.35 * area:
                target = best
        if target is None:
            close = [s for s in near if space_polys[s["id"]].distance(Point(label.centre)) * k <= 2.0]
            target = min(close, key=lambda s: space_polys[s["id"]].distance(Point(label.centre))) if close else None
        if target:
            target["name"], target["kind"] = label.text, match_[1]
            used_labels.add(label.id)
            sources[f"spaces.{target['id']}.name"] = "ocr_nearby" + (f"(면적 {area:.1f}㎡ 표기로 확인)" if area else "")

    # 문(문 기호가 있는 개구부) -------------------------------------------------------
    openings = []
    rings_m = {s["id"]: s["boundary"] for s in spaces}
    for cut in [c for c in cuts if c.kind == "door"]:
        line = LineString([cut.a, cut.b])
        thr = (tuple(to_m(cut.a)), tuple(to_m(cut.b)))
        touching = [sid for sid, poly in space_polys.items() if poly.distance(line) < 0.05 / k]
        best = None
        for sid in touching:
            ring = rings_m[sid]
            for i in range(len(ring)):
                edge = LineString([ring[i], ring[(i + 1) % len(ring)]])
                score = edge.hausdorff_distance(LineString(thr)) if edge.length >= LineString(thr).length - 0.05 else 1e9
                score = min(score, LineString(thr).hausdorff_distance(edge))
                if best is None or score < best[0]:
                    best = (score, sid, i)
        if best is None or best[0] > 0.2:
            findings.add("warning", "DOOR_NOT_ON_EDGE", f"문 {cut.id}(폭 {LineString(thr).length:.2f} m)을 실 경계 변에 놓지 못했습니다", cut.id)
            continue
        _, host, edge_index = best
        others = [sid for sid in touching if sid != host]
        connects = others[0] if others else "outside"
        ring = rings_m[host]
        p0, p1 = ring[edge_index], ring[(edge_index + 1) % len(ring)]
        length = math.dist(p0, p1)
        width = round(min(LineString(thr).length, length), 3)
        if width > length + 1e-9:
            width = math.floor(length * 1000) / 1000
        start = min(math.dist(p0, thr[0]), math.dist(p0, thr[1]))
        offset = math.floor(max(0.0, min(start, length - width)) * 1000) / 1000
        mid = ((cut.a[0] + cut.b[0]) / 2, (cut.a[1] + cut.b[1]) / 2)
        near_words = [lb.text for lb in labels if lb.mode == "label" and math.dist(lb.centre, mid) * k <= 3.0]
        roles_ = []
        if connects == "outside" and any(has_word(t, w, 0.9) for t in near_words for w in ENTRANCE_WORDS):
            roles_ = ["main_entrance", "entrance", "exit"]
        hinges: list[tuple[float, float]] = []
        for arc in cut.door.arcs:  # 10cm 안의 경첩은 하나로(양방향문은 한 경첩에서 양쪽으로 호를 그림)
            if all(math.dist(arc.hinge, h) * k > 0.1 for h in hinges):
                hinges.append(arc.hinge)
        double_acting = len(cut.door.arcs) > len(hinges)
        swing = None
        if not double_acting:
            ux, uy = (p1[0] - p0[0]) / length, (p1[1] - p0[1]) / length
            inward = (-uy, ux)  # 반시계 경계의 안쪽
            into = cut.door.swing_side[0] * inward[0] + cut.door.swing_side[1] * inward[1] > 0
            hinge = to_m(cut.door.arcs[0].hinge)
            along = (hinge[0] - p0[0]) * ux + (hinge[1] - p0[1]) * uy
            swing = {"hinge": "start" if along < offset + width / 2 else "end", "direction": "into_space" if into else "out_of_space", "leaves": len(hinges)}
        opening = {
            "id": f"op_{len(openings) + 1}",
            "kind": "door",
            "space_id": host,
            "edge_index": edge_index,
            "offset_m": offset,
            "width_m": width,
            "height_m": 2.1,
            "connects_to": connects,
            "roles": roles_,
            "passable": True,
            "source": "drawing",
        }
        if swing:
            opening["swing"] = swing
        cut.note = opening["id"]
        openings.append(opening)
    if not any("main_entrance" in o["roles"] for o in openings):
        outside = [o for o in openings if o["connects_to"] == "outside"]
        if outside:
            main = max(outside, key=lambda o: o["width_m"])
            main["roles"] = ["main_entrance", "entrance", "exit"]
            findings.add("warning", "MAIN_ENTRANCE_GUESSED", f"ENT·입구 표기를 찾지 못해 가장 넓은 외부 문 {main['id']}를 주출입구로 정했습니다", f"openings.{main['id']}.roles")

    # 기둥 ---------------------------------------------------------------------
    excluded = set(overrides.get("columns_exclude") or [])
    columns = []
    for solid in sorted(solids, key=lambda s: (-round(s.centroid.y), s.centroid.x)):
        rect = solid.minimum_rotated_rectangle
        c = list(rect.exterior.coords)
        a, b = math.dist(c[0], c[1]) * k, math.dist(c[1], c[2]) * k
        if not (0.05 <= solid.area * k * k <= 2.0 and max(a, b) <= 2.0):
            continue  # 굵은 벽
        column_id = f"col_{len(columns) + 1}"
        if column_id in excluded:
            continue
        if solid.area / rect.area >= 0.9:
            angle = math.degrees(math.atan2(c[1][1] - c[0][1], c[1][0] - c[0][0])) % 90
            footprint = {"shape": "rect", "center": to_m((rect.centroid.x, rect.centroid.y)), "size": [round(a, 3), round(b, 3)], "rotation_deg": round(angle, 1)}
        else:
            footprint = {"shape": "polygon", "points": poly_m(solid, 0.01)}
        columns.append({"id": column_id, "footprint": footprint, "source": "drawing"})

    # 고정 시설(BAR·카운터), 소품 참고 ------------------------------------------------
    fixed_cfg = overrides.get("fixed_objects") or {}
    fixed_objects, props = [], []

    def footprint_of(poly):
        rect = poly.minimum_rotated_rectangle
        c = list(rect.exterior.coords)
        a, b = math.dist(c[0], c[1]) * k, math.dist(c[1], c[2]) * k
        angle = math.degrees(math.atan2(c[1][1] - c[0][1], c[1][0] - c[0][0]))
        return rect, a, b, angle

    def add_fixed(kind, text, poly):
        fixed_id = f"fx_{kind}" if not any(f["id"] == f"fx_{kind}" for f in fixed_objects) else f"fx_{kind}_{len(fixed_objects) + 1}"
        default = PLACEHOLDER["bar_height_m"] if kind == "bar" else PLACEHOLDER["counter_height_m"]
        height = (fixed_cfg.get(fixed_id) or {}).get("height_m")
        sources[f"fixed_objects.{fixed_id}.height_m"] = "override" if height is not None else "placeholder"
        fixed_objects.append(
            {
                "id": fixed_id,
                "kind": kind,
                "footprint": {"shape": "polygon", "points": poly_m(poly, 0.01)},
                "height_m": float(height) if height is not None else default,
                "mobility": "fixed",
                "source": "drawing",
                "_label": text,
            }
        )

    def add_prop(kind, text, poly, origin):
        rect, a, b, angle = footprint_of(poly)
        props.append(
            {
                "id": f"prop_{kind}_{sum(1 for p in props if p['kind'] == kind) + 1}",
                "kind": kind,
                "label": text,
                "center": to_m((poly.centroid.x, poly.centroid.y)),
                "size_m": [round(max(a, b), 3), round(min(a, b), 3)],
                "rotation_deg": round((angle if a >= b else angle + 90) % 180, 1),
                "polygon": poly_m(poly, 0.01),
                "from": origin,
                "source": "drawing",
            }
        )

    for part in furniture:
        filled = Polygon(part.exterior).buffer(-0.6) if part.geom_type == "Polygon" else part
        if filled.is_empty:
            filled = part
        inside = labels_in(Polygon(part.exterior))
        kinds = {m[1] for lb in inside if (m := first_match(lb.text, FIXED_WORDS))}
        if kinds:
            add_fixed("bar" if "bar" in kinds else "counter", " / ".join(lb.text for lb in inside), filled)
            continue
        prop = next((m for lb in inside if (m := first_match(lb.text, PROP_WORDS))), None)
        _, a, b, _ = footprint_of(filled)
        roundish = abs(filled.area - math.pi * (max(a, b) / k / 2) ** 2) / filled.area < 0.25 if filled.area else False
        add_prop(prop[1] if prop else ("round_table" if roundish else "furniture"), " / ".join(lb.text for lb in inside), filled, "wall_style_isolated")
    for counter in counters:
        inside = labels_in(counter)
        fixed = next((m for lb in inside if (m := first_match(lb.text, FIXED_WORDS))), None)
        if fixed:
            add_fixed("counter", " / ".join(lb.text for lb in inside), counter)

    # 무대(단차)·기타 물체: 벽·치수·글자·채움이 아닌 선 스타일. 같은 스타일끼리 닿는 조각을 묶어 볼록 껍질로 봅니다
    # (무대처럼 직선·모서리 호가 따로 그려진 U자 외곽도 하나의 도형이 됩니다).
    from shapely.geometry import MultiPoint

    door_paths = {a.path_index for a in arcs}
    door_zone = unary_union([Point(a.hinge).buffer(a.radius_pt * 1.05) for a in arcs]) if arcs else None
    zone_cfg = overrides.get("floor_zones") or {}
    floor_zones = []
    by_style: dict[str, list] = {}
    for o in objs:
        if roles.of(o.style.key) != "other" or o.style.stroke is None or o.index in door_paths:
            continue
        pts = [p for sub in o.subpaths for p in sub.points()]
        if len(pts) >= 2:
            by_style.setdefault(o.style.key, []).append((o, pts))
    shapes = []
    for key, items in by_style.items():
        merged = unary_union([LineString(pts).buffer(0.6) for _, pts in items])
        for blob in getattr(merged, "geoms", [merged]):
            pts = [p for _, member in items if LineString(member).intersects(blob) for p in member]
            hull = MultiPoint(pts).convex_hull
            if hull.geom_type != "Polygon" or hull.area * k * k < 0.05:
                continue
            if door_zone is not None and hull.intersection(door_zone).area > 0.6 * hull.area:
                continue  # 문짝
            shapes.append((key, hull))
    for key, poly in shapes:
        if True:
            inside = labels_in(poly)
            if any(has_word(lb.text, w) for lb in inside for w in STAGE_WORDS):
                zone_id = "fz_stage" if not floor_zones else f"fz_stage_{len(floor_zones) + 1}"
                cfg = zone_cfg.get(zone_id) or {}
                sources[f"floor_zones.{zone_id}.level_m"] = "override" if cfg.get("level_m") is not None else "placeholder"
                floor_zones.append(
                    {
                        "id": zone_id,
                        "kind": "stage",
                        "boundary": poly_m(poly, 0.01),
                        "level_m": float(cfg["level_m"]) if cfg.get("level_m") is not None else PLACEHOLDER["stage_level_m"],
                        "walkable": bool(cfg.get("walkable", False)),
                        "source": "drawing",
                    }
                )
                continue
            _, a, b, _ = footprint_of(poly)
            prop = next((m for lb in inside if (m := first_match(lb.text, PROP_WORDS))), None)
            if prop:
                kind = prop[1]
            elif max(a, b) <= CHAIR_MAX_M:
                kind = "chair"
            elif 1.5 <= max(a, b) <= 3.0 and 0.6 <= min(a, b) <= 1.4:
                kind = "table"
            else:
                kind = "object"
            add_prop(kind, " / ".join(lb.text for lb in inside), poly, key)

    # 사무실 접근 제한(기본) ----------------------------------------------------------
    no_go_zones = []
    for space in spaces:
        access = (space_cfg.get(space["id"]) or {}).get("access")
        closed = access == "closed" or (access is None and space["kind"] in CLOSED_BY_DEFAULT)
        sources[f"spaces.{space['id']}.access"] = "override" if access else ("default_closed" if closed else "open")
        if closed:
            no_go_zones.append({"id": f"ng_{space['id']}", "boundary": space["boundary"], "reason": f"{space['name']} 접근 제한(기본값, overrides spaces.{space['id']}.access로 변경)"})

    # 열린 경계 종류(유리 파티션 여부) --------------------------------------------------------
    partition_cfg = overrides.get("partitions") or {}
    partitions = []
    for cut in [c for c in cuts if c.kind == "open_side"]:
        kind = (partition_cfg.get(cut.id) or {}).get("type")
        a, b = to_m(cut.a), to_m(cut.b)
        partitions.append({"id": cut.id, "a": a, "b": b, "length_m": round(math.dist(a, b), 3), "type": kind or "open", "resolved": kind is not None})
        if kind in ("glass", "wall"):
            strip = LineString([cut.a, cut.b]).buffer(0.05 / k, cap_style="flat")
            no_go_zones.append({"id": f"ng_{cut.id}", "boundary": poly_m(strip, 0.005), "reason": f"{'유리 파티션' if kind == 'glass' else '벽'}({cut.id})"})

    # 도면 치수(OCR 숫자 ↔ 치수선) ----------------------------------------------------------
    dim_lines = [LineString(seg) for seg in X.dim_segments(objs, roles, min_len_pt=3.0)]
    measurements, unmatched = [], []
    for value, label in dim_values:
        if value < 1000:
            continue  # 1m 미만 사슬 치수는 끝 처리가 달라 대조에서 뺍니다
        best = None
        for line in dim_lines:
            diff = abs(seg_angle(*line.coords[:2]) - label.angle % 180)
            if min(diff, 180 - diff) > 8 or line.distance(label.footprint) > 4.0:
                continue
            error = abs(line.length * k * 1000 - value)
            if best is None or error < best[0]:
                best = (error, line)
        if best is None or best[0] > 0.03 * value:
            unmatched.append({"text": label.text, "at": to_m(label.centre), "nearest_error_mm": round(best[0]) if best else None})
            continue
        (x1, y1), (x2, y2) = best[1].coords[:2]
        # 치수선은 끝 표시 자리만큼 짧게 그려져 있습니다(refine_scale의 offset). 양 끝을 그 절반씩 늘려 실제 치수 구간으로.
        length_pt = math.dist((x1, y1), (x2, y2)) or 1.0
        ext = dim_offset_m / 2 / k
        ux, uy = (x2 - x1) / length_pt, (y2 - y1) / length_pt
        p, q = to_m((x1 - ux * ext, y1 - uy * ext)), to_m((x2 + ux * ext, y2 + uy * ext))
        ref = f"span/{p[0]},{p[1]},{q[0]},{q[1]}"
        if all(m["target_ref"] != ref for m in measurements):
            measurements.append({"target_ref": ref, "measured_m": round(value / 1000, 3), "method": "drawing"})

    # 정리 ---------------------------------------------------------------------
    for item in fixed_objects:
        item.pop("_label", None)
    notes = [
        {"text": lb.text, "at": to_m(lb.centre), "conf": lb.conf}
        for lb in labels
        if lb.mode == "label" and lb.conf >= 60 and any(has_word(lb.text, w) for w in NOTE_WORDS)
    ]
    geometry = {
        "schema_version": "1.0",
        "units": "m",
        "origin_note": f"PDF 벡터 추출. 원점 = 벽 왼쪽 아래 (페이지 좌표 {ox:.1f}, {oy:.1f} pt, 1 pt = {k * 1000:.3f} mm)",
        "floors": [
            {
                "id": "fl_1",
                "name": "1F",
                "elevation_m": 0,
                "spaces": spaces,
                "openings": openings,
                "columns": columns,
                "fixed_objects": fixed_objects,
                "floor_zones": floor_zones,
                "no_go_zones": no_go_zones,
            }
        ],
    }
    summary = {
        "spaces": len(spaces),
        "doors": len(openings),
        "doors_unmatched": len([c for c in cuts if c.kind == "door"]) - len(openings),
        "columns": len(columns),
        "dimensions": len(measurements),
        "overridden_dimensions": [],
        "main_entrance_guessed": None,
        "ignored_entities": 0,
        "fixed_objects": len(fixed_objects),
        "floor_zones": len(floor_zones),
        "props": len(props),
        "doorless_openings": len([c for c in cuts if c.kind == "doorless"]),
        "open_sides": len(partitions),
    }
    cut_rows = [{"id": c.id, "kind": c.kind, "a": to_m(c.a), "b": to_m(c.b), "opening": c.note or None} for c in cuts]
    pdf_info = {
        "page_size_pt": list(page_size),
        "origin_pt": [ox, oy],
        "k_mm_per_pt": scale["k_mm_per_pt"],
        "scale": {**scale, "reference_source": reference_source},
        "roles": {name: getattr(roles, name) for name in ("wall", "solid", "dim", "glyph", "other")},
        "style_stats": style_stats,
        "cuts": cut_rows,
        "partitions": partitions,
        "labels": [{"id": lb.id, "text": lb.text, "conf": lb.conf, "mode": lb.mode, "at": to_m(lb.centre)} for lb in labels if lb.text],
        "unmatched_dims": unmatched,
        "notes": notes,
    }
    return {"draft": {"geometry": geometry, "measurements": measurements, "summary": summary}, "pdf": pdf_info, "props": props, "sources": sources}
