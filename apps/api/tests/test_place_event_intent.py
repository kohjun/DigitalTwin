"""Phase 3B. Interpret constraints without edits or a model call."""

import pytest
from edt_api import place_intent
from edt_api.place_intent import interpret


def test_conditions_apply_to_current_room_without_model_or_replacement(monkeypatch):
    monkeypatch.setattr(place_intent, "_suggest", lambda _: pytest.fail("event briefs must work offline"))
    got = interpret("이 카페에서 20명 북토크를 열 거야. 16석을 확보하고 입구에서 무대까지 1.2m를 비워 줘.",
                    active=True, allow_model=True)
    assert got.op == "plan"
    assert got.brief.model_dump(exclude_defaults=True) == {
        "purpose": "lecture", "attendees": 20, "seats": 16, "aisle_m": 1.2, "route_to": "stage",
    }


@pytest.mark.parametrize(("text", "purpose"), [
    ("10 × 8m 카페에서 20인 북토크, 최소 16석, 통로 폭 1.2m", "lecture"),
    ("10x8m 카페 워크샵 참석자 20명, 좌석 수 16, 통로 120센티", "workshop"),
    ("가로 10m 세로 8m 카페에 스무 명 회의, 열여섯 석, 120cm 통로", "meeting"),
    ("10 × 8m 카페, 20명 결혼식. 의자 16개, 주 통로는 1,200mm 이상", "banquet"),
    ("10 × 8m 카페 입식 네트워킹 인원 20, 좌석 16개, 통로 최소 1.2미터", "networking"),
    ("10 x 8m cafe for 20 guests, 16 seats, 1.2 meter aisle, workshop", "workshop"),
])
@pytest.mark.parametrize("active", [False, True])
def test_new_plan_with_explicit_size(text, purpose, active):
    intent = interpret(text, active=active)
    assert (intent.op, intent.then, intent.category) == ("generate", "plan", "cafe")
    assert (intent.width_m, intent.depth_m) == (10, 8)
    assert intent.brief.purpose == purpose
    assert (intent.brief.attendees, intent.brief.seats, intent.brief.aisle_m) == (20, 16, 1.2)


def test_initial_generic_event_has_a_room_and_no_made_up_constraints():
    intent = interpret("강연 배치안 만들어줘")
    assert (intent.op, intent.then, intent.category, intent.width_m, intent.depth_m) == (
        "generate", "plan", "hall", 10, 8,
    )
    assert intent.brief.model_dump(exclude_defaults=True) == {"purpose": "lecture"}


@pytest.mark.parametrize(("text", "people", "seats", "width"), [
    ("카페에서 북토크 20명 16석 통로 1.2m", 20, 16, 1.2),
    ("행사 목적은 강연이고 인원 30명, 좌석 수는 24석, 통로 폭은 1.5m로", 30, 24, 1.5),
    ("20명 북토크 행사 준비해줘", 20, None, None),
    ("20명 북토크를 열 거야. 16석을 확보하고 입구에서 무대까지 1.2m를 비워 줘", 20, 16, 1.2),
    ("강연장에서 30명 의자 24개, 통로는 130cm로", 30, 24, 1.3),
    ("이곳에서 강연, 인원은 20, 좌석 수는 16, 통로 폭 1.2m로 배치안 찾아줘", 20, 16, 1.2),
])
@pytest.mark.parametrize("active", [True, False])
def test_generic_events_never_mistaken_for_venue_queries(text, people, seats, width, active):
    intent = interpret(text, active)
    assert not intent.query
    assert intent.op == ("plan" if active else "generate")
    assert (intent.brief.purpose, intent.brief.attendees, intent.brief.seats, intent.brief.aisle_m) == (
        "lecture", people, seats, width,
    )


@pytest.mark.parametrize(("venue", "query"), [
    ("샘플 강남점에서", "샘플 강남점"),
    ("카페 오로라 성수에서", "카페 오로라 성수"),
    ("조인어스 파티룸에서", "조인어스 파티룸"),
    ("샘플 강남점을 검색해줘.", "샘플 강남점"),
    ("https://naver.me/CaseSensitive", "https://naver.me/CaseSensitive"),
    ("[네이버 지도]\n샘플 카페\nhttps://naver.me/Map", "[네이버 지도]\n샘플 카페\nhttps://naver.me/Map"),
])
def test_search_resolves_only_venue_then_plans(venue, query):
    intent = interpret(venue + " 24명 워크숍, 20석으로 제안해 줘", active=True)
    assert (intent.op, intent.query, intent.then) == ("search", query, "plan")
    assert (intent.brief.purpose, intent.brief.attendees, intent.brief.seats) == ("workshop", 24, 20)


@pytest.mark.parametrize(("text", "values"), [
    ("통로 폭만 1.4m로 바꿔줘", {"aisle_m": 1.4}),
    ("인원은 22명으로", {"attendees": 22}),
    ("좌석만 14개로 줄여줘", {"seats": 14}),
    ("입구에서 카운터까지 1.1m", {"route_to": "counter", "aisle_m": 1.1}),
    ("카운터는 그대로 두고, 16석을 확보하되 창가를 선호해", {
        "keep_kinds": ["counter"], "seats": 16, "prefer_window": True}),
    ("테이블과 의자는 그대로 두고 총예산 20만 원", {"keep_kinds": ["chair", "table"], "budget_krw": 200000}),
    ("입식 행사, 좌석 없이", {"purpose": "networking", "seats": 0}),
    ("20명 입석만으로 할게", {"purpose": "networking", "attendees": 20, "seats": 0}),
    ("50명 규모의 기업 네트워킹 파티, 30석, 40만원",
     {"purpose": "networking", "attendees": 50, "seats": 30, "budget_krw": 400000}),
    ("저쪽 방에서 20명", {"room_id": "?", "attendees": 20}),
    ("A룸에서 12석", {"room_id": "A룸", "seats": 12}),
])
def test_followups_do_not_reset_other_constraints(text, values):
    intent = interpret(text, active=True)
    assert intent.op == "plan"
    assert intent.brief.model_dump(exclude_defaults=True) == values


def test_reference_selected_object_and_option():
    assert interpret("이것은 고정하고 16석", True).op == "help"
    intent = interpret("2번 안에서 이것은 고정하고 16석", True, selected="chair-1")
    assert (intent.op, intent.option, intent.brief.fixed_ids) == ("plan", 2, ["chair-1"])
    assert interpret("두 번째 안에서 22명 세미나", True).option == 2


@pytest.mark.parametrize("text", [
    "워크숍 0명", "16.5석", "강연 -4명", "좌석 1001개", "작은 행사 인원 15명 또는 18명",
    "강의 20~25명", "강연 16석, 20석도 고려", "워크숍 통로 1m 또는 1.5m", "통로 35cm",
    "강연 20명 통로폭 120", "통로 폭 21m로 변경", "입식 행사 12석, 좌석 없이", "강연 2x8m",
    "0번 안에서 10석", "회의 20명, 연회 20명",
    "회의 참석자 -1명", "북토크 20명 -1석", "30명, 통로 -120cm", "20명, 예산 -5만 원",
    "워크숍 30명 배치하지 마", "20명 행사 통로 1.2~1.5m",
])
def test_ambiguous_and_invalid_requests_never_apply_or_lookup(text):
    intent = interpret(text, active=True)
    assert intent.op == "help" and intent.message
    assert intent.brief is None and not intent.query
