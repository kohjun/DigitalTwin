"""행사 종류별 템플릿: 참가자 유형, 도착·퇴장 분포, 기본 일정."""

from itertools import pairwise

import pytest
from edt_domain.event_templates import TEMPLATES, starter_timeline
from edt_domain.schema import DemandPlan, clock_to_s
from edt_domain.simulation_input import default_demand

HOURS = {"concert": ("19:00", "21:00"), "seminar": ("09:30", "17:30"), "festival": ("13:00", "21:00")}


@pytest.mark.parametrize("event_type", list(TEMPLATES))
def test_every_template_builds_a_valid_plan(event_type):
    start, end = HOURS.get(event_type, ("10:00", "17:00"))
    demand = default_demand(start, end, 437, event_type)
    assert sum(p.share for p in demand.profiles) == pytest.approx(1.0)
    assert len({p.id for p in demand.profiles}) == len(demand.profiles)
    assert sum(b.count for b in demand.arrival.bins) == 437
    assert sum(b.count for b in demand.departure.bins) == 437
    assert all(clock_to_s(b.end) > clock_to_s(b.start) for b in demand.departure.bins)
    if len(demand.profiles) > 1:
        assert all(p.label for p in demand.profiles)


@pytest.mark.parametrize("event_type", list(TEMPLATES))
@pytest.mark.parametrize(("start", "end"), [("00:00", "00:01"), ("23:50", "23:59")])
def test_short_template_events_keep_valid_same_day_windows(event_type, start, end):
    demand = default_demand(start, end, 13, event_type)
    for bins in (demand.arrival.bins, demand.departure.bins):
        assert sum(b.count for b in bins) == 13
        assert all(demand.arrival.gate_open <= b.start < b.end <= "23:59" for b in bins)
        assert all(a.end == b.start for a, b in pairwise(bins))
    assert demand.arrival.bins[-1].end <= end


def test_new_profile_fields_preserve_legacy_demand_hash_and_roundtrip_explicit_values():
    # The comparison API hashes the serialized demand, including each profile.
    fields = {"max_sessions", "arrive_at_gate", "after_session_min"}
    legacy = default_demand("14:00", "18:00", 30)
    assert legacy.model_dump_json() == legacy.model_dump_json(exclude={"profiles": {"__all__": fields}})
    for kind in ("concert", "seminar"):
        demand = default_demand("14:00", "18:00", 30, kind)
        assert DemandPlan.model_validate_json(demand.model_dump_json()) == demand
        for profile in demand.profiles:
            fields = fields.difference(profile.model_dump())
    assert not fields


def test_new_types_have_their_own_participant_types():
    ids = {t: [p.id for p in default_demand("10:00", "17:00", 100, t).profiles] for t in ("seminar", "concert", "festival", "party")}
    assert ids == {
        "seminar": ["attendee", "networker", "partial"],
        "concert": ["audience", "fan", "companion"],
        "festival": ["student", "visitor", "local"],
        "party": ["general"],
    }
    # 모르는 종류는 단일 유형입니다.
    assert [p.id for p in default_demand("10:00", "17:00", 100, "unknown").profiles] == ["general"]


def test_concert_gate_opens_early_and_everyone_leaves_right_after_the_show():
    demand = default_demand("19:00", "21:00", 500, "concert")
    assert demand.arrival.gate_open == "17:30"
    # 입장은 공연 직전에 몰립니다(마지막 30분에 절반 이상).
    late = sum(b.count for b in demand.arrival.bins if clock_to_s(b.start) >= clock_to_s("18:30"))
    assert late > 250
    # 90%는 공연이 끝난 뒤 10분 안에 나갑니다.
    after = sum(b.count for b in demand.departure.bins if clock_to_s(b.start) >= clock_to_s("21:00"))
    assert after == 450
    assert max(clock_to_s(b.end) for b in demand.departure.bins) == clock_to_s("21:10")


def test_stay_never_exceeds_the_event_length():
    # 1시간짜리 축제에 3–5시간 머무는 재학생 템플릿을 쓰면 행사 길이(게이트부터 종료, 90분)에 맞춰 줄입니다.
    demand = default_demand("14:00", "15:00", 20, "festival")
    assert all(p.stay_min is None or p.stay_min.max <= 90 for p in demand.profiles)
    long = default_demand("10:00", "20:00", 20, "festival")
    assert long.profiles[0].stay_min.max == 300


def _minutes(clock: str) -> int:
    return clock_to_s(clock) // 60


def test_conference_starter_skips_lunch_and_never_overlaps():
    programs, breaks = starter_timeline("seminar", "09:30", "17:30", "hall")
    assert [b.label for b in breaks] == ["점심"]
    assert programs[0].kind == "keynote" and programs[0].attendance >= 0.9
    spans = [(_minutes(p.start), _minutes(p.end)) for p in programs]
    assert all(a_end <= b_start for (_, a_end), (b_start, _) in pairwise(spans))
    assert all(end <= 12 * 60 or start >= 13 * 60 for start, end in spans)
    assert all(start >= _minutes("09:30") and end <= _minutes("17:30") for start, end in spans)
    assert {p.object_id for p in programs} == {"hall"}


def test_concert_starter_is_one_show_for_the_whole_event():
    programs, breaks = starter_timeline("concert", "19:00", "21:30", "stage_1")
    assert breaks == []
    (show,) = programs
    assert (show.start, show.end, show.kind, show.gather_min) == ("19:00", "21:30", "performance", 30)
    assert show.attendance >= 0.9


def test_festival_small_shows_end_before_the_headliner_gathers():
    programs, _ = starter_timeline("festival", "13:00", "21:00", "stage_1")
    headliner = programs[-1]
    assert headliner.title == "메인 공연" and headliner.end == "21:00"
    gather = _minutes(headliner.start) - headliner.gather_min
    assert all(_minutes(p.end) <= gather for p in programs[:-1])
    assert len(programs) >= 3


def test_expo_talk_avoids_lunch():
    programs, breaks = starter_timeline("expo", "10:00", "17:00", "stage_1")
    assert breaks and breaks[0].start == "12:00"
    talk = next(p for p in programs if p.kind == "keynote")
    assert _minutes(talk.start) >= 13 * 60


def test_short_or_inverted_events_get_a_safe_timeline():
    assert starter_timeline("seminar", "10:00", "10:00", "s") == ([], [])
    programs, _ = starter_timeline("seminar", "10:00", "10:30", "s")
    assert len(programs) == 1 and programs[0].end == "10:30"
    assert starter_timeline("unknown", "10:00", "12:00", "s") == ([], [])
