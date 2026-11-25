"""Phase 1: 도면 → venue.json(v1.0) + 검수 보고서.

    uv run python spikes/indoor_lookdev/pipeline/p1_venue.py [--source 파일] [--overrides 파일] [--out 폴더]

DXF는 apps/api의 parse_dxf·extract를 그대로 불러 씁니다(파일은 고치지 않음). 도면에 없는 값(천장고,
문 높이 등)은 추측해 고정하지 않습니다. 스키마가 숫자를 요구하는 자리에는 자리표시 값을 두고,
venue_report.json의 field_sources와 findings에 '미확인'으로 남깁니다. blocking이 남아 있으면
Phase 2(3D 생성)로 넘어가지 않습니다.

출력(--out, 기본 output/):
- venue.json                  VenueGeometry v1.0 (fixtures/venues/sample_hall/venue.json과 같은 구조)
- venue_report.json           원본, 단위, 레이어 분류, 추출 요약, 실측 대조, 필드별 출처, 미확인·경고
- manual_overrides.todo.json  이 도면 기준으로 채울 항목. config/manual_overrides.json으로 복사해 채웁니다
"""

from __future__ import annotations

import argparse
import contextlib
import math
from collections import Counter
from datetime import datetime
from pathlib import Path

import common
from common import Findings

PLACEHOLDER_DOOR_HEIGHT_M = 2.1  # dxf_draft.extract가 넣는 값
MEASURE_METHODS = ("tape", "laser", "lidar", "drawing")
ADD_KEYS = ("columns", "fixed_objects", "floor_zones", "no_go_zones", "safety_assets")
OPENING_KEYS = ("height_m", "roles", "passable")
MAX_PLAUSIBLE_EXTENT_M = 500.0
MIN_PLAUSIBLE_EXTENT_M = 1.5


# DXF ---------------------------------------------------------------------------


@contextlib.contextmanager
def layer_rules(layer_map: dict | None):
    """dxf_draft.LAYER_RULES 앞에 사용자 레이어 이름을 더합니다. 실행 중에만 바꾸고 파일은 그대로 둡니다."""
    from edt_api import dxf_draft

    original = dxf_draft.LAYER_RULES
    extra = {kind: tuple(names or ()) for kind, names in (layer_map or {}).items()}
    unknown = set(extra) - {kind for kind, _ in original}
    if unknown:
        raise ValueError(f"layer_map에 알 수 없는 종류가 있습니다: {sorted(unknown)}")
    dxf_draft.LAYER_RULES = [(kind, extra.get(kind, ()) + keys) for kind, keys in original]
    try:
        yield
    finally:
        dxf_draft.LAYER_RULES = original


def classify_layers(source: Path) -> dict[str, dict]:
    """레이어별 객체 수와 dxf_draft 규칙상 분류(현재 layer_map 반영)."""
    import ezdxf
    from edt_api import dxf_draft

    doc = ezdxf.readfile(str(source))
    counts = Counter(entity.dxf.layer for entity in doc.modelspace())
    result = {}
    for name, count in counts.most_common():
        kind = next((k for k, keys in dxf_draft.LAYER_RULES if any(key.upper() in name.upper() for key in keys)), "other")
        result[name] = {"entities": count, "kind": kind}
    return result


def from_dxf(source: Path, overrides: dict, findings: Findings) -> dict:
    from edt_api import dxf_draft, floorplan

    parsed = floorplan.parse_dxf(str(source))
    config = overrides.get("dxf", {})
    unit = config.get("unit_to_m")
    if unit is not None:
        unit_source = "override"
    elif parsed["unit_assumed"]:
        unit, unit_source = parsed["unit_to_m"], "assumed"
        findings.add(
            "blocking",
            "UNIT_ASSUMED",
            f"DXF에 단위($INSUNITS)가 없어 1단위 = {unit} m로 추정했습니다. dxf.unit_to_m에 확정 값을 넣거나 기준 길이 실측으로 확인하세요",
            "dxf.unit_to_m",
        )
    else:
        unit, unit_source = parsed["unit_to_m"], "insunits"

    with layer_rules(config.get("layer_map")):
        layers = classify_layers(source)
        try:
            draft = dxf_draft.extract(str(source), unit, tuple(parsed["origin"]))
        except ValueError as error:
            findings.add(
                "blocking",
                "DXF_EXTRACT_FAILED",
                f"{error}. venue_report.json의 dxf.layers에서 레이어 분류를 보고 dxf.layer_map을 채우세요",
                "dxf.layer_map",
            )
            draft = None
    return {
        "unit_to_m": unit,
        "unit_source": unit_source,
        "parsed_unit_to_m": parsed["unit_to_m"],
        "origin_raw": parsed["origin"],
        "lines_truncated": parsed["truncated"],
        "layers": layers,
        "draft": draft,
    }


# overrides -----------------------------------------------------------------------


def initial_sources(geometry: dict, summary: dict) -> dict[str, str]:
    """필드별 출처. placeholder = 도면에 없어 자리표시 값을 둔 것(미확인)."""
    floor = geometry["floors"][0]
    sources: dict[str, str] = {}
    for space in floor["spaces"]:
        sources[f"spaces.{space['id']}.boundary"] = "drawing"
        sources[f"spaces.{space['id']}.name"] = "drawing" if not space["name"].startswith("실 ") else "placeholder"
        sources[f"spaces.{space['id']}.ceiling_m"] = "placeholder"
        sources[f"spaces.{space['id']}.clear_height_m"] = "placeholder"
    for opening in floor["openings"]:
        sources[f"openings.{opening['id']}.width_m"] = "drawing"
        sources[f"openings.{opening['id']}.height_m"] = "placeholder"
        guessed = opening["id"] == summary.get("main_entrance_guessed")
        sources[f"openings.{opening['id']}.roles"] = "guessed" if guessed else ("drawing_text" if opening["roles"] else "none")
    return sources


def apply_overrides(geometry: dict, measurements: list[dict], overrides: dict, sources: dict, findings: Findings) -> list[dict]:
    """overrides를 반영합니다. 현장 실측으로 대체된 도면 치수 목록을 돌려줍니다."""
    floor = geometry["floors"][0]
    replaced: list[dict] = []
    spaces = {s["id"]: s for s in floor["spaces"]}
    openings = {o["id"]: o for o in floor["openings"]}

    for space_id, patch in (overrides.get("spaces") or {}).items():
        space = spaces.get(space_id)
        if space is None:
            findings.add("warning", "OVERRIDE_UNKNOWN_ID", "도면에서 추출한 공간에 없는 ID입니다. 무시했습니다", f"spaces.{space_id}")
            continue
        for key in ("name", "kind"):
            if patch.get(key) is not None:
                space[key] = patch[key]
                sources[f"spaces.{space_id}.{key}"] = "override"
        if patch.get("ceiling_m") is not None:
            space["ceiling_m"] = float(patch["ceiling_m"])
            method = patch.get("measured_by") or "tape"
            if method == "estimated":
                # 추정값은 실측 대조(measurements)에 넣지 않고 출처만 남깁니다.
                sources[f"spaces.{space_id}.ceiling_m"] = "estimated"
                findings.add("info", "CEILING_ESTIMATED", f"{space['name']}({space_id}) 천장고 {space['ceiling_m']} m는 추정값입니다(실측 전)", f"spaces.{space_id}.ceiling_m")
            else:
                sources[f"spaces.{space_id}.ceiling_m"] = "override"
                if method not in MEASURE_METHODS:
                    findings.add("warning", "OVERRIDE_BAD_METHOD", f"measured_by는 {MEASURE_METHODS} 또는 estimated여야 합니다. tape로 둡니다", f"spaces.{space_id}")
                    method = "tape"
                measurements.append({"target_ref": f"space/{space_id}/ceiling", "measured_m": space["ceiling_m"], "method": method})
            if patch.get("clear_height_m") is None:
                space["clear_height_m"] = space["ceiling_m"]
                sources[f"spaces.{space_id}.clear_height_m"] = "assumed_equal_ceiling"
        if patch.get("clear_height_m") is not None:
            space["clear_height_m"] = float(patch["clear_height_m"])
            sources[f"spaces.{space_id}.clear_height_m"] = "override"

    for opening_id, patch in (overrides.get("openings") or {}).items():
        opening = openings.get(opening_id)
        if opening is None:
            findings.add("warning", "OVERRIDE_UNKNOWN_ID", "도면에서 추출한 문에 없는 ID입니다. 무시했습니다", f"openings.{opening_id}")
            continue
        for key in OPENING_KEYS:
            if patch.get(key) is not None:
                opening[key] = patch[key]
                sources[f"openings.{opening_id}.{key}"] = "override"

    for item in overrides.get("measurements") or []:
        if item.get("measured_m") is None:
            continue
        method = item.get("method") or "tape"
        if method not in MEASURE_METHODS:
            findings.add("warning", "OVERRIDE_BAD_METHOD", f"method는 {MEASURE_METHODS} 중 하나여야 합니다", item.get("target_ref"))
            continue
        # 같은 대상의 도면 치수보다 현장 실측을 우선합니다.
        replaced += [m for m in measurements if m["target_ref"] == item["target_ref"] and m["method"] == "drawing"]
        measurements[:] = [m for m in measurements if m["target_ref"] != item["target_ref"]]
        measurements.append({"target_ref": item["target_ref"], "measured_m": float(item["measured_m"]), "method": method})

    for key in ADD_KEYS:
        for item in (overrides.get("add") or {}).get(key) or []:
            floor.setdefault(key, []).append(item)
            sources[f"{key}.{item.get('id', '?')}"] = "override"
    return replaced


# 검사 ---------------------------------------------------------------------------


def check(
    geometry: dict,
    measurements: list[dict],
    replaced: list[dict],
    sources: dict,
    summary: dict,
    dxf: dict,
    overrides: dict,
    findings: Findings,
    report: dict,
    dxf_source: bool,
) -> dict:
    from edt_domain.quality import MeasurementInput, assess
    from edt_domain.schema import VenueGeometry
    from shapely.geometry import Polygon

    floor = geometry["floors"][0]
    for space in floor["spaces"]:
        space_id, label = space["id"], f"{space['name']}({space['id']})"
        if sources[f"spaces.{space_id}.ceiling_m"] == "placeholder":
            findings.add(
                "blocking",
                "CEILING_UNKNOWN",
                f"{label} 천장고가 도면에 없습니다. 자리표시 {space['ceiling_m']} m로 두었습니다. spaces.{space_id}.ceiling_m을 채우세요",
                f"spaces.{space_id}.ceiling_m",
            )
        elif sources[f"spaces.{space_id}.clear_height_m"] == "assumed_equal_ceiling":
            findings.add("warning", "CLEAR_HEIGHT_ASSUMED", f"{label} 사용 가능 높이를 천장고와 같다고 두었습니다", f"spaces.{space_id}.clear_height_m")
        if sources[f"spaces.{space_id}.name"] == "placeholder":
            findings.add("info", "SPACE_NAME_DEFAULT", f"{label} 실 이름 문자를 찾지 못했습니다", f"spaces.{space_id}.name")

    default_height = [o["id"] for o in floor["openings"] if o["kind"] == "door" and sources.get(f"openings.{o['id']}.height_m") == "placeholder"]
    if default_height:
        findings.add(
            "warning",
            "DOOR_HEIGHT_DEFAULT",
            f"문 {len(default_height)}개의 높이가 도면에 없어 {PLACEHOLDER_DOOR_HEIGHT_M} m로 두었습니다: {', '.join(default_height)}",
            "openings.*.height_m",
        )
    guessed = summary.get("main_entrance_guessed")
    if guessed and sources.get(f"openings.{guessed}.roles") == "guessed":
        findings.add("warning", "MAIN_ENTRANCE_GUESSED", f"주출입구 표기가 없어 가장 넓은 외부 문 {guessed}를 주출입구로 정했습니다", f"openings.{guessed}.roles")
    if summary.get("doors_unmatched"):
        findings.add("warning", "DOORS_UNMATCHED", f"실 경계에 놓이지 않은 문 블록 {summary['doors_unmatched']}개를 버렸습니다", "openings")
    for item in summary.get("overridden_dimensions", []):
        confirmed = next((m for m in replaced if abs(m["measured_m"] - item["shown_m"]) < 1e-6), None)
        if confirmed:
            field = next(m for m in measurements if m["target_ref"] == confirmed["target_ref"])
            findings.add(
                "info",
                "DIM_TEXT_OVERRIDDEN",
                f"글자를 덮어쓴 도면 치수({item['shown_m']} m, 선 {item['actual_m']} m)를 현장 실측 {field['measured_m']} m로 대체했습니다",
                confirmed["target_ref"],
            )
            continue
        findings.add(
            "warning",
            "DIM_TEXT_OVERRIDDEN",
            f"도면 치수 글자 {item['shown_m']} m가 실제 선 길이 {item['actual_m']} m와 다릅니다(글자를 덮어쓴 치수). 현장 실측으로 어느 쪽이 맞는지 확인하세요",
            "measurements",
        )
    # PDF 경로에서 생긴 자리표시 값(무대 높이, 고정 시설 높이), 열린 경계 종류, 접근 제한
    for key, value in sources.items():
        if key.startswith("floor_zones.") and key.endswith(".level_m") and value == "placeholder":
            zone_id = key.split(".")[1]
            findings.add("blocking", "STAGE_LEVEL_UNKNOWN", f"{zone_id} 단차 높이가 도면에 없습니다. 자리표시 값으로 두었습니다. floor_zones.{zone_id}.level_m을 채우세요", key)
        if key.startswith("fixed_objects.") and key.endswith(".height_m") and value == "placeholder":
            fixed_id = key.split(".")[1]
            findings.add("warning", "FIXED_HEIGHT_DEFAULT", f"{fixed_id} 높이가 도면에 없어 자리표시 값으로 두었습니다. fixed_objects.{fixed_id}.height_m", key)
        if key.endswith(".access") and value == "default_closed":
            space_id = key.split(".")[1]
            findings.add("info", "ACCESS_CLOSED_DEFAULT", f"{space_id}는 사무실이라 기본으로 접근 제한(no_go_zone)입니다. spaces.{space_id}.access = \"open\"으로 풀 수 있습니다", key)
    for partition in (report.get("pdf") or {}).get("partitions", []):
        if not partition["resolved"]:
            findings.add(
                "warning",
                "PARTITION_TYPE_UNKNOWN",
                f"{partition['id']}(길이 {partition['length_m']} m)는 도면에 벽이 없는 경계입니다. 유리 파티션인지 확인이 필요합니다. 지금은 열린 경계(open)로 둡니다. partitions.{partition['id']}.type = open | glass | wall",
                f"partitions.{partition['id']}.type",
            )
    added = overrides.get("add") or {}
    if dxf_source and not any(added.get(key) for key in ADD_KEYS):
        findings.add(
            "info",
            "NOT_EXTRACTED",
            "DXF 추출은 실·문·기둥·치수만 읽습니다. 창, 고정 시설물, 통행 금지 구역, 단차 구역이 있으면 add에 넣으세요",
            "add",
        )

    try:
        venue = VenueGeometry.model_validate(geometry)
    except ValueError as error:
        findings.add("blocking", "SCHEMA_INVALID", f"venue.json v1.0 검증 실패: {error}")
        return {"venue": None}

    largest = max(floor["spaces"], key=lambda s: Polygon(s["boundary"]).area)
    minx, miny, maxx, maxy = Polygon(largest["boundary"]).bounds
    extent = max(maxx - minx, maxy - miny)
    if not MIN_PLAUSIBLE_EXTENT_M <= extent <= MAX_PLAUSIBLE_EXTENT_M:
        findings.add("blocking", "UNIT_SUSPICIOUS", f"가장 큰 공간의 긴 변이 {extent:.2f} m입니다. 단위(dxf.unit_to_m)를 확인하세요", "dxf.unit_to_m")

    region, compiled = common.walkthrough_region(venue)
    for issue in compiled.issues:
        findings.add("blocking" if issue.severity == "error" else "warning", issue.code, issue.message, issue.ref)

    quality, quality_issues = assess(venue, [MeasurementInput(**m) for m in measurements])
    for issue in quality_issues:
        findings.add("warning", issue.code, issue.message, issue.ref)
    if not next(c.ok for c in quality.checks if c.id == "dims"):
        findings.add(
            "blocking" if dxf["unit_source"] == "assumed" else "warning",
            "NO_REFERENCE_LENGTH",
            "가장 큰 공간의 가로·세로 기준 길이(도면 치수 또는 현장 실측)가 없습니다. measurements에 한 변씩 넣어 주세요",
            "measurements",
        )

    return {
        "venue": venue,
        "quality": quality.model_dump(mode="json"),
        "compile": {
            "ok": compiled.ok,
            "issues": [{"code": i.code, "severity": i.severity, "message": i.message, "ref": i.ref} for i in compiled.issues],
            "walkable_area_m2": round(compiled.walkable.area, 2) if compiled.walkable is not None else None,
            "walkthrough_area_m2": round(region.area, 2) if region is not None else None,
            "walkthrough_parts": len(getattr(region, "geoms", [region])) if region is not None else 0,
        },
    }


# todo 템플릿 --------------------------------------------------------------------------


def todo_template(geometry: dict, overrides: dict, report: dict) -> dict:
    """지금 도면의 ID로 채울 항목을 만듭니다. 이미 채운 값은 유지합니다."""
    from shapely.geometry import Polygon

    floor = geometry["floors"][0]
    given_spaces = overrides.get("spaces") or {}
    given_openings = overrides.get("openings") or {}
    spaces = {}
    for space in floor["spaces"]:
        given = given_spaces.get(space["id"], {})
        spaces[space["id"]] = {
            "_도면": f"{space['name']}, {Polygon(space['boundary']).area:.1f}㎡",
            "name": given.get("name"),
            "kind": given.get("kind"),
            "ceiling_m": given.get("ceiling_m"),
            "clear_height_m": given.get("clear_height_m"),
            "measured_by": given.get("measured_by", "laser"),
        }
    openings = {}
    for opening in floor["openings"]:
        given = given_openings.get(opening["id"], {})
        openings[opening["id"]] = {
            "_도면": f"{opening['kind']} 폭 {opening['width_m']} m, {opening['space_id']} → {opening.get('connects_to')}, 현재 용도 {opening['roles']}",
            **{key: given.get(key) for key in OPENING_KEYS},
        }

    measurements = [m for m in overrides.get("measurements") or [] if m.get("measured_m") is not None]
    have = {m["target_ref"] for m in measurements}
    largest = max(floor["spaces"], key=lambda s: Polygon(s["boundary"]).area)
    ring = largest["boundary"]
    edges = sorted(range(len(ring)), key=lambda i: -math.dist(ring[i], ring[(i + 1) % len(ring)]))
    picked: list[int] = []
    for i in edges:  # 서로 수직에 가까운 긴 변 두 개(가로·세로 기준 길이)
        a, b = ring[i], ring[(i + 1) % len(ring)]
        u = ((b[0] - a[0]), (b[1] - a[1]))
        if not picked or all(abs(u[0] * v[1] - u[1] * v[0]) / (math.hypot(*u) * math.hypot(*v)) > 0.7 for v in (_edge_vector(ring, j) for j in picked)):
            picked.append(i)
        if len(picked) == 2:
            break
    suggestions = [f"space/{largest['id']}/edge/{i}" for i in picked]
    suggestions += [f"opening/{o['id']}/width" for o in floor["openings"] if "main_entrance" in o["roles"]]
    for ref in suggestions:
        if ref not in have:
            measurements.append({"target_ref": ref, "measured_m": None, "method": "tape"})

    todo = {
        "_readme": [
            "p1_venue.py가 지금 도면 기준으로 만든 채울 항목입니다. config/manual_overrides.json으로 복사해 null을 채우세요.",
            "'_'로 시작하는 키는 설명이라 무시됩니다. 형식은 config/manual_overrides.example.json을 따릅니다.",
        ],
    }
    pdf = report.get("pdf")
    if pdf is None:
        dxf = report.get("dxf") or {}
        todo["dxf"] = {
            "unit_to_m": (overrides.get("dxf") or {}).get("unit_to_m") if dxf.get("unit_source") != "assumed" else None,
            "layer_map": (overrides.get("dxf") or {}).get("layer_map") or {k: [] for k in ("wall", "door", "column", "dim", "text", "ignore")},
        }
    else:
        given = overrides.get("pdf") or {}
        todo["pdf"] = {
            "_scale": f"1 pt = {pdf['k_mm_per_pt']:.3f} mm ({pdf['scale']['reference_source']} 기준 {pdf['scale']['fit_count']}개로 잠금)",
            "reference_dims_mm": given.get("reference_dims_mm") or [row["reference_mm"] for row in pdf["scale"]["matches"]],
            "disable_cuts": given.get("disable_cuts") or [],
            "_cuts": [f"{c['id']} {c['kind']} {c['a']}→{c['b']}" for c in pdf["cuts"] if c["kind"] != "door"],
        }
        given_parts = overrides.get("partitions") or {}
        todo["partitions"] = {
            p["id"]: {"_도면": f"벽 없는 경계 {p['length_m']} m {p['a']}→{p['b']}", "type": (given_parts.get(p["id"]) or {}).get("type")} for p in pdf["partitions"]
        }
        for space in floor["spaces"]:
            access = (given_spaces.get(space["id"]) or {}).get("access")
            spaces[space["id"]]["access"] = access
            if space["kind"] == "office" and access is None:
                spaces[space["id"]]["_access"] = "비우면 사무실 기본값 closed(접근 제한)"
        given_zones = overrides.get("floor_zones") or {}
        todo["floor_zones"] = {
            z["id"]: {"_도면": f"{z['kind']}, {Polygon(z['boundary']).area:.1f}㎡", "level_m": (given_zones.get(z["id"]) or {}).get("level_m"), "walkable": (given_zones.get(z["id"]) or {}).get("walkable")}
            for z in floor.get("floor_zones", [])
        }
        given_fixed = overrides.get("fixed_objects") or {}
        todo["fixed_objects"] = {
            f["id"]: {"_도면": f"{f['kind']}, {Polygon(f['footprint']['points']).area:.2f}㎡" if f["footprint"]["shape"] == "polygon" else f["kind"], "height_m": (given_fixed.get(f["id"]) or {}).get("height_m")}
            for f in floor.get("fixed_objects", [])
        }
        todo["columns_exclude"] = overrides.get("columns_exclude") or []
    todo.update(
        {
            "spaces": spaces,
            "openings": openings,
            "measurements": measurements,
            "add": {key: (overrides.get("add") or {}).get(key) or [] for key in ADD_KEYS},
        }
    )
    return todo


def _edge_vector(ring: list, i: int) -> tuple[float, float]:
    a, b = ring[i], ring[(i + 1) % len(ring)]
    return (b[0] - a[0], b[1] - a[1])


# 실행 --------------------------------------------------------------------------------


def main() -> int:
    common.utf8_console()
    parser = argparse.ArgumentParser(description="도면 → venue.json v1.0 + 검수 보고서")
    parser.add_argument("--source", type=Path, help="도면 파일 (기본: input/plan.dxf 등)")
    parser.add_argument("--overrides", type=Path, help="manual_overrides.json (기본: config/manual_overrides.json)")
    parser.add_argument("--out", type=Path, default=common.OUTPUT, help="출력 폴더 (기본: output/)")
    parser.add_argument("--strict", action="store_true", help="미확인·차단 항목이 있으면 종료 코드 1")
    args = parser.parse_args()

    source = args.source or common.find_input("plan", common.PLAN_SUFFIXES)
    if source is None or not source.exists():
        print(f"도면을 찾지 못했습니다. {common.rel(common.INPUT)}/plan.dxf 에 넣거나 --source로 지정하세요")
        return 2
    overrides, overrides_path = common.load_config("manual_overrides.json", args.overrides)
    findings = Findings()
    if overrides_path is None:
        findings.add("info", "NO_OVERRIDES", "config/manual_overrides.json이 없어 도면 추출값만 썼습니다")

    report: dict = {
        "generated_at": datetime.now().astimezone().isoformat(timespec="seconds"),
        "outputs": [],
        "source": {"path": common.rel(source), "kind": source.suffix.lower().lstrip("."), "sha256": common.sha256(source)},
        "overrides": common.rel(overrides_path) if overrides_path else None,
    }
    out: Path = args.out

    kind = source.suffix.lower()
    extra_sources: dict[str, str] = {}
    if kind == ".pdf":
        from edt_api import floorplan

        import pdf_venue

        meta = floorplan.inspect_pdf(str(source), str(out / "_pdf_render.png"))["meta"]
        (out / "_pdf_render.png").unlink(missing_ok=True)
        report["pdf_kind"] = meta["pdf_kind"]
        if meta["pdf_kind"] != "vector":
            findings.add(
                "blocking",
                "PDF_RASTER_PENDING",
                "스캔본(이미지) PDF입니다. 래스터 경로(기준 치수로 축척 잠금 + OpenCV)는 아직 없습니다. CAD에서 내보낸 벡터 PDF나 DXF를 넣어 주세요",
            )
            return finish(report, findings, out, args.strict)
        built = pdf_venue.build(source, overrides, findings, out)
        report["pdf"] = built["pdf"]
        draft = built["draft"]
        if draft is None:
            return finish(report, findings, out, args.strict)
        common.write_json(out / "props_reference.json", {"_readme": "도면에 그려진 가구·소품. venue.json에는 넣지 않고 prop_* 배치 참고용으로만 씁니다", "props": built["props"]})
        report["outputs"].append("props_reference.json")
        extra_sources = built["sources"]
        geometry, measurements, summary = draft["geometry"], draft["measurements"], draft["summary"]
    elif kind == ".dxf":
        dxf = from_dxf(source, overrides, findings)
        draft = dxf.pop("draft")
        report["dxf"] = dxf
        if draft is None:
            return finish(report, findings, out, args.strict)
        geometry, measurements, summary = draft["geometry"], draft["measurements"], draft["summary"]
        geometry["origin_note"] = f"DXF 자동 추출. 원점 = 도면 선 전체의 왼쪽 아래 (원본 좌표 {dxf['origin_raw']}, 1단위 = {dxf['unit_to_m']} m)"
    else:
        findings.add(
            "blocking",
            "PLAN_FORMAT_PENDING",
            "이미지 도면 경로는 아직 없습니다(기준선 배율 + OpenCV·Tesseract로 구현 예정). DXF나 벡터 PDF가 있으면 그 파일을 넣어 주세요",
        )
        return finish(report, findings, out, args.strict)

    sources = initial_sources(geometry, summary)
    sources.update(extra_sources)
    replaced = apply_overrides(geometry, measurements, overrides, sources, findings)
    unit_source = report.get("dxf", {}).get("unit_source", "pdf_scale")
    checked = check(geometry, measurements, replaced, sources, summary, {"unit_source": unit_source}, overrides, findings, report, kind == ".dxf")

    report.update({"summary": summary, "measurements": measurements, "field_sources": sources})
    if checked["venue"] is not None:
        venue_doc = checked["venue"].model_dump(mode="json", exclude_none=True)
        common.write_json(out / "venue.json", venue_doc)
        report["outputs"].append("venue.json")
        report.update({"quality": checked["quality"], "compile": checked["compile"]})
    common.write_json(out / "manual_overrides.todo.json", todo_template(geometry, overrides, report))
    report["outputs"].append("manual_overrides.todo.json")
    return finish(report, findings, out, args.strict)


def finish(report: dict, findings: Findings, out: Path, strict: bool) -> int:
    report["findings"] = findings.as_list()
    report["ready_for_phase2"] = not findings.blocking
    report["outputs"].append("venue_report.json")
    common.write_json(out / "venue_report.json", report)

    print(f"[p1_venue] 원본: {report['source']['path']}")
    if "dxf" in report:
        d = report["dxf"]
        print(f"  단위: 1단위 = {d['unit_to_m']} m ({d['unit_source']}), 레이어 {len(d['layers'])}개")
    if "pdf" in report:
        p = report["pdf"]
        scale = p.get("scale", {})
        if p.get("k_mm_per_pt"):
            residuals = ", ".join(f"{r['reference_mm']:,}→{r['residual_mm']:+.0f}mm" for r in scale.get("matches", []))
            print(f"  PDF 벡터: 1 pt = {p['k_mm_per_pt']:.3f} mm, 치수선 오프셋 {scale.get('offset_mm', 0):+.0f} mm ({scale.get('model')}, 점 {scale.get('pairs')}개, RMS {scale.get('rms_mm')} mm) / 기준 치수 잔차: {residuals}")
            s = report.get('summary', {})
            print(f"  고정 시설 {s.get('fixed_objects')} · 단차 구역 {s.get('floor_zones')} · 문 없는 개구부 {s.get('doorless_openings')} · 열린 경계 {s.get('open_sides')} · 소품 참고 {s.get('props')}")
            print(f"  글자(OCR) {len(p.get('labels', []))}개, 도면 치수 대조 {report.get('summary', {}).get('dimensions')}개, 대조 못한 치수 {len(p.get('unmatched_dims', []))}개")
    if "summary" in report:
        s = report["summary"]
        print(
            f"  추출: 공간 {s['spaces']} · 문 {s['doors']}(버림 {s['doors_unmatched']}) · 기둥 {s['columns']} · 도면 치수 {s['dimensions']} · 무시한 객체 {s['ignored_entities']}"
        )
    if "compile" in report:
        c, q = report["compile"], report["quality"]
        print(f"  보행 영역 {c['walkable_area_m2']}㎡ → 둘러보기(실내 기준) {c['walkthrough_area_m2']}㎡, 공간 등급 {q['tier']}")
    print(f"  출력: {common.rel(out)}/ {', '.join(report['outputs'])}")
    blocking = len(findings.blocking)
    print(f"결과: {'Phase 2 진입 가능' if not blocking else f'Phase 2 진입 불가 - 미확인·차단 {blocking}건'}")
    findings.print()
    return 1 if strict and blocking else 0


if __name__ == "__main__":
    raise SystemExit(main())
