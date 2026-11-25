"""Phase 2-2: 웹 산출물(output/web) 검증.

    uv run python spikes/indoor_lookdev/pipeline/p2_validate_glb.py

GLB는 표준 라이브러리로 직접 읽습니다(JSON 청크 + 접근자 min/max). 검사 항목
1. 베이크 대상 노드(manifest.meshes)의 모든 프리미티브에 TEXCOORD_1이 있는지, 정적 접두어 노드가 빠짐없이 매핑됐는지
2. *ceiling* 노드 존재, 이름 규칙(^(floor|wall|ceiling|col|fix|prop|lamp)_[a-z0-9_]+$), '.' 없음,
   Three.js PropertyBinding.sanitizeNodeName(공백→_, []./: 제거) 뒤 이름 충돌 없음
3. 라이트맵 아틀라스 A·B 사용률, 섬 사이 최소 간격(px), 텍셀(cm), 클리핑, lightMapIntensity
4. venue.json 대비 요소별 바운딩 박스 오차(목표 1mm). 바닥·기둥·BAR·카운터·무대는 venue.json에서 직접, 벽·천장·합친 묶음은
   room_parts.json(venue에서 만든 단면)에서 기대값을 계산합니다. glTF Y-up (x, y, z) → venue (x, -z, 높이 y)
5. 웹 전송 총 용량(목표 15MB 이하)
결과: output/web/validation.json, 실패 항목이 있으면 종료 코드 1
"""

from __future__ import annotations

import json
import math
import re
import struct
from pathlib import Path

import common

NAME_RE = re.compile(r"^(floor|wall|ceiling|col|fix|prop|lamp)_[a-z0-9_]+$")
STATIC_PREFIXES = ("floor", "wall", "ceiling", "col", "fix")
TOLERANCE_MM = 1.0
BUDGET_MB = 15.0


def read_glb(path: Path) -> dict:
    data = path.read_bytes()
    magic, _, _ = struct.unpack_from("<III", data, 0)
    if magic != 0x46546C67:
        raise ValueError(f"GLB가 아닙니다: {path}")
    length, kind = struct.unpack_from("<II", data, 12)
    if kind != 0x4E4F534A:
        raise ValueError("첫 청크가 JSON이 아닙니다")
    return json.loads(data[20 : 20 + length].decode("utf-8"))


def sanitize(name: str) -> str:
    """three.js PropertyBinding.sanitizeNodeName"""
    return re.sub(r"[\[\]\.:/]", "", re.sub(r"\s", "_", name))


def quat_rotate(q, v):
    x, y, z, w = q
    vx, vy, vz = v
    ix = w * vx + y * vz - z * vy
    iy = w * vy + z * vx - x * vz
    iz = w * vz + x * vy - y * vx
    iw = -x * vx - y * vy - z * vz
    return (ix * w + iw * -x + iy * -z - iz * -y, iy * w + iw * -y + iz * -x - ix * -z, iz * w + iw * -z + ix * -y - iy * -x)


def node_bounds(gltf: dict, node: dict):
    """메시 노드의 월드 경계(최상위 노드 기준, 노드 TRS 적용). 반환: venue 좌표 (minx, miny, minh, maxx, maxy, maxh)"""
    mins, maxs = [math.inf] * 3, [-math.inf] * 3
    for prim in gltf["meshes"][node["mesh"]]["primitives"]:
        acc = gltf["accessors"][prim["attributes"]["POSITION"]]
        for i in range(3):
            mins[i] = min(mins[i], acc["min"][i])
            maxs[i] = max(maxs[i], acc["max"][i])
    t = node.get("translation", [0, 0, 0])
    r = node.get("rotation", [0, 0, 0, 1])
    s = node.get("scale", [1, 1, 1])
    corners = [(x, y, z) for x in (mins[0], maxs[0]) for y in (mins[1], maxs[1]) for z in (mins[2], maxs[2])]
    world = []
    for c in corners:
        v = quat_rotate(r, (c[0] * s[0], c[1] * s[1], c[2] * s[2]))
        world.append((v[0] + t[0], v[1] + t[1], v[2] + t[2]))
    xs = [p[0] for p in world]
    hs = [p[1] for p in world]
    ys = [-p[2] for p in world]
    return (min(xs), min(ys), min(hs), max(xs), max(ys), max(hs))


def part_bounds(part: dict):
    """room_parts.json 부품 하나의 venue 좌표 경계."""
    xs, ys, zs = [], [], []
    for solid in part.get("solids", []):
        for x, y in solid["rings"][0]:
            xs.append(x)
            ys.append(y)
        zs += [solid["z0"], solid["z1"]]
    prim = part.get("primitive")
    if prim:
        if prim["type"] == "box":
            (cx, cy, cz), (sx, sy, sz) = prim["center"], prim["size"]
            xs += [cx - sx / 2, cx + sx / 2]
            ys += [cy - sy / 2, cy + sy / 2]
            zs += [cz - sz / 2, cz + sz / 2]
        else:
            a, b = prim["a"], prim["b"]
            half = prim.get("radius") or max(prim.get("width", 0), prim.get("height", 0)) / 2
            hw = prim.get("width", 2 * half) / 2
            hh = prim.get("height", 2 * half) / 2
            axis = [b[i] - a[i] for i in range(3)]
            along_x = abs(axis[0]) > abs(axis[1])
            for p in (a, b):
                xs += [p[0] - (0 if along_x else (half if "radius" in prim else hw)), p[0] + (0 if along_x else (half if "radius" in prim else hw))]
                ys += [p[1] - ((half if "radius" in prim else hw) if along_x else 0), p[1] + ((half if "radius" in prim else hw) if along_x else 0)]
                zs += [p[2] - (half if "radius" in prim else hh), p[2] + (half if "radius" in prim else hh)]
    prof = part.get("profile")
    if prof:
        (ox, oy), (ux, uy), (nx, ny) = prof["origin"], prof["u"], prof["n"]
        for t, z in prof["points"]:
            for d in (prof["d0"], prof["d1"]):
                xs.append(ox + ux * t + nx * d)
                ys.append(oy + uy * t + ny * d)
                zs.append(z)
    return (min(xs), min(ys), min(zs), max(xs), max(ys), max(zs))


def union(boxes):
    boxes = list(boxes)
    return tuple(min(b[i] for b in boxes) for i in range(3)) + tuple(max(b[i] for b in boxes) for i in range(3, 6))


def expected_bounds(venue: dict, parts: dict, manifest: dict) -> dict:
    """노드별 기대 경계와 출처."""
    from edt_domain.geometry import footprint_polygon
    from edt_domain.schema import VenueGeometry
    from shapely.geometry import Polygon

    v = VenueGeometry.model_validate(venue)
    floor = v.floors[0]
    by_name = {p["name"]: p for p in parts["parts"]}
    out = {}
    for space in floor.spaces:
        x0, y0, x1, y1 = Polygon(space.boundary).bounds
        out[f"floor_{space.id}"] = ((x0, y0, 0.0, x1, y1, 0.0), "venue.spaces")
    for column in floor.columns:
        x0, y0, x1, y1 = footprint_polygon(column.footprint).bounds
        part = by_name.get(column.id)
        top = part_bounds(part)[5] if part else 0.0
        out[column.id] = ((x0, y0, 0.0, x1, y1, top), "venue.columns(+room_parts 높이)")
    for item in floor.fixed_objects:
        poly = footprint_polygon(item.footprint)
        grow = 0.02 if item.kind == "bar" else 0.015
        x0, y0, x1, y1 = poly.buffer(grow, join_style="mitre").bounds
        out[f"fix_{item.id.removeprefix('fx_')}"] = ((x0, y0, 0.0, x1, y1, item.height_m), f"venue.fixed_objects(상판 +{grow * 1000:.0f}mm)")
    for zone in floor.floor_zones:
        x0, y0, x1, y1 = Polygon(zone.boundary).bounds
        out[f"floor_{zone.id}"] = ((x0, y0, 0.0, x1, y1, zone.level_m), "venue.floor_zones")
    groups = {
        "floor_thresholds": lambda n: n.startswith("floor_threshold_"),
        "ceiling_fixtures": lambda n: n.startswith(("ceiling_duct", "ceiling_rail", "ceiling_ac")),
        "fix_trim": lambda n: n.startswith(("fix_baseboard", "fix_doorframe", "fix_fz", "fix_counter_shelf", "fix_bar_footrail", "fix_screen")),
    }
    for name in manifest["meshes"]:
        if name in out:
            continue
        if name in groups:
            members = [p for n, p in by_name.items() if groups[name](n)]
            b = union(part_bounds(p) for p in members)
            if name == "floor_thresholds":
                b = (b[0], b[1], b[5], b[3], b[4], b[5])  # 문턱 바닥판도 윗면만 남김(build_room.cull_hidden)
            out[name] = (b, "room_parts(합친 묶음)")
        elif name in by_name:
            b = part_bounds(by_name[name])
            if name.startswith("ceiling_sp"):
                b = (b[0], b[1], b[2], b[3], b[4], b[2])  # 천장판은 아랫면만 남김
            out[name] = (b, "room_parts")
    return out


def main() -> int:
    common.utf8_console()
    web = common.OUTPUT / "web"
    manifest = common.read_json(web / "lightmap_manifest.json")
    static = read_glb(web / manifest["glb"]["static"])
    props = read_glb(web / manifest["glb"]["props"])
    venue = common.read_json(common.OUTPUT / "venue.json")
    parts = common.read_json(common.OUTPUT / "room_parts.json")
    failures: list[str] = []
    report: dict = {}

    # 1. TEXCOORD_1
    nodes = {n["name"]: n for n in static["nodes"] if "mesh" in n}
    missing_uv1, unmapped = [], []
    for name, node in nodes.items():
        prims = static["meshes"][node["mesh"]]["primitives"]
        has_uv1 = all("TEXCOORD_1" in p["attributes"] for p in prims)
        if name in manifest["meshes"] and not has_uv1:
            missing_uv1.append(name)
        if name.split("_")[0] in STATIC_PREFIXES and name not in manifest["meshes"] and name not in manifest["unbaked"]:
            unmapped.append(name)
    absent = [n for n in manifest["meshes"] if n not in nodes]
    report["texcoord1"] = {"baked_nodes": len(manifest["meshes"]), "missing": missing_uv1, "unmapped_static": unmapped, "absent_in_glb": absent}
    if missing_uv1 or unmapped or absent:
        failures.append("TEXCOORD_1/매핑")

    # 2. 이름
    all_names = [n["name"] for n in static["nodes"]] + [n["name"] for n in props["nodes"]]
    bad = [n for n in all_names if not NAME_RE.match(n)]
    dots = [n for n in all_names if "." in n]
    sanitized = [sanitize(n) for n in all_names]
    collisions = sorted({n for n in sanitized if sanitized.count(n) > 1})
    ceiling = sorted(n for n in nodes if "ceiling" in n.lower())
    report["names"] = {"nodes_static": len(static["nodes"]), "nodes_props": len(props["nodes"]), "ceiling_nodes": ceiling, "pattern_violations": bad, "with_dot": dots, "sanitize_collisions": collisions}
    if bad or dots or collisions or not ceiling:
        failures.append("이름 규칙/천장 노드")

    # 3. 아틀라스
    report["atlases"] = {}
    for atlas, row in manifest["lightmaps"].items():
        path = web / row["file"]
        report["atlases"][atlas] = {
            "size_px": row["size_px"],
            "uv_usage": row["uv_usage"],
            "min_island_gap_px": row["min_island_gap_px"],
            "texel_cm": row["texel_cm"],
            "clip_ratio_unscaled": row["clip_ratio_unscaled"],
            "scale": row["scale"],
            "clip_ratio_after_scale": row["clip_ratio_after_scale"],
            "three_lightMapIntensity": row["three"]["lightMapIntensity"],
            "file_mb": round(path.stat().st_size / 1e6, 3),
        }
        if row["min_island_gap_px"] is None or row["min_island_gap_px"] < 6:
            failures.append(f"아틀라스 {atlas} 섬 간격")

    # 4. 바운딩 박스
    expected = expected_bounds(venue, parts, manifest)
    rows = []
    for name, (exp, source) in sorted(expected.items()):
        node = nodes.get(name)
        if node is None:
            continue
        got = node_bounds(static, node)
        err = max(abs(a - b) for a, b in zip(got, exp, strict=True)) * 1000
        rows.append({"node": name, "max_error_mm": round(err, 3), "source": source})
    worst = max(rows, key=lambda r: r["max_error_mm"]) if rows else None
    over = [r for r in rows if r["max_error_mm"] > TOLERANCE_MM]
    report["bounds"] = {"checked": len(rows), "tolerance_mm": TOLERANCE_MM, "worst": worst, "over_tolerance": over, "rows": rows}
    if over:
        failures.append("바운딩 박스 1mm")

    # 5. 용량·드로우콜·텍스처 채널
    files = sorted(p for p in web.iterdir() if p.is_file() and p.name != "validation.json" and not p.name.startswith("preview_"))
    total = sum(p.stat().st_size for p in files)
    draw_static = sum(len(static["meshes"][n["mesh"]]["primitives"]) for n in static["nodes"] if "mesh" in n)
    draw_props = sum(len(props["meshes"][n["mesh"]]["primitives"]) for n in props["nodes"] if "mesh" in n)
    tex_coords = sorted({info.get("texCoord", 0) for m in static.get("materials", []) for info in _texture_infos(m)})
    report["size"] = {"files": {p.name: round(p.stat().st_size / 1e6, 3) for p in files}, "total_mb": round(total / 1e6, 3), "budget_mb": BUDGET_MB}
    report["draw_calls"] = {"static": draw_static, "props": draw_props}
    report["material_texcoords"] = tex_coords
    report["images"] = sorted({img.get("mimeType", "?") for img in static.get("images", []) + props.get("images", [])})
    report["extensions"] = sorted(set(static.get("extensionsUsed", []) + props.get("extensionsUsed", [])))
    if total / 1e6 > BUDGET_MB:
        failures.append("용량 15MB")

    report["failures"] = failures
    common.write_json(web / "validation.json", report)
    print(f"[p2_validate_glb] {'통과' if not failures else '실패: ' + ', '.join(failures)}")
    print(f"  1) TEXCOORD_1: 베이크 노드 {len(manifest['meshes'])}개 중 누락 {len(missing_uv1)}, 매핑 안 된 정적 노드 {len(unmapped)}, GLB에 없는 노드 {len(absent)}")
    print(f"  2) 천장 노드 {len(ceiling)}개 {ceiling[:4]}… · 이름 규칙 위반 {len(bad)} · '.' {len(dots)} · 정리 후 충돌 {len(collisions)}")
    for atlas, row in report["atlases"].items():
        print(f"  3) 아틀라스 {atlas}({row['size_px']}px): 사용률 {row['uv_usage']:.1%} · 섬 간격 최소 {row['min_island_gap_px']}px · 텍셀 {row['texel_cm']}cm · 1.0 초과 {row['clip_ratio_unscaled']:.2%} → 스케일 {row['scale']} 후 {row['clip_ratio_after_scale']:.2%} · lightMapIntensity {row['three_lightMapIntensity']}")
    if worst:
        print(f"  4) 바운딩 박스 {len(rows)}개 노드: 최대 오차 {worst['max_error_mm']} mm ({worst['node']}), 1mm 초과 {len(over)}")
        top = sorted(rows, key=lambda r: -r["max_error_mm"])[:5]
        print("     상위: " + ", ".join(f"{r['node']} {r['max_error_mm']}mm" for r in top))
        venue_rows = [r for r in rows if r["source"].startswith("venue")]
        print(f"     venue.json 직접 비교 {len(venue_rows)}개(바닥·기둥·BAR·카운터·무대) 최대 {max(r['max_error_mm'] for r in venue_rows) if venue_rows else '-'} mm")
    print(f"  5) 웹 총 용량 {report['size']['total_mb']} MB / {BUDGET_MB} MB · 드로우콜(프리미티브) 정적 {draw_static}, 가구 {draw_props} · 텍스처 UV {tex_coords} · 이미지 {report['images']}")
    return 1 if failures else 0


def _texture_infos(material: dict):
    pbr = material.get("pbrMetallicRoughness", {})
    for key in ("baseColorTexture", "metallicRoughnessTexture"):
        if key in pbr:
            yield pbr[key]
    for key in ("normalTexture", "occlusionTexture", "emissiveTexture"):
        if key in material:
            yield material[key]


if __name__ == "__main__":
    raise SystemExit(main())
