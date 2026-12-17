"""작은 행사도 실제 보행, 접수, 집결, 해산을 순서대로 검증합니다."""

from pathlib import Path

from edt_domain.schema import Bin, DemandPlan, Program
from edt_sim.runner import Case, Run

CASE_DIR = Path(__file__).parents[3] / "fixtures" / "venues" / "sample_hall"


def session(start, end, **params):
    return Program(object_id="stage_1", start=start, end=end, attendance=1, source="estimated", **params)


def small_event(programs, count=1):
    case = Case.load(CASE_DIR)
    data = case.demand.model_dump()
    data["total_participants"] = count
    data["arrival"]["official_start"] = "13:32"
    data["arrival"]["bins"] = [Bin(start="13:30", end="13:31", count=count)]
    data["arrival"]["group_size"] = {"1": 1}
    data["departure"]["bins"] = [Bin(start="13:45", end="13:46", count=count)]
    data["profiles"][0]["visit_probability"] = {"stage_1": 1}
    data["programs"] = programs
    return Run(Case(case.venue, case.layout, DemandPlan.model_validate(data)))


def test_gate_open_gather_keeps_reception_first_and_invites_once():
    run = small_event([session("13:32", "13:35", gather_min=2)])
    agent = run.agents[0]
    agent.arrival_s = 0
    run._spawn_due(1)
    run._fire_programs(1)
    run._decide(agent, 1)
    assert agent.station.id == "reception_1"
    assert agent.route == []
    assert agent.pending_programs == {"stage_1@13:32"}
    assert agent.wishes == []
    assert run.programs[0]["invited"] == 1


def test_reversed_adjacent_sessions_finish_separately_even_when_gathers_overlap():
    first = session("13:32", "13:35", gather_min=2)
    second = session("13:35", "13:38", gather_min=2)
    run = small_event([second, first])
    summary = run.run().summary
    assert summary["stations"]["reception_1"]["served"] == 1
    assert summary["stations"]["stage_1"]["served"] == 2
    assert run.agents[0].sessions_attended == 2
    assert run.agents[0].program_until == {}
    assert all(p["invited"] == p["peak_present"] == 1 for p in summary["sessions"])
    assert summary["entered"] == summary["exited"] == 1
    assert run.stations["stage_1"].hours[0] == (0, 480)


def test_group_cannot_bypass_session_capacity_by_following_leader():
    run = small_event([session("13:33", "13:39", gather_min=3, capacity=1, overflow="leave")], count=2)
    run.agents[1].group_id = run.agents[0].group_id
    summary = run.run().summary
    (program,) = summary["sessions"]
    assert program["invited"] == 2
    assert program["turned_away"] == program["peak_present"] == 1
    assert summary["stations"]["stage_1"]["joined"] == 1
    assert summary["exited"] == 2


def test_no_gather_opens_at_start_and_caps_by_actual_slots():
    run = small_event([session("13:32", "13:36", gather_min=0, capacity=1000)])
    stage = run.stations["stage_1"]
    assert not stage.is_open(119)
    assert stage.is_open(120)
    assert not stage.is_open(360)
    assert run.programs[0]["capacity"] == len(stage.slots) < 1000
    summary = run.run().summary
    (program,) = summary["sessions"]
    assert program["at_start"] == 0
    assert program["peak_present"] == 1
    assert summary["exited"] == 1


def test_reservation_does_not_count_as_attendance_if_session_ends_during_walk():
    run = small_event([session("13:32", "13:35", gather_min=2)])
    agent = run.agents[0]
    agent.arrival_s = 0
    run._spawn_due(1)
    assert run._join_program(agent, 299)
    stage = run.stations["stage_1"]
    assert agent in stage.taken
    stage.tick(300)
    assert agent not in stage.taken
    assert not agent.program_until
    assert not agent.sessions_attended
    assert not agent.visits
    assert stage.stats.joined == 0
