"""골든 지시문 채점 (docs/01-project-plan.md M6 종료 기준).

한 사례는 지시 몇 턴입니다. 턴마다 에이전트가 낸 선택지를 모두 검증기로 확인하고, 첫 선택지를 승인한 것으로 보고 다음 턴으로 넘어갑니다.
통과 조건: 보인 선택지가 모두 검증기를 통과(새 오류 없음, 새 통로 경고 없음)하고 사례의 기대 조건을 모두 만족합니다.
답변 수치의 근거 검사는 따로 집계합니다.
"""

from __future__ import annotations

import json
import math
from dataclasses import dataclass, field
from pathlib import Path

from edt_domain.schema import DemandPlan, LayoutDoc, RectFootprint, VenueGeometry
from shapely.geometry import Polygon

from ..loop import run_turn
from ..models.base import Model, user_entry
from ..spatial import doors, dry_run
from ..tools import ProposalOption
from ..workspace import MemoryWorkspace

CASES = Path(__file__).with_name("cases.json")
REPO = Path(__file__).parents[5]
AISLE_WARNINGS = {"L-04", "G-03"}
EXIT_ERRORS = {"L-05", "L-06", "G-06"}


class GoldenWorkspace(MemoryWorkspace):
    """시뮬레이션 요청은 기록만 합니다."""

    def can_simulate(self) -> str | None:
        return None


@dataclass
class TurnLog:
    text: str
    reply: str
    grounded: bool
    unsupported: list[str]
    tools: list[str]
    options: list[dict]
    simulate: dict | None
    applied_changes: dict | None
    stop: str


@dataclass
class CaseResult:
    id: str
    passed: bool
    valid: bool
    grounded: bool
    checks: list[dict] = field(default_factory=list)
    problems: list[str] = field(default_factory=list)
    turns: list[TurnLog] = field(default_factory=list)
    usage: dict[str, int] = field(default_factory=dict)
    error: str | None = None


def load_cases() -> dict:
    return json.loads(CASES.read_text(encoding="utf-8"))


def load_fixture(fixture: str) -> tuple[VenueGeometry, LayoutDoc, DemandPlan]:
    base = REPO / fixture
    read = lambda name: (base / name).read_text(encoding="utf-8")
    return (
        VenueGeometry.model_validate_json(read("venue.json")),
        LayoutDoc.model_validate_json(read("layout.json")),
        DemandPlan.model_validate_json(read("demand.json")),
    )


def _option_problems(venue: VenueGeometry, layout: LayoutDoc, option: dict, allow_warnings: bool) -> tuple[list[str], LayoutDoc | None]:
    try:
        commands = ProposalOption.model_validate({"label": option["label"], "commands": option["commands"]}).commands
        outcome = dry_run(venue, layout, commands)
    except Exception as error:  # noqa: BLE001 - 채점에서는 어떤 실패든 문제로 기록합니다.
        return [f"명령 적용 실패: {error}"], None
    problems = []
    for issue in outcome["summary"]["new_issues"]:
        if issue["severity"] == "error" or (issue["code"] in AISLE_WARNINGS and not allow_warnings):
            problems.append(f"{option['label']}: {issue['code']} {issue['message']}")
    return problems, outcome["doc"]


def _center(item) -> tuple[float, float]:
    if isinstance(item.footprint, RectFootprint):
        return tuple(item.footprint.center)
    c = Polygon(item.footprint.points).centroid if hasattr(item.footprint, "points") else None
    return (c.x, c.y) if c else tuple(item.footprint.center)


def _added(base: LayoutDoc, final: LayoutDoc, kind: str | None = None) -> list:
    old = {o.id for o in base.objects}
    return [o for o in final.objects if o.id not in old and (kind is None or o.type == kind)]


def _object(doc: LayoutDoc, object_id: str):
    return next((o for o in doc.objects if o.id == object_id), None)


def _same_size(actual, expected, tolerance=0.05) -> bool:
    a, b = actual
    x, y = expected
    return (abs(a - x) <= tolerance and abs(b - y) <= tolerance) or (abs(a - y) <= tolerance and abs(b - x) <= tolerance)


def check_expectation(spec: dict, venue: VenueGeometry, base: LayoutDoc, final: LayoutDoc, turns: list[TurnLog]) -> tuple[bool, str]:
    kind = spec["kind"]
    added = _added(base, final, spec.get("type"))
    match kind:
        case "added":
            return len(added) == spec["count"], f"추가된 {spec['type']} {len(added)}개"
        case "added_at_least":
            return len(added) >= spec["count"], f"추가된 {spec['type']} {len(added)}개"
        case "near":
            far = [o.id for o in added if math.dist(_center(o), spec["point"]) > spec["max_m"]]
            return bool(added) and not far, f"기준점에서 먼 시설: {far}" if far else "모두 가까움"
        case "far_from":
            target = _object(final, spec["id"]) or _object(base, spec["id"])
            near = [o.id for o in added if math.dist(_center(o), _center(target)) < spec["min_m"]]
            return bool(added) and not near, f"너무 가까운 시설: {near}" if near else "모두 떨어짐"
        case "in_box":
            x0, y0, x1, y1 = spec["box"]
            out = [o.id for o in added if not (x0 <= _center(o)[0] <= x1 and y0 <= _center(o)[1] <= y1)]
            return bool(added) and not out, f"범위 밖: {out}" if out else "모두 범위 안"
        case "added_spread":
            centers = [_center(o) for o in added]
            gaps = [math.dist(a, b) for i, a in enumerate(centers) for b in centers[i + 1 :]]
            return len(centers) >= 2 and min(gaps) >= spec["min_m"], f"최소 간격 {min(gaps):.1f}m" if gaps else "2개 미만"
        case "added_size":
            sizes = [tuple(o.footprint.size) for o in added if isinstance(o.footprint, RectFootprint)]
            return bool(sizes) and all(_same_size(s, spec["size"]) for s in sizes), f"크기 {sizes}"
        case "side_of_door":
            door = next(d for d in doors(venue, base) if d.id == spec["door"])
            sign = 1 if spec["side"] == "right" else -1
            wrong = []
            for o in added:
                dx, dy = _center(o)[0] - door.center[0], _center(o)[1] - door.center[1]
                lateral = dx * door.right[0] + dy * door.right[1]
                inward = dx * door.inward[0] + dy * door.inward[1]
                if lateral * sign < 0.5 or inward <= 0:
                    wrong.append(o.id)
            return bool(added) and not wrong, f"방향이 다른 시설: {wrong}" if wrong else "방향 맞음"
        case "side_of_object":
            target = _object(base, spec["id"])
            footprint = target.footprint
            angle = math.radians(footprint.rotation_deg)
            right = (math.cos(angle), math.sin(angle))
            sign = 1 if spec["side"] == "right" else -1
            wrong = [
                o.id
                for o in added
                if sign * ((_center(o)[0] - footprint.center[0]) * right[0] + (_center(o)[1] - footprint.center[1]) * right[1]) < footprint.size[0] / 2
            ]
            return bool(added) and not wrong, f"방향이 다른 시설: {wrong}" if wrong else "방향 맞음"
        case "object_near":
            item = _object(final, spec["id"])
            if item is None:
                return False, "시설이 없습니다"
            distance = math.dist(_center(item), spec["point"])
            return distance <= spec["max_m"], f"기준점에서 {distance:.2f}m"
        case "rotation":
            item = _object(final, spec["id"])
            angle = item.footprint.rotation_deg % 360 if item else None
            ok = angle is not None and min(abs(angle - spec["deg"] % 360), 360 - abs(angle - spec["deg"] % 360)) <= 1
            return ok, f"회전 {angle}"
        case "size":
            item = _object(final, spec["id"])
            size = tuple(item.footprint.size) if item else None
            return size is not None and _same_size(size, spec["size"]), f"크기 {size}"
        case "removed":
            return _object(final, spec["id"]) is None, "삭제됨" if _object(final, spec["id"]) is None else "남아 있음"
        case "distance_between":
            a, b = _object(final, spec["a"]), _object(final, spec["b"])
            if a is None or b is None:
                return False, "시설이 없습니다"
            distance = math.dist(_center(a), _center(b))
            ok = distance >= spec.get("min_m", -math.inf) and distance <= spec.get("max_m", math.inf)
            return ok, f"중심 거리 {distance:.2f}m"
        case "label":
            item = _object(final, spec["id"])
            return bool(item) and spec["contains"] in item.label, f"이름 {item.label if item else None}"
        case "height":
            item = _object(final, spec["id"])
            return bool(item) and abs(item.height_m - spec["value"]) < 0.01, f"높이 {item.height_m if item else None}"
        case "min_aisle":
            return abs(final.min_aisle_m - spec["value"]) < 0.01, f"최소 통로 폭 {final.min_aisle_m}"
        case "service":
            item = _object(final, spec["id"])
            service = item.service if item else None
            ok = service is not None and service.mode == spec["mode"] and ("units" not in spec or getattr(service, "units", None) == spec["units"])
            return ok, f"처리 방식 {service.mode if service else None}, 창구 {getattr(service, 'units', None)}"
        case "modified":
            return _object(final, spec["id"]) != _object(base, spec["id"]), "바뀜" if _object(final, spec["id"]) != _object(base, spec["id"]) else "그대로"
        case "staff_delta":
            delta = len(final.staff) - len(base.staff)
            return delta == spec["count"], f"스태프 {delta:+d}"
        case "zones_added":
            count = len(final.zones) - len(base.zones)
            return count == spec["count"], f"구역 {count:+d}"
        case "zone_near":
            old = {z.id for z in base.zones}
            new = [z for z in final.zones if z.id not in old]
            far = [z.id for z in new if math.dist((Polygon(z.polygon).centroid.x, Polygon(z.polygon).centroid.y), spec["point"]) > spec["max_m"]]
            return bool(new) and not far, f"먼 구역: {far}" if far else "가까움"
        case "simulate":
            requested = [t.simulate for t in turns if t.simulate]
            ok = bool(requested) and ("run_count" not in spec or requested[-1]["run_count"] == spec["run_count"])
            return ok, f"실행 요청 {requested}"
        case "no_layout_change":
            return final == base, "변경 없음" if final == base else "배치안이 바뀜"
        case "no_proposal":
            proposed = [t for t in turns if t.options]
            return not proposed, "제안 없음" if not proposed else "편집 제안을 냄"
        case "ask_or_options":
            options = turns[0].options
            return not options or len(options) >= spec["min_options"], f"선택지 {len(options)}개"
        case "exit_clear":
            return True, "검증기 통과 여부로 판단"
        case "used_tool":
            used = any(spec["tool"] in t.tools for t in turns)
            return used, "사용함" if used else "사용 안 함"
        case "turn_modifies_added":
            added_ids = set((turns[spec["added_turn"]].applied_changes or {}).get("added", []))
            modified = set((turns[spec["turn"]].applied_changes or {}).get("modified", []))
            return bool(added_ids & modified), f"추가 {sorted(added_ids)}, 수정 {sorted(modified)}"
    return False, f"알 수 없는 기대 조건: {kind}"


def run_case(model_factory, case: dict, fixture: tuple[VenueGeometry, LayoutDoc, DemandPlan]) -> CaseResult:
    venue, base, demand = fixture
    workspace = GoldenWorkspace(venue, base, demand, event={"name": "골든 평가", "event_type": "festival", "starts_at": "14:00", "ends_at": "18:00"})
    allow = bool(case.get("allow_new_warnings"))
    transcript: list[dict] = []
    turns: list[TurnLog] = []
    problems: list[str] = []
    usage: dict[str, int] = {}
    model: Model = model_factory()
    try:
        for text in case["turns"]:
            result = run_turn(model, workspace, transcript, f"[배치안 리비전 {workspace.revision}]\n{text}")
            transcript += result.entries
            for key, value in result.usage.items():
                usage[key] = usage.get(key, 0) + value
            options = result.state.options
            applied = None
            first_doc = None
            for index, option in enumerate(options):
                option_problems, doc = _option_problems(venue, workspace.layout, option, allow)
                problems += option_problems
                if index == 0:
                    first_doc = doc
            if first_doc is not None:
                applied = options[0]["summary"]["changes"]
                workspace.layout = first_doc
                workspace.revision += 1
                transcript.append(user_entry(f"[승인] 선택지 '{options[0]['label']}'를 리비전 {workspace.revision}로 적용", kind="event"))
            turns.append(
                TurnLog(
                    text=text,
                    reply=result.reply,
                    grounded=result.grounding.ok,
                    unsupported=result.grounding.unsupported,
                    tools=[t["tool"] for t in result.trace],
                    options=[{"label": o["label"], "ok": o["ok"], "commands": o["commands"]} for o in options],
                    simulate=result.state.simulate,
                    applied_changes=applied,
                    stop=result.stop,
                )
            )
    except Exception as error:  # noqa: BLE001
        return CaseResult(id=case["id"], passed=False, valid=False, grounded=False, turns=turns, usage=usage, error=f"{type(error).__name__}: {error}")

    checks = []
    for spec in case["expect"]:
        ok, detail = check_expectation(spec, venue, base, workspace.layout, turns)
        checks.append({"kind": spec["kind"], "ok": ok, "detail": detail})
    valid = not problems
    return CaseResult(
        id=case["id"],
        passed=valid and all(c["ok"] for c in checks),
        valid=valid,
        grounded=all(t.grounded for t in turns),
        checks=checks,
        problems=problems,
        turns=turns,
        usage=usage,
    )
