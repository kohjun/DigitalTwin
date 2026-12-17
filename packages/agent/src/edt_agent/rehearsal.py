"""공간 판본 하나에서 행사 리허설의 실행 입력과 판단 근거를 만든다."""

from edt_domain.behavior import BehaviorParams
from edt_domain.capacity import precheck
from edt_domain.commands import CommandError
from edt_domain.layout_report import validate_layout
from edt_domain.scenario import ScenarioOp, apply_scenario
from edt_domain.schema import DemandPlan, LayoutDoc, VenueGeometry, clock_to_s
from edt_domain.simulation_input import WALKABLE_COMPILER_VERSION, SimulationInput, prepare_for_simulation
from edt_domain.space_project import SpaceProject

from .pipeline import AgentStep, StepBlocked, run_pipeline


def _survey(doc, _):
    venue = VenueGeometry.model_validate(doc["venue"]).on_floor(doc["layout"].get("floor_id"))
    floor = venue.floors[0]
    return {
        "floor_id": floor.id,
        "spaces": [s.id for s in floor.spaces],
        "environment": doc["environment"],
        "sources": doc["sources"],
        "venue": venue.model_dump(mode="json"),
    }


def _inspect(doc, inputs):
    venue = VenueGeometry.model_validate(inputs["survey"]["venue"])
    layout = LayoutDoc.model_validate(inputs["operations"]["layout"])
    report = validate_layout(venue, layout, require_portals=doc["event"] is not None)
    return report.model_dump(mode="json", include={"issues", "blocked", "walkable_area_m2", "route_widths"})


def _capacity(doc, inputs):
    plan = inputs["operations"]
    blockers = []
    review = inputs["layout"]
    if review["blocked"]:
        error = next(i for i in review["issues"] if i["severity"] == "error")
        ref = f" ({error['ref']})" if error.get("ref") else ""
        blockers.append(f"배치 오류를 먼저 해결하세요: {error['code']} {error['message']}{ref}")
    if not doc["event"]:
        raise StepBlocked(" / ".join([*blockers, "리허설에는 행사 수요 계획이 필요합니다."]))
    demand = DemandPlan.model_validate(plan["demand"])
    layout = LayoutDoc.model_validate(plan["layout"])
    if not any(p.visit_probability for p in demand.profiles):
        blockers.append("부스나 무대처럼 방문할 시설을 먼저 배치하세요")
    stations = {obj.id for obj in layout.objects if obj.service is not None}
    required = [*demand.itinerary.prefix, *demand.itinerary.suffix, *(p.object_id for p in demand.programs)]
    missing = sorted(set(required) - stations)
    if missing:
        blockers.append("일정에 연결된 시설을 확인하세요: " + ", ".join(missing))
    services = {obj.id: obj.service for obj in layout.objects if obj.service}
    ends = {}
    for session in sorted(demand.programs, key=lambda item: clock_to_s(item.start)):
        target = session.object_id
        if target in services and services[target].mode != "open":
            blockers.append(f"프로그램에는 개방형 시설을 지정하세요: {target}")
        if clock_to_s(session.start) < ends.get(target, 0):
            blockers.append(f"같은 시설의 프로그램 시간이 겹칩니다: {target}")
        ends[target] = clock_to_s(session.end)
    for period in [*demand.arrival.bins, *demand.departure.bins, *demand.programs, *demand.breaks]:
        if clock_to_s(period.end) <= clock_to_s(period.start):
            blockers.append(f"종료 시각을 시작 시각 뒤로 지정하세요: {period.start} ~ {period.end}")
    if blockers:
        raise StepBlocked(" / ".join(blockers))
    venue = VenueGeometry.model_validate(inputs["survey"]["venue"])
    report = precheck(venue, layout, demand)
    # A zero-area open facility has infinite load and cannot be encoded as a JSON ratio.
    for load in report.facilities:
        if load.capacity_per_h <= 0:
            raise StepBlocked(f"{load.label} 시설의 이용 가능 면적과 처리량을 확인하세요")
    return report.model_dump(mode="json")


def plan_rehearsal(
    project: SpaceProject,
    *,
    compiler_version: str = WALKABLE_COMPILER_VERSION,
    behavior: BehaviorParams | None = None,
    scenario_name: str | None = None,
    ops: list[ScenarioOp] | None = None,
) -> dict:
    """로컬과 서버가 같은 순서로 기본값·행동 보정·시나리오를 적용한다. 실행 등록은 호출자 몫이다."""

    def operations(doc, _):
        if not doc["event"]:
            return {"layout": doc["layout"], "defaults_used": []}
        layout, demand, defaults = prepare_for_simulation(
            LayoutDoc.model_validate(doc["layout"]),
            DemandPlan.model_validate(doc["event"]["demand"]),
            behavior,
        )
        if ops:
            try:
                layout, demand = apply_scenario(layout, demand, ops)
            except CommandError as exc:
                raise StepBlocked(str(exc)) from exc
        return {
            "layout": layout.model_dump(mode="json"),
            "demand": demand.model_dump(mode="json"),
            "defaults_used": defaults,
        }

    def handoff(doc, inputs):
        return SimulationInput(
            venue=inputs["survey"]["venue"],
            **inputs["operations"],
            seeds=doc["event"]["seeds"],
            compiler_version=compiler_version,
            scenario_name=scenario_name,
        ).model_dump(mode="json")

    steps = [
        AgentStep("survey", (), _survey),
        AgentStep("operations", (), operations),
        AgentStep("layout", ("survey", "operations"), _inspect),
        AgentStep("capacity", ("survey", "operations", "layout"), _capacity),
        AgentStep("simulation", ("survey", "operations", "capacity"), handoff),
    ]
    result = run_pipeline(steps, project.model_dump(mode="json"))
    result["project_id"] = project.project_id
    result["revision"] = project.revision
    return result


def execution_input(report: dict) -> SimulationInput:
    if report["status"] != "ready":
        reasons = [
            s["message"] for s in report["steps"].values() if s["status"] != "done" and not s["blocked_by"]
        ]
        raise ValueError(" / ".join(reasons))
    return SimulationInput.model_validate(report["steps"]["simulation"]["output"])


def audit_summary(report: dict) -> dict:
    """원자료를 중복 저장하지 않고 단계별 결과와 주의 사항만 남긴다."""
    steps = report["steps"]
    survey = steps["survey"]["output"] or {}
    operations = steps["operations"]["output"] or {}
    demand = operations.get("demand", {})
    return {
        **{k: v for k, v in report.items() if k != "steps"},
        "steps": {
            k: {field: value for field, value in step.items() if field != "output"}
            for k, step in steps.items()
        },
        "layout": steps["layout"]["output"],
        "capacity": steps["capacity"]["output"],
        "floor_id": survey.get("floor_id"),
        "environment": survey.get("environment"),
        "total_participants": demand.get("total_participants"),
        "defaults_used": operations.get("defaults_used", []),
    }
