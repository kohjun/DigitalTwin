"""참가자 유형과 개인 일정(docs/05 B2)."""

from pathlib import Path

import numpy as np
import pytest
from edt_domain.schema import LayoutObject, Program, clock_to_s
from edt_domain.simulation_input import default_demand, prepare_for_simulation
from edt_sim.demand import build_agents
from edt_sim.runner import Case, RunOptions, simulate

CASE_DIR = Path(__file__).parents[3] / "fixtures" / "venues" / "sample_hall"


@pytest.fixture(scope="module")
def case() -> Case:
    return Case.load(CASE_DIR)


def test_expo_template_has_three_types_that_add_up():
    demand = default_demand("10:00", "17:00", 300, "expo")
    assert [p.id for p in demand.profiles] == ["buyer", "general", "family"]
    assert sum(p.share for p in demand.profiles) == pytest.approx(1.0)
    assert all(p.stay_min is not None for p in demand.profiles)
    # 행사 종류가 다르면 기존 단일 유형을 씁니다.
    assert [p.id for p in default_demand("10:00", "17:00", 300, "festival").profiles] == ["general"]


def tagged(object_id: str, tags: list[str], center) -> LayoutObject:
    return LayoutObject.model_validate(
        {"id": object_id, "type": "booth", "label": object_id, "footprint": {"shape": "rect", "center": center, "size": [3, 2], "rotation_deg": 0}, "height_m": 2.4, "tags": tags}
    )


def test_interest_tags_scale_default_visit_probability_only(case):
    layout = case.layout.model_copy(update={"objects": [*case.layout.objects, tagged("ind", ["업계"], (8, 11)), tagged("plain", [], (12, 11))]})
    demand = default_demand("13:30", "16:30", 50, "expo")
    demand.profiles[0].visit_probability["plain"] = 0.2  # 사용자가 정한 값은 배수를 곱하지 않습니다.
    _, prepared, _ = prepare_for_simulation(layout, demand)
    buyer, general, family = prepared.profiles
    assert buyer.visit_probability["ind"] == pytest.approx(min(1.0, 0.6 * 1.6))
    assert family.visit_probability["ind"] == pytest.approx(0.6 * 0.5)
    assert general.visit_probability["ind"] == pytest.approx(0.6)
    assert buyer.visit_probability["plain"] == pytest.approx(0.2)


def test_session_pulls_arrivals_and_keeps_people_until_it_ends():
    demand = default_demand("10:00", "14:00", 200, "expo")
    keynote = Program(object_id="stage_1", start="13:00", end="13:30", attendance=1.0, source="default", kind="keynote", gather_min=15)
    profiles = [p.model_copy(update={"arrive_for_sessions": 1.0, "session_interest": {}}) for p in demand.profiles]
    demand = demand.model_copy(update={"programs": [keynote], "profiles": profiles})
    t0 = clock_to_s(demand.arrival.gate_open)
    agents = build_agents(demand, np.random.default_rng(1), t0)
    gather = clock_to_s("12:45") - t0
    # 모두 세션에 갈 계획이고 그 시각에 맞춰 오므로, 집결 10분 전부터 집결 시각 사이에 도착합니다.
    assert all(gather - 600 - 1e-6 <= a.arrival_s <= gather + 1e-6 for a in agents)
    assert all(a.departure_s >= clock_to_s("13:30") - t0 for a in agents)
    assert [a.index for a in agents] == list(range(len(agents)))


def test_type_shares_count_people_not_groups():
    # 가족은 일행이 커도 사람 수로 15% 근처여야 합니다(일행 수로 뽑으면 사람 수 비율이 부풀어 오릅니다).
    demand = default_demand("10:00", "17:00", 3000, "expo")
    agents = build_agents(demand, np.random.default_rng(7), clock_to_s(demand.arrival.gate_open))
    share = {pid: sum(1 for a in agents if a.profile_id == pid) / len(agents) for pid in ("buyer", "general", "family")}
    assert share["family"] == pytest.approx(0.15, abs=0.03)
    assert share["buyer"] == pytest.approx(0.20, abs=0.03)


def test_groups_share_type_and_arrival():
    demand = default_demand("10:00", "14:00", 120, "expo")
    agents = build_agents(demand, np.random.default_rng(3), clock_to_s(demand.arrival.gate_open))
    by_arrival: dict[float, set[str]] = {}
    for a in agents:
        by_arrival.setdefault(a.arrival_s, set()).add(a.profile_id)
    assert all(len(types) == 1 for types in by_arrival.values())
    # 가족은 3명 이상 일행으로만 옵니다(마지막 구간 잔여 인원 제외).
    family_groups = [sum(1 for a in agents if a.arrival_s == t) for t, types in by_arrival.items() if types == {"family"}]
    assert sum(1 for size in family_groups if size >= 3) >= len(family_groups) - 1


@pytest.mark.slow
def test_types_differ_in_how_long_they_stay(case):
    demand = default_demand("13:30", "16:30", 120, "expo")
    layout, demand, _ = prepare_for_simulation(case.layout, demand)
    rows = simulate(Case(case.venue, layout, demand), RunOptions(seed=1)).summary["profiles"]
    assert set(rows) == {"buyer", "general", "family"}
    assert sum(r["entered"] for r in rows.values()) == 120
    assert rows["buyer"]["stay_mean_min"] < rows["general"]["stay_mean_min"]
