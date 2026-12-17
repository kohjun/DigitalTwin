"""Conversation examples shared by chat, automation and the future tool adapter."""

from unittest.mock import Mock

import pytest
from edt_agent.models.base import AssistantTurn, ModelError, ToolCall
from edt_api import place_intent
from edt_api.place_drafts import PlaceDraft
from edt_api.place_intent import interpret


@pytest.mark.parametrize(("text", "theme"), [
    ("내추럴 우드 스타일로 꾸며줘", "natural"),
    ("모던 미니멀로 바꿔줘", "modern"),
    ("호텔 라운지 스타일 적용해줘", "lounge"),
    ("아트 갤러리", "gallery"),
    ("인테리어 스타일 해제해줘", "none"),
])
def test_style_is_an_indoor_edit_only(text, theme):
    intent = interpret(text, active=True)
    assert (intent.op, intent.interior_style) == ("style", theme)
    assert interpret(text, active=False).op != "style"


def test_style_does_not_intercept_other_commands():
    assert interpret("호텔 라운지 검색해줘", active=True).op == "search"
    assert interpret("모던 미니멀로 바꾸지 마", active=True).op != "style"
    assert interpret("모던 미니멀 대신 내추럴 우드로 꾸며줘", active=True).op != "style"


@pytest.mark.parametrize(("text", "brightness", "temperature"), [
    ("조명 밝기 60%", 60, None),
    ("색온도 3000K", None, 3000),
    ("조명 밝기 80% 색온도 3500K", 80, 3500),
    ("조명 색온도를 3,500K, 밝기는 0퍼센트로 맞춰줘", 0, 3500),
    ("밝기 200%와 색온도 6500켈빈으로 설정해 주세요", 200, 6500),
])
def test_lighting_edit_only_with_an_active_space(text, brightness, temperature):
    intent = interpret(text, active=True)
    assert (intent.op, intent.brightness_pct, intent.temperature_k) == ("lighting", brightness, temperature)
    assert interpret(text).op != "lighting"


@pytest.mark.parametrize("text", [
    "밝기 -1%", "밝기 201%", "조명 밝기 1.5%", "색온도 2199K", "색온도 6501K",
    "밝기 60K", "색온도 4000%", "밝기 60% 밝기 90%", "밝기 99% 색온도 1000K",
])
def test_invalid_lighting_shows_limits_without_applying_a_partial_edit(text):
    intent = interpret(text, active=True)
    assert intent.op == "help"
    assert "0~200%" in intent.message and "2200~6500K" in intent.message


def test_lighting_does_not_intercept_other_commands():
    assert interpret("조명 밝기 60% 검색해줘", active=True).op == "search"
    assert interpret("밝기를 10%로 바꾸지 마", active=True).op != "lighting"
    assert interpret("색온도 3000K 조명 추가해줘", active=True).op != "lighting"


@pytest.mark.parametrize(("text", "query"), [
    ("프레퍼스 다이어트 푸드 성신여대점", "프레퍼스 다이어트 푸드 성신여대점"),
    ("스타벅스 광화문점을 3D로 만들어줘", "스타벅스 광화문점"),
    ("성수 연무장길 12 찾아줘", "성수 연무장길 12"),
    ("부산 해운대구 예시로 25번길 3 검색해줘", "부산 해운대구 예시로 25번길 3"),
    ("37.5665, 126.9780", "37.5665, 126.9780"),
    ("서울숲 검색해줘", "서울숲"),
    ("Find Sample Café", "Sample Café"),
    ("여기를 열어줘 https://maps.app.goo.gl/aZ1?Q=x", "https://maps.app.goo.gl/aZ1?Q=x"),
])
def test_search_without_resolving_or_lowercasing(text, query):
    for active in (False, True):
        result = interpret(text, active)
        assert result.op == "search"
        assert result.query == query


def test_share_preserves_evidence_excludes_instructions():
    share = "[네이버 지도]\n샘플 카페\n서울 중구 예시로 11\nhttps://naver.me/AbCd"
    result = interpret(share + "\n배치 비교해줘", active=True)
    assert result.query == share
    assert result.then == "compare"
    assert interpret(share + " https://naver.me/Q1").op == "help"


@pytest.mark.parametrize(("text", "category", "width", "depth"), [
    ("10x8m 카페 만들어줘", "cafe", 10, 8),
    ("10 × 8m 카페", "cafe", 10, 8),
    ("가로 6.5m 세로 7m 식당", "restaurant", 6.5, 7),
    ("거실", "studio", 10, 8),
    ("음식점", "restaurant", 10, 8),
    ("8인 카페 만들어줘", "cafe", 8, 10),
    ("80x4 스터디카페", "reading", 80, 4),
    ("Create a 7x5m studio", "studio", 7, 5),
])
def test_generate(text, category, width, depth):
    result = interpret(text)
    assert (result.op, result.category, result.width_m, result.depth_m) == ("generate", category, width, depth)
    assert result.name and not result.query


@pytest.mark.parametrize("seats", [4, 8, 16, 48])
def test_capacity_matches_real_cafe_draft(seats):
    result = interpret(f"{seats}인 카페 만들어줘")
    draft = PlaceDraft(**result.model_dump(include={"name", "category", "width_m", "depth_m"}))
    _, layout = draft.generate()
    assert sum(obj.seat_count for obj in layout.objects) == seats


def test_start_and_continue():
    result = interpret("8m x 6m 카페에 테이블 3개 배치해줘")
    assert (result.width_m, result.depth_m, result.then, result.kind, result.count) == (8, 6, "add", "table", 3)
    assert interpret("카페 만들어서 둘러보고 싶어").then == "walk"
    assert interpret("10 × 8m 카페 배치 비교").then == "compare"
    result = interpret("카페 창가에 화분 두 개 놓아줘")
    assert (result.then, result.count, result.kind) == ("add", 2, "plant")
    assert "빈자리" in result.message
    assert interpret("카페에 의자 두 개 추가해줘", active=True).op == "add"
    assert interpret("2번").option == 2


@pytest.mark.parametrize(("text", "category", "then", "kind", "count"), [
    ("10 × 8m 카페에 화분 두 개 놓아줘", "cafe", "add", "plant", 2),
    ("18 × 12m 연회장 배치 비교해 줘", "hall", "compare", None, 1),
    ("8 × 6m 거실에 소파를 추가해 줘", "studio", "add", "sofa", 1),
])
def test_home_suggestions(text, category, then, kind, count):
    result = interpret(text)
    assert (result.op, result.category, result.then, result.kind, result.count) == (
        "generate", category, then, kind, count,
    )


@pytest.mark.parametrize(("text", "expected"), [
    ("의자 한 개 넣어줘", {"op": "add", "kind": "chair"}),
    ("테이블 두 개 추가해줘", {"op": "add", "kind": "table", "count": 2}),
    ("테이블 2개 추가", {"op": "add", "kind": "table", "count": 2}),
    ("add three bookcases", {"op": "add", "kind": "bookcase", "count": 3}),
    ("침대 2대 배치", {"op": "add", "kind": "bed", "count": 2}),
    ("선택한 의자 오른쪽으로 50cm 옮겨줘", {"op": "move", "object_id": "x", "kind": "chair", "dx_m": .5}),
    ("왼쪽으로 40센티 이동", {"op": "move", "dx_m": -.4}),
    ("소파 위로 2m", {"op": "move", "dy_m": 2, "kind": "sofa"}),
    ("move bench down 300mm", {"op": "move", "dy_m": -.3, "kind": "bench"}),
    ("반시계 방향으로 45도 돌려줘", {"op": "rotate", "rotation_deg": 45}),
    ("반 시계 방향으로 45도 돌려줘", {"op": "rotate", "rotation_deg": 45}),
    ("rotate TV clockwise 90 degrees", {"op": "rotate", "kind": "tv", "rotation_deg": -90}),
    ("선택한 가구 삭제", {"op": "remove", "object_id": "x"}),
    ("의자 열두 개 제거", {"op": "remove", "kind": "chair", "count": 12, "object_id": None}),
    ("의자 스물네 개 추가", {"op": "add", "kind": "chair", "count": 24}),
    ("동선을 넓게 바꿔줘", {"op": "arrange", "style": "open"}),
    ("대화하기 좋게 재배치", {"op": "arrange", "style": "social"}),
    ("강의식으로 다시 배치", {"op": "arrange", "style": "rows"}),
    ("다른 배치 제안해줘", {"op": "alternative"}),
    ("세 가지 배치 비교해줘", {"op": "compare"}),
    ("배치 비교", {"op": "compare"}),
    ("두 번째 배치로 바꿔줘", {"op": "select", "option": 2}),
    ("1번 선택", {"op": "select", "option": 1}),
    ("C안 적용", {"op": "select", "option": 3}),
    ("둘러보기 시작해줘", {"op": "walk"}),
    ("둘러보기 종료", {"op": "render"}),
    ("평면도 보여줘", {"op": "top"}),
    ("3D로 보여줘", {"op": "render"}),
    ("실행 취소", {"op": "undo"}),
    ("처음으로", {"op": "reset"}),
    ("처음 배치로 되돌려줘", {"op": "reset"}),
    ("도움말", {"op": "help"}),
])
def test_edit(text, expected):
    result = interpret(text, active=True, selected="x")
    assert result.model_dump().items() >= expected.items()
    assert not result.query and not result.via_model


@pytest.mark.parametrize("text", [
    "80x81 카페", "3x4", "가로 12m", "화분 25개 추가", "0번 선택", "1.5개 추가해줘",
    "의자 둘 다 없애지 마", "의자 모두 삭제", "책장 361도 회전", "의자 오른쪽으로 90m 옮겨줘",
    "의자와 소파 추가", "더 아늑하게 만들어줘", "뭐 하는 거야", "의자를 창가로 옮겨줘",
    "두 번째 의자 삭제", "선택한 의자 제거", "이 사진대로 만들어줘",
])
def test_invalid_or_unrecognized_edit_never_starts_search(text):
    result = interpret(text, active=True)
    assert result.op == "help" and result.message


def test_optional_model_has_only_the_text_and_validates_output(monkeypatch):
    constructor = Mock()
    complete = constructor.return_value.complete
    monkeypatch.setattr(place_intent, "ClaudeModel", constructor)
    monkeypatch.setattr(place_intent, "credentials_available", lambda: False)
    prompt = "조금 더 아늑하게 해줘"

    def ask():
        return interpret(prompt, True, "internal-selection", allow_model=True)

    assert ask().op == "help"
    monkeypatch.setattr(place_intent, "credentials_available", lambda: True)
    assert interpret(prompt, active=True).op == "help"
    assert interpret("의자 추가", True, allow_model=True).op == "add"
    assert interpret("https://naver.me/AbCd", True, allow_model=True).op == "search"
    assert interpret("data:image/png;base64,abcdef", True, allow_model=True).op == "help"
    constructor.assert_not_called()

    def turn(data):
        return AssistantTurn("", [ToolCall("call", "interpret_command", data)], "tool_use", "test", "stub")

    complete.return_value = turn({"op": "arrange", "style": "social"})
    result = ask()
    assert (result.op, result.style, result.via_model) == ("arrange", "social", True)
    assert complete.call_args.args[2] == [{"role": "user", "kind": "user", "text": prompt}]
    for invalid in ({"op": "remove"}, {"op": "add", "count": 999, "kind": "table"},
                    {"op": "add"}, {"op": "walk", "object_id": "forged"}):
        complete.return_value = turn(invalid)
        assert ask().op == "help"
    complete.side_effect = ModelError("offline")
    assert ask().op == "help"
