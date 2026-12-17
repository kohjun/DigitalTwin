"""행사 종류별 템플릿이 참가자 일정과 시뮬레이션에서 의도대로 드러나는지 봅니다."""

from pathlib import Path

import numpy as np
import pytest
from edt_domain.event_templates import starter_timeline
from edt_domain.schema import clock_to_s
from edt_domain.simulation_input import default_demand, prepare_for_simulation
from edt_sim.demand import build_agents
from edt_sim.runner import Case, RunOptions, simulate

CASE_DIR = Path(__file__).parents[3] / "fixtures" / "venues" / "sample_hall"


def with_starter(event_type: str, start: str, end: str, participants: int, stage: str = "stage_1"):
    demand = default_demand(start, end, participants, event_type)
    programs, breaks = starter_timeline(event_type, start, end, stage)
    return demand.model_copy(update={"programs": programs, "breaks": breaks})


def test_concert_audience_arrives_before_the_show_and_leaves_right_after():
    demand = with_starter("concert", "19:00", "21:00", 600)
    t0 = clock_to_s(demand.arrival.gate_open)
    agents = build_agents(demand, np.random.default_rng(5), t0)
    start, end = clock_to_s("19:00") - t0, clock_to_s("21:00") - t0
    audience = [a for a in agents if a.profile_id == "audience" and a.planned]
    assert len(audience) > 300
    # 관객 대부분은 집결 시각(30분 전) 무렵에 도착합니다.
    before = sum(1 for a in audience if start - 50 * 60 <= a.arrival_s <= start)
    assert before / len(audience) > 0.75
    # 공연이 끝나고 15분 안에 거의 모두 나갑니다(퇴장 몰림).
    quick = sum(1 for a in audience if end <= a.departure_s <= end + 15 * 60)
    assert quick / len(audience) > 0.9
    # 팬은 게이트가 열리자마자 오는 사람이 많습니다(굿즈 줄).
    fans = [a for a in agents if a.profile_id == "fan"]
    early = sum(1 for a in fans if a.arrival_s <= 40 * 60)
    assert early / len(fans) > 0.2


def test_conference_attendees_stay_through_the_sessions():
    demand = with_starter("seminar", "09:30", "17:30", 400, stage="hall")
    t0 = clock_to_s(demand.arrival.gate_open)
    agents = build_agents(demand, np.random.default_rng(2), t0)
    attendees = [a for a in agents if a.profile_id == "attendee"]
    # 등록 청중은 오후 세션까지 남습니다(마지막 세션이 16:50에 끝남).
    late = sum(1 for a in attendees if a.departure_s >= clock_to_s("16:00") - t0)
    assert late / len(attendees) > 0.8
    # 부분 참석은 짧게 머뭅니다.
    partial = [a.departure_s - a.arrival_s for a in agents if a.profile_id == "partial"]
    assert np.median(partial) < 3 * 3600


@pytest.mark.slow
def test_concert_on_the_sample_hall_fills_the_stage_and_empties_fast():
    case = Case.load(CASE_DIR)
    demand = with_starter("concert", "19:00", "20:00", 60)
    layout, demand, _ = prepare_for_simulation(case.layout, demand)
    summary = simulate(Case(case.venue, layout, demand), RunOptions(seed=3)).summary
    (show,) = summary["sessions"]
    assert show["title"] == "본 공연"
    # 대부분이 공연 시작 때 무대 앞에 있습니다.
    assert show["at_start"] >= 0.7 * 60
    assert summary["exited"] == 60
    # 모두 나가는 데 퇴장 구간이 끝난 뒤 10분을 넘기지 않습니다.
    assert summary["exit_complete_s"] <= 600
