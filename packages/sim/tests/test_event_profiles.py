from collections import defaultdict
from pathlib import Path

import numpy as np
import pytest
from edt_domain.event_plan import EventPlan, compile_event_plan
from edt_domain.schema import DemandPlan, clock_to_s
from edt_domain.simulation_input import prepare_for_simulation
from edt_sim.demand import build_agents
from edt_sim.runner import Case

HALL = Path(__file__).parents[3] / "fixtures" / "venues" / "sample_hall"


@pytest.mark.parametrize("kind", ["party", "wedding", "exhibition", "sports", "festival"])
def test_families_share_a_profile_and_agenda_after_reopening(kind):
    case = Case.load(HALL)
    plan = EventPlan(kind=kind, participants=600, start="14:00", end="15:30", staff_count=3)
    _, demand, _ = prepare_for_simulation(*compile_event_plan(plan, case.layout))
    restored = DemandPlan.model_validate_json(demand.model_dump_json())
    t0 = clock_to_s(plan.start)
    agents = build_agents(restored, np.random.default_rng(430), t0)
    replay = build_agents(demand, np.random.default_rng(430), t0)
    assert [(a.profile_id, a.arrival_s, a.wishes, a.planned) for a in agents] == [
        (a.profile_id, a.arrival_s, a.wishes, a.planned) for a in replay
    ]
    for b in demand.arrival.bins:
        assert sum(clock_to_s(b.start) <= t0 + a.arrival_s < clock_to_s(b.end) for a in agents) == b.count
    profiles = {p.id: p for p in restored.profiles}
    assert {a.profile_id for a in agents} == set(profiles)
    groups = defaultdict(list)
    for a in agents:
        groups[a.group_id].append(a)
        assert a.dwell_factor == profiles[a.profile_id].dwell_factor
        assert a.browse_factor == profiles[a.profile_id].browse_speed_factor
    assert any(len(members) > 1 for members in groups.values())
    for members in groups.values():
        first = members[0]
        assert all(a.profile_id == first.profile_id and a.wishes == first.wishes for a in members)
        assert all(a.planned == first.planned and a.departure_s == first.departure_s for a in members)


def test_original_demand_defaults_to_unscaled_visits():
    demand = Case.load(HALL).demand
    agents = build_agents(demand, np.random.default_rng(2), clock_to_s(demand.arrival.gate_open))
    assert agents and all(a.dwell_factor == 1 for a in agents)
