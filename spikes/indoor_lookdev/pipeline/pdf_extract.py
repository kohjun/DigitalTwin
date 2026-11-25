"""벡터 PDF 평면도 → 공간 초안. AI 없이 벡터 기하만 해석합니다(글자는 ocr.py, 사용자 허락 하의 로컬 OCR).

절차
1. 스타일 역할 추정(roles): 선 굵기·색·채움 조합마다 벽/채움 벽·기둥/치수/글자/기타를 정합니다.
   - 벽: 굵은 선 스타일 중 연결망이 가장 넓게 퍼진 것 + 그 망에 붙은 곡선 없는 굵은 선 스타일
   - 채움 벽·기둥: 곡선 없는 채움 다각형(삼각형으로 쪼개진 CAD 채움 포함)이 0.1㎡ 이상으로 합쳐지는 스타일
   - 치수: 가는 선(0.2pt 이하) 중 곡선 없는 긴 직선 스타일
   - 글자: 조각이 아주 작은 채움 스타일(글자 윤곽)
   manual_overrides.json의 pdf.style_roles로 덮어쓸 수 있습니다.
2. 축척: 치수선 길이(pt)와 기준 치수(mm, 사용자 입력)를 맞춰 mm/pt를 최소제곱으로 잠급니다.
3. 문: 반지름 0.55–1.5m, 90° 안팎으로 도는 호. 호의 중심 = 경첩. 문설주(닫힌 위치) 판정은 find_door_arcs 참고.
   한 직선 위에서 맞닿는 호는 한 문(양개문·양방향문)으로 묶습니다.
4. 벽 망과 떨어진 작은 벽 스타일 도형(원형 테이블, 바, 당구대 등)은 가구로 뺍니다.
5. 벽 덩어리 = 벽선 버퍼(WALL_INK_M) ∪ 채움 벽·기둥 ∪ 닫는 선, 작은 틈 메우기(GAP_CLOSE_M).
   닫는 선: 문턱선, 문 없는 개구부(한 직선 위 벽선 사이 0.4–1.5m 틈), 열린 경계(벽 연장선이 기둥에 닿고
   룸처럼 닫히는 곳).
6. 실 = 벽 덩어리의 구멍. 버퍼만큼 다시 넓혀 실제 벽 안쪽 면에 맞춥니다. 얇은 구멍은 벽 속, 중간 폭은 카운터 후보.
7. 글자: 글자 윤곽 채움을 덩어리로 묶어 ocr.py로 읽고(치수선 옆은 숫자만), 실 이름·물체 종류에 씁니다.
"""

from __future__ import annotations

import math
from collections import defaultdict
from dataclasses import dataclass, field

from pdf_plan import PathObj, seg_angle, seg_length

WALL_INK_M = 0.06  # 벽선 버퍼(반폭). 이중선 간격 0.12m 이하는 하나로 합쳐집니다.
GAP_CLOSE_M = 0.08  # 벽 덩어리 틈 메우기(부풀렸다 되돌림). 선 끝 사이 약 0.28m 이하 틈을 닫습니다. 문 없는 개구부는 그대로
FURNITURE_MAX_M = 9.5  # 벽 망과 떨어진 벽 스타일 도형 중 이보다 작은 것은 가구
DOOR_RADIUS_M = (0.55, 1.5)
DOOR_SWEEP_DEG = (70.0, 110.0)
ROOM_MIN_WIDTH_M = 0.9  # 이보다 좁은 구멍은 실이 아님
COUNTER_MIN_WIDTH_M = 0.3  # 이 폭 이상 ROOM 미만인 구멍은 카운터류(고정 시설 후보)
MIN_ROOM_AREA_M2 = 1.0


@dataclass
class Roles:
    wall: list[str] = field(default_factory=list)
    solid: list[str] = field(default_factory=list)
    dim: list[str] = field(default_factory=list)
    glyph: list[str] = field(default_factory=list)
    other: list[str] = field(default_factory=list)

    def of(self, key: str) -> str:
        for name in ("wall", "solid", "dim", "glyph"):
            if key in getattr(self, name):
                return name
        return "other"


def _points(sub) -> list[tuple[float, float]]:
    return sub.points()


def detect_roles(objs: list[PathObj], override: dict | None = None) -> tuple[Roles, dict]:
    from shapely.geometry import LineString, Polygon
    from shapely.ops import unary_union

    groups: dict[str, list[PathObj]] = defaultdict(list)
    for o in objs:
        groups[o.style.key].append(o)
    stats = {}
    for key, items in groups.items():
        segs = [s for o in items for s in o.segments()]
        lengths = sorted(seg_length(*s) for s in segs) or [0.0]
        sizes = sorted(max(o.bbox()[2] - o.bbox()[0], o.bbox()[3] - o.bbox()[1]) for o in items)
        stats[key] = {
            "paths": len(items),
            "curves": sum(1 for o in items for sp in o.subpaths if sp.has_curve),
            "lines": len(segs),
            "max_len_pt": round(lengths[-1], 2),
            "median_path_size_pt": round(sizes[len(sizes) // 2], 2),
            "stroke": items[0].style.stroke is not None,
            "fill": items[0].style.fill is not None,
            "width": items[0].style.width,
        }

    roles = Roles()
    # 글자 윤곽: 채움 + 조각이 아주 작음(중앙 크기 6pt 미만)
    for key, s in stats.items():
        if s["fill"] and not s["stroke"] and s["median_path_size_pt"] < 6.0 and s["paths"] >= 5:
            roles.glyph.append(key)
    # 채움 벽·기둥: 곡선 없는 채움으로 합치면 0.1㎡(임시로 pt² 기준 60) 이상 조각이 생김
    for key, s in stats.items():
        if s["fill"] and not s["stroke"] and s["curves"] == 0 and key not in roles.glyph:
            polys = [Polygon(sp.points()).buffer(0) for o in groups[key] for sp in o.subpaths if len(sp.points()) >= 3]
            merged = unary_union([p.buffer(0.05) for p in polys if p.area > 0])
            if any(p.area > 60 for p in getattr(merged, "geoms", [merged])):
                roles.solid.append(key)
    # 치수: 가는 선, 곡선 없음, 긴 직선
    for key, s in stats.items():
        if s["stroke"] and s["width"] <= 0.2 and s["curves"] == 0 and s["max_len_pt"] > 100:
            roles.dim.append(key)
    # 벽: 굵은 선 스타일 중 가장 큰 연결망에 선분이 가장 많은 것(도면 테두리처럼 길지만 몇 줄뿐인 선은 제외)
    def network_size(key):
        lines = [LineString(seg) for o in groups[key] for seg in o.segments()]
        if not lines:
            return 0
        merged = unary_union([line.buffer(0.6) for line in lines])
        biggest = max(getattr(merged, "geoms", [merged]), key=lambda g: g.area)
        return sum(1 for line in lines if biggest.contains(line))

    candidates = [k for k, s in stats.items() if s["stroke"] and s["width"] >= 0.5 and k not in roles.dim]
    if candidates:
        main = max(candidates, key=network_size)
        roles.wall.append(main)
        main_net = unary_union([LineString(seg).buffer(0.6) for o in groups[main] for seg in o.segments()])
        main_part = max(getattr(main_net, "geoms", [main_net]), key=lambda g: g.area)
        hull = main_part.convex_hull.buffer(30.0)
        for key in candidates:
            s = stats[key]
            if key == main or s["curves"] > 0:
                continue
            segs = [seg for o in groups[key] for seg in o.segments()]
            inside = sum(1 for seg in segs if hull.contains(LineString(seg)))
            touching = sum(1 for seg in segs if LineString(seg).buffer(0.6).intersects(main_part))
            if segs and inside / len(segs) >= 0.5 and touching >= 1:
                roles.wall.append(key)
    roles.other = [k for k in stats if roles.of(k) == "other"]

    for name, keys in (override or {}).items():
        if hasattr(roles, name) and keys is not None:
            for role_name in ("wall", "solid", "dim", "glyph", "other"):
                setattr(roles, role_name, [k for k in getattr(roles, role_name) if k not in keys])
            getattr(roles, name).extend(keys)
    return roles, stats


# 축척 -------------------------------------------------------------------------------


def dim_segments(objs: list[PathObj], roles: Roles, min_len_pt: float = 15.0):
    return [seg for o in objs if o.style.key in roles.dim for seg in o.segments() if seg_length(*seg) >= min_len_pt]


def lock_scale(objs: list[PathObj], roles: Roles, references_mm: list[float]) -> dict:
    """기준 치수(mm)와 치수선 길이(pt)로 mm/pt를 잠급니다.

    모든 (기준, 치수선) 쌍에서 k 후보를 만들고, 기준 치수가 가장 많이 0.3% 안에 맞는 k를 고른 뒤 맞은 쌍으로
    최소제곱 k를 다시 구합니다. 기준마다 가장 가까운 치수선과 잔차를 돌려줍니다.
    """
    lengths = sorted({round(seg_length(*seg), 3) for seg in dim_segments(objs, roles)}, reverse=True)
    if not references_mm or not lengths:
        return {"k_mm_per_pt": None, "matches": [], "reason": "기준 치수나 치수선이 없습니다"}
    best = None
    for value in references_mm:
        for length in lengths:
            k = value / length
            matched = []
            for ref in references_mm:
                nearest = min(lengths, key=lambda L: abs(L * k - ref))
                if abs(nearest * k - ref) <= 0.003 * ref:
                    matched.append((ref, nearest))
            score = (len(matched), -abs(math.log(k)))
            if best is None or score > best[0]:
                best = (score, k, matched)
    _, k0, matched = best
    if len(matched) >= 1:
        k = sum(v * L for v, L in matched) / sum(L * L for _, L in matched)
    else:
        k = k0
    rows = []
    for ref in references_mm:
        nearest = min(lengths, key=lambda L: abs(L * k - ref))
        rows.append(
            {
                "reference_mm": ref,
                "line_pt": nearest,
                "measured_mm": round(nearest * k, 1),
                "residual_mm": round(nearest * k - ref, 1),
                "used_for_fit": any(ref == v for v, _ in matched),
            }
        )
    return {"k_mm_per_pt": k, "matches": rows, "fit_count": len(matched)}


# 문 -----------------------------------------------------------------------------------


@dataclass
class DoorArc:
    hinge: tuple[float, float]
    jamb: tuple[float, float]  # 닫힌 위치(벽 방향) 호 끝
    tip: tuple[float, float]  # 열린 위치 호 끝
    radius_pt: float
    style: str
    path_index: int
    rule: str = ""


def _circle(p0, p1, p2):
    ax, ay = p0
    bx, by = p1
    cx, cy = p2
    d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by))
    if abs(d) < 1e-9:
        return None
    ux = ((ax * ax + ay * ay) * (by - cy) + (bx * bx + by * by) * (cy - ay) + (cx * cx + cy * cy) * (ay - by)) / d
    uy = ((ax * ax + ay * ay) * (cx - bx) + (bx * bx + by * by) * (ax - cx) + (cx * cx + cy * cy) * (bx - ax)) / d
    return (ux, uy), math.dist((ux, uy), p0)


def find_door_arcs(objs: list[PathObj], roles: Roles, k_m_per_pt: float, wall_lines) -> list[DoorArc]:
    """스타일과 상관없이 문 호(반지름 0.55–1.5m, 약 90°)를 찾고 경첩·문설주·열린 끝을 정합니다.

    문설주(닫힌 위치) 판정 순서
    1. 다른 문 호와 공유하는 호 끝: 양개문(두 경첩, 가운데서 만남)과 양방향문(한 경첩, 양쪽으로 그림)
    2. 문짝 선: 길이 ≈ 반지름인 직선이 경첩과 한 호 끝을 잇으면 그 끝이 열린 위치
    3. 경첩 근처 벽선 방향에 가까운 호 끝
    """
    from shapely.geometry import Point
    from shapely.strtree import STRtree

    lo, hi = (r / k_m_per_pt for r in DOOR_RADIUS_M)
    tol = 0.12 / k_m_per_pt
    stub = 0.15 / k_m_per_pt  # 호 끝에 덧붙은 짧은 직선(벽선까지 잇는 조각)
    raw_arcs = []
    for o in objs:
        if roles.of(o.style.key) in ("dim", "glyph", "wall"):
            continue
        for sub in o.subpaths:
            pieces = sub.pieces
            for i, piece in enumerate(pieces):
                if piece[0] != "C":
                    continue
                _, p0, c1, c2, p3 = piece
                fit = _circle(p0, _bezier(p0, c1, c2, p3, 0.5), p3)
                if fit is None:
                    continue
                centre, radius = fit
                if not lo <= radius <= hi:
                    continue
                a0 = math.atan2(p0[1] - centre[1], p0[0] - centre[0])
                a1 = math.atan2(p3[1] - centre[1], p3[0] - centre[0])
                sweep = abs(math.degrees((a1 - a0 + math.pi) % (2 * math.pi) - math.pi))
                if not DOOR_SWEEP_DEG[0] <= sweep <= DOOR_SWEEP_DEG[1]:
                    continue
                # 앞뒤로 붙은 짧은 직선을 따라가 실제 끝점을 씁니다.
                start, end = p0, p3
                # 한 조각만 따라갑니다(되돌아오는 조각까지 따라가면 끝점이 다시 어긋남).
                if i > 0 and pieces[i - 1][0] == "L" and seg_length(pieces[i - 1][1], pieces[i - 1][2]) < stub and pieces[i - 1][2] == start:
                    start = pieces[i - 1][1]
                if i + 1 < len(pieces) and pieces[i + 1][0] == "L" and seg_length(pieces[i + 1][1], pieces[i + 1][2]) < stub and pieces[i + 1][1] == end:
                    end = pieces[i + 1][2]
                raw_arcs.append((centre, radius, start, end, o))

    leaves = [
        seg
        for o in objs
        if roles.of(o.style.key) not in ("dim", "glyph")
        for seg in o.segments()
        if lo * 0.8 <= seg_length(*seg) <= hi * 1.2
    ]
    tree = STRtree(wall_lines)
    arcs: list[DoorArc] = []
    for index, (centre, radius, p0, p3, o) in enumerate(raw_arcs):
        ends = (p0, p3)
        # 1. 다른 호와 공유하는 끝
        shared = [
            e for e in ends for j, other in enumerate(raw_arcs) if j != index and min(math.dist(e, other[2]), math.dist(e, other[3])) < tol
        ]
        jamb = shared[0] if len(shared) == 1 else None
        rule = "shared" if jamb is not None else ""
        # 2. 문짝 선
        if jamb is None:
            rule = "leaf"
            for a, b in leaves:
                for hinge_end, far_end in ((a, b), (b, a)):
                    if math.dist(hinge_end, centre) < tol and abs(math.dist(far_end, centre) - radius) < tol * 2:
                        tip_end = min(ends, key=lambda e: math.dist(e, far_end))
                        if math.dist(tip_end, far_end) < tol * 2:
                            jamb = ends[1] if tip_end is ends[0] else ends[0]
                if jamb is not None:
                    break
        # 3. 벽 방향
        if jamb is None:
            rule = "wall_direction"
            near = [wall_lines[i] for i in tree.query(Point(centre).buffer(0.25 / k_m_per_pt))]
            if near:
                line = min(near, key=lambda g: g.distance(Point(centre)))
                (x0, y0), (x1, y1) = list(line.coords)[0], list(line.coords)[-1]
                wall_dir = (x1 - x0, y1 - y0)

                def along(p, wall_dir=wall_dir, centre=centre):
                    v = (p[0] - centre[0], p[1] - centre[1])
                    return abs(v[0] * wall_dir[0] + v[1] * wall_dir[1]) / (math.hypot(*v) * math.hypot(*wall_dir) or 1.0)

                jamb = p0 if along(p0) >= along(p3) else p3
            else:
                jamb = p0
        tip = p3 if jamb is p0 else p0
        arcs.append(DoorArc(centre, jamb, tip, radius, o.style.key, o.index, rule))
    return arcs


def _bezier(p0, c1, c2, p3, t):
    u = 1 - t
    return (
        u**3 * p0[0] + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t**3 * p3[0],
        u**3 * p0[1] + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t**3 * p3[1],
    )


@dataclass
class Door:
    """같은 개구부의 호를 묶은 것. a–b가 문턱선(문 기호가 그려진 벽면)."""

    a: tuple[float, float]
    b: tuple[float, float]
    arcs: list[DoorArc]
    swing_side: tuple[float, float]  # 문이 열리는 쪽(문턱선에서 열린 끝 방향 단위벡터)

    @property
    def width_pt(self) -> float:
        return math.dist(self.a, self.b)


def group_doors(arcs: list[DoorArc], tol_pt: float) -> list[Door]:
    """문턱선(경첩–문설주)이 한 직선 위에서 겹치거나 맞닿는 호를 한 문으로 묶습니다(양개문, 양방향문)."""
    groups: list[list[DoorArc]] = []
    for arc in arcs:
        placed = False
        for group in groups:
            ref = group[0]
            d = (ref.jamb[0] - ref.hinge[0], ref.jamb[1] - ref.hinge[1])
            n = math.hypot(*d) or 1.0
            u = (d[0] / n, d[1] / n)
            offset = lambda p, ref=ref, u=u: abs((p[0] - ref.hinge[0]) * u[1] - (p[1] - ref.hinge[1]) * u[0])  # noqa: E731
            t = lambda p, ref=ref, u=u: (p[0] - ref.hinge[0]) * u[0] + (p[1] - ref.hinge[1]) * u[1]  # noqa: E731
            lo = min(t(a.hinge) for a in group + [arc])
            span_ok = offset(arc.hinge) < tol_pt and offset(arc.jamb) < tol_pt
            ts = sorted([(min(t(a.hinge), t(a.jamb)), max(t(a.hinge), t(a.jamb))) for a in group])
            mine = (min(t(arc.hinge), t(arc.jamb)), max(t(arc.hinge), t(arc.jamb)))
            touches = any(mine[0] <= hi + tol_pt and lo2 <= mine[1] + tol_pt for lo2, hi in ts)
            if span_ok and touches and lo is not None:
                group.append(arc)
                placed = True
                break
        if not placed:
            groups.append([arc])
    doors = []
    for group in groups:
        ref = group[0]
        d = (ref.jamb[0] - ref.hinge[0], ref.jamb[1] - ref.hinge[1])
        n = math.hypot(*d) or 1.0
        u = (d[0] / n, d[1] / n)
        pts = [p for a in group for p in (a.hinge, a.jamb)]
        t = [(p[0] - ref.hinge[0]) * u[0] + (p[1] - ref.hinge[1]) * u[1] for p in pts]
        a = (ref.hinge[0] + u[0] * min(t), ref.hinge[1] + u[1] * min(t))
        b = (ref.hinge[0] + u[0] * max(t), ref.hinge[1] + u[1] * max(t))
        sx = sum(arc.tip[0] - arc.hinge[0] for arc in group)
        sy = sum(arc.tip[1] - arc.hinge[1] for arc in group)
        # 문턱선에 수직인 성분만
        nx, ny = -u[1], u[0]
        side = nx * sx + ny * sy
        doors.append(Door(a, b, group, (nx, ny) if side >= 0 else (-nx, -ny)))
    return doors


# 벽 덩어리와 실 --------------------------------------------------------------------------


def wall_geometry(objs: list[PathObj], roles: Roles, k_m_per_pt: float):
    """벽선(LineString 목록), 벽 망에 붙지 않은 벽 스타일 도형(가구 후보), 채움 벽·기둥 다각형."""
    from shapely.geometry import LineString, Polygon
    from shapely.ops import unary_union

    lines = [LineString(seg) for o in objs if o.style.key in roles.wall for seg in _all_segments(o)]
    solids_raw = [
        Polygon(sp.points()).buffer(0) for o in objs if o.style.key in roles.solid for sp in o.subpaths if len(sp.points()) >= 3
    ]
    solid = unary_union([p.buffer(0.05) for p in solids_raw if p.area > 0]).buffer(-0.05)
    solids = [p for p in getattr(solid, "geoms", [solid]) if p.area > 0]

    # 연결 판정은 벽 스타일 선끼리만, 거의 닿는 것만(0.6pt ≈ 2cm). 벽에 바짝 붙은 원형 테이블이나
    # 기둥 사이에 걸친 바도 벽 망과 따로 떨어집니다.
    blobs = unary_union([line.buffer(0.6) for line in lines])
    parts = list(getattr(blobs, "geoms", [blobs]))
    main = max(parts, key=lambda g: g.area)
    furniture, structural_lines = [], []
    limit = FURNITURE_MAX_M / k_m_per_pt
    for part in parts:
        x0, y0, x1, y1 = part.bounds
        if part is not main and max(x1 - x0, y1 - y0) < limit:
            furniture.append(part)
    furniture_union = unary_union(furniture) if furniture else None
    for line in lines:
        if furniture_union is None or not furniture_union.contains(line):
            structural_lines.append(line)
    return structural_lines, furniture, solids


def _all_segments(o: PathObj):
    for sub in o.subpaths:
        pts = sub.points()
        for a, b in zip(pts, pts[1:], strict=False):
            if a != b:
                yield (a, b)


def face_segments(lines, solids) -> list[tuple[tuple[float, float], tuple[float, float]]]:
    """벽면 선분: 벽선 + 채움 벽·기둥 외곽 변."""
    segs = [tuple(line.coords)[:2] for line in lines]
    for solid in solids:
        coords = list(solid.exterior.coords)
        segs += [(a, b) for a, b in zip(coords, coords[1:], strict=False) if a != b]
    return segs


@dataclass
class Cut:
    """벽 덩어리를 닫는 선. kind = door(문 기호) | doorless(벽선 틈) | open_side(벽 연장선이 기둥에 닿음)."""

    id: str
    kind: str
    a: tuple[float, float]
    b: tuple[float, float]
    door: Door | None = None
    note: str = ""


def doorless_gaps(segs, base, doors: list[Door], k: float) -> list[tuple[tuple[float, float], tuple[float, float]]]:
    """한 직선 위에 놓인 벽면 선분 사이의 틈(0.4–1.5m) 중 비어 있고 문 기호가 없는 곳."""
    from shapely.geometry import LineString

    groups: dict[tuple[int, int], list] = defaultdict(list)
    for a, b in segs:
        if seg_length(a, b) < 0.05 / k:
            continue
        angle = seg_angle(a, b)
        theta = math.radians(angle)
        u = (math.cos(theta), math.sin(theta))
        offset = -a[0] * u[1] + a[1] * u[0]
        groups[(round(angle) % 180, round(offset / 0.5))].append((a, b, u))
    door_zones = [LineString([d.a, d.b]).buffer(0.25 / k) for d in doors]
    gaps = []
    lo, hi = 0.4 / k, 1.5 / k
    proj = lambda p, u: p[0] * u[0] + p[1] * u[1]  # noqa: E731
    for items in groups.values():
        u = items[0][2]
        intervals = sorted((min(proj(a, u), proj(b, u)), max(proj(a, u), proj(b, u)), a, b) for a, b, _ in items)
        reach, last = intervals[0][1], intervals[0]
        for item in intervals[1:]:
            if lo <= item[0] - reach <= hi:
                a0, b0 = last[2], last[3]
                end_prev = a0 if proj(a0, u) >= proj(b0, u) else b0
                a1, b1 = item[2], item[3]
                start_next = a1 if proj(a1, u) <= proj(b1, u) else b1
                mid = LineString([end_prev, start_next]).interpolate(0.5, normalized=True)
                if not base.contains(mid) and not any(z.contains(mid) for z in door_zones):
                    gaps.append((end_prev, start_next))
            if item[1] > reach:
                reach, last = item[1], item
    return _dedupe(gaps, k)


def _dedupe(segments, k):
    """이중선 벽은 양쪽 면에서 같은 후보가 나옵니다. 평행·근접한 것은 하나만 남깁니다."""
    from shapely.geometry import LineString

    kept: list = []
    for g in sorted(segments, key=lambda g: -seg_length(*g)):
        line = LineString(g)
        if not any(line.distance(LineString(h)) < 0.6 / k and min(abs(seg_angle(*g) - seg_angle(*h)), 180 - abs(seg_angle(*g) - seg_angle(*h))) < 5 for h in kept):
            kept.append(g)
    return kept


def open_side_cuts(lines, solids, base, k: float, max_len_m: float = 6.5):
    """벽선 끝을 그 방향으로 연장했을 때 빈 공간만 지나 기둥에 닿으면 열린 경계 후보(벽 없이 트인 룸의 한 면).

    후보일 뿐이고, 실제로 쓸지는 select_open_sides가 '룸처럼 닫히는가'로 고릅니다.
    """
    from shapely.geometry import LineString, Point
    from shapely.strtree import STRtree

    tree = STRtree(lines)
    tol = 1.0
    cands = []
    for line in lines:
        coords = list(line.coords)
        if line.length < 2.0 / k:
            continue  # 짧은 벽 조각은 방향이 불안정
        for end, other in ((coords[0], coords[-1]), (coords[-1], coords[0])):
            d = math.dist(end, other)
            u = ((end[0] - other[0]) / d, (end[1] - other[1]) / d)
            ahead = Point(end[0] + u[0] * 2 * tol, end[1] + u[1] * 2 * tol)
            if any(lines[i] is not line and lines[i].distance(ahead) < tol for i in tree.query(ahead.buffer(tol))):
                continue  # 같은 방향으로 벽선이 이어짐 → 끝이 아님
            start = (end[0] + u[0] * 0.15 / k, end[1] + u[1] * 0.15 / k)
            ray = LineString([start, (end[0] + u[0] * max_len_m / k, end[1] + u[1] * max_len_m / k)])
            hits = [Point(end).distance(ray.intersection(sd.buffer(0.08 / k))) for sd in solids if ray.intersects(sd.buffer(0.08 / k))]
            if not hits:
                continue
            reach = min(hits)
            hit_point = (end[0] + u[0] * reach, end[1] + u[1] * reach)
            segment = LineString([start, hit_point])
            if segment.length > 0.5 / k and segment.intersection(base).length < 0.05 * segment.length:
                cands.append((end, hit_point))
    return _dedupe(cands, k)


def select_open_sides(lines, solids, cuts, candidates, k: float):
    """열린 경계 후보 중 '룸처럼 닫히는' 것만 고릅니다.

    후보를 더했을 때 실이 하나 늘고, 새로 떨어진 작은 쪽이 5–80㎡이며, 자른 선 길이가 그 실 둘레의 30% 이하일 때.
    (벽 세 면에 둘러싸이고 한 면만 트인 룸. 무대 앞처럼 얕게 들어간 곳은 둘레 비율이 커서 제외됩니다.)
    """
    from shapely.geometry import LineString

    chosen = []
    current = list(cuts)
    rooms_before, _, _ = room_regions(wall_mass(lines, solids, current, k), k)
    for index, (a, b) in enumerate(sorted(candidates, key=lambda c: seg_length(*c))):
        trial = current + [Cut(f"open_{index}", "open_side", a, b)]
        rooms_after, _, _ = room_regions(wall_mass(lines, solids, trial, k), k)
        if len(rooms_after) != len(rooms_before) + 1:
            continue
        cut_line = LineString([a, b]).buffer(0.3 / k)
        touching = sorted((r for r in rooms_after if r.intersects(cut_line)), key=lambda r: r.area)
        if len(touching) < 2:
            continue
        small = touching[0]
        area = small.area * k * k
        ratio = seg_length(a, b) / small.exterior.length
        if 5.0 <= area <= 80.0 and ratio <= 0.30:
            chosen.append(trial[-1])
            current = trial
            rooms_before = rooms_after
    return chosen


def base_mass(lines, solids, k_m_per_pt: float):
    from shapely.ops import unary_union

    ink = WALL_INK_M / k_m_per_pt
    return unary_union([line.buffer(ink) for line in lines] + [p.buffer(ink) for p in solids])


def wall_mass(lines, solids, cuts: list[Cut], k_m_per_pt: float):
    """벽 덩어리 = 벽선 버퍼 ∪ 채움 벽·기둥 ∪ 닫는 선(문턱·문 없는 틈·열린 경계), 작은 틈 메우기."""
    from shapely.geometry import LineString
    from shapely.ops import unary_union

    ink = WALL_INK_M / k_m_per_pt
    mass = unary_union([base_mass(lines, solids, k_m_per_pt)] + [LineString([c.a, c.b]).buffer(ink, cap_style="flat") for c in cuts])
    gap = GAP_CLOSE_M / k_m_per_pt
    return mass.buffer(gap, join_style="mitre").buffer(-gap, join_style="mitre")


def room_regions(mass, k_m_per_pt: float):
    """벽 덩어리의 구멍을 실 후보로 돌려줍니다. 버퍼만큼 넓혀 벽 안쪽 면에 맞춥니다."""
    from shapely.geometry import Polygon

    ink = WALL_INK_M / k_m_per_pt
    holes = []
    for part in getattr(mass, "geoms", [mass]):
        for ring in part.interiors:
            hole = Polygon(ring).buffer(ink, join_style="mitre", mitre_limit=3.0)
            holes.append(hole)
    rooms, counters, slivers = [], [], []
    for hole in holes:
        area_m2 = hole.area * k_m_per_pt**2
        if area_m2 < 0.02:
            continue
        if area_m2 >= MIN_ROOM_AREA_M2 and not hole.buffer(-ROOM_MIN_WIDTH_M / 2 / k_m_per_pt).is_empty:
            rooms.append(hole)
        elif not hole.buffer(-COUNTER_MIN_WIDTH_M / 2 / k_m_per_pt).is_empty:
            counters.append(hole)
        else:
            slivers.append(hole)
    return rooms, counters, slivers


# 글자 ----------------------------------------------------------------------------------


@dataclass
class Label:
    id: str
    text: str
    conf: float
    mode: str  # dim | label
    centre: tuple[float, float]
    angle: float
    footprint: object  # shapely Polygon(pt)
    style: str


GLYPH_GAP_PT = 1.3  # 글자 사이 간격 허용(반폭). 쉼표 앞뒤 숫자가 한 덩어리가 되도록


def glyph_clusters(objs: list[PathObj], roles: Roles):
    """글자 윤곽 채움 경로를 스타일별로 가까운 것끼리 묶습니다. (스타일, 경로 목록, 외곽 다각형)"""
    from shapely.geometry import box
    from shapely.ops import unary_union

    by_style: dict[str, list[PathObj]] = defaultdict(list)
    for o in objs:
        if o.style.key in roles.glyph:
            by_style[o.style.key].append(o)
    clusters = []
    for key, items in by_style.items():
        boxes = [box(*o.bbox()) for o in items]
        merged = unary_union([b.buffer(GLYPH_GAP_PT) for b in boxes])
        for blob in getattr(merged, "geoms", [merged]):
            members = [o for o, b in zip(items, boxes, strict=True) if blob.intersects(b)]
            footprint = unary_union([b for b in boxes if blob.intersects(b)])
            x0, y0, x1, y1 = footprint.bounds
            if len(members) < 2 and max(x1 - x0, y1 - y0) < 4.0:
                continue  # 치수 끝 표시 같은 작은 조각
            clusters.append((key, members, footprint))
    return clusters


def read_labels(objs: list[PathObj], roles: Roles, cache) -> list[Label]:
    """글자 덩어리를 OCR합니다. 평행한 치수선이 바로 옆에 있으면 숫자만 읽고, 신뢰도가 낮으면 글자로 다시 읽습니다.

    (치수 스타일 선으로 그린 라벨 상자 안의 'HALL 71PY' 같은 글자가 숫자로만 읽히지 않게)
    """
    import ocr
    from shapely.geometry import LineString

    dims = [LineString(seg) for seg in dim_segments(objs, roles, min_len_pt=5.0)]
    labels: list[Label] = []
    for index, (key, members, footprint) in enumerate(glyph_clusters(objs, roles)):
        rect = footprint.minimum_rotated_rectangle
        coords = list(rect.exterior.coords)
        e1 = (coords[1][0] - coords[0][0], coords[1][1] - coords[0][1])
        e2 = (coords[2][0] - coords[1][0], coords[2][1] - coords[1][1])
        long_edge = e1 if math.hypot(*e1) >= math.hypot(*e2) else e2
        angle = math.degrees(math.atan2(long_edge[1], long_edge[0]))

        def parallel(line, angle=angle):
            diff = abs(seg_angle(*line.coords[:2]) - angle % 180)
            return min(diff, 180 - diff) < 8

        near_dim = any(line.distance(footprint) < 3.0 and parallel(line) for line in dims)
        mode = "dim" if near_dim else "label"
        rings = [sub.points() for o in members for sub in o.subpaths]
        result = ocr.read_cluster(rings, angle, mode, cache)
        if mode == "dim" and result["conf"] < 60:
            retry = ocr.read_cluster(rings, angle, "label", cache)
            if retry["conf"] > result["conf"]:
                result, mode = retry, "label"
        centre = footprint.centroid
        labels.append(Label(f"tx_{index + 1}", result["text"], result["conf"], mode, (centre.x, centre.y), result["angle"], footprint, key))
    return labels
