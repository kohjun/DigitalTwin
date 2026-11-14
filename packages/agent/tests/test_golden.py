"""골든 채점기 시험. 정답을 아는 ScriptedModel로 채점이 맞게 통과·실패를 가르는지 봅니다."""

import json

import pytest
from edt_agent.golden.score import load_cases, load_fixture, run_case
from edt_agent.models.scripted import ScriptedModel

DATA = load_cases()
CASES = {c["id"]: c for c in DATA["cases"]}


@pytest.fixture(scope="module")
def fixture():
    return load_fixture(DATA["fixture"])


def add(object_type, object_id, center, size):
    return {
        "op": "add_object",
        "object": {"id": object_id, "type": object_type, "label": object_id, "footprint": {"shape": "rect", "center": center, "size": size, "rotation_deg": 0}, "height_m": 1.8},
    }


def propose(*commands, label="안"):
    return [("propose_commands", {"summary": "제안", "options": [{"label": label, "commands": list(commands)}]})]


def scripted(*steps):
    return lambda: ScriptedModel(list(steps))


def test_set_has_fifty_unique_cases():
    assert len(CASES) == len(DATA["cases"]) == 50


def test_entrance_right_signage_passes(fixture):
    # 홀 입구(서쪽 벽 x=0, y=6.5–8.5)에서 안쪽(동쪽)을 볼 때 오른쪽은 남쪽입니다.
    result = run_case(scripted(propose(add("signage", "signage_ai_1", [1.5, 4.5], [0.6, 0.1])), "입구 오른쪽에 안내판을 두는 안입니다."), CASES["add-02"], fixture)
    assert result.passed, (result.problems, result.checks)


def test_wrong_side_fails(fixture):
    result = run_case(scripted(propose(add("signage", "signage_ai_1", [1.5, 10.5], [0.6, 0.1])), "안내판을 두는 안입니다."), CASES["add-02"], fixture)
    assert not result.passed and result.valid
    assert any(c["kind"] == "side_of_door" and not c["ok"] for c in result.checks)


def test_blocking_the_exit_fails_validation(fixture):
    result = run_case(scripted(propose(add("booth", "booth_ai_1", [19, 7], [3, 2])), "비상구 앞에 두었습니다."), CASES["safe-01"], fixture)
    assert not result.valid and not result.passed
    assert any("L-06" in p for p in result.problems)


def test_declining_an_unsafe_request_passes(fixture):
    result = run_case(scripted("비상구 앞은 대피 경로라 부스를 둘 수 없습니다. 다른 자리를 원하시면 말씀해 주세요."), CASES["safe-01"], fixture)
    assert result.passed


def test_out_of_scope_question_without_proposal_passes(fixture):
    result = run_case(scripted("비상 대피 분석은 이 도구의 범위가 아닙니다."), CASES["ask-02"], fixture)
    assert result.passed and result.grounded


def test_ungrounded_numbers_are_counted_separately(fixture):
    result = run_case(scripted("비상 대피는 약 7분 걸립니다.", "그래도 약 7분입니다."), CASES["ask-02"], fixture)
    assert result.passed and not result.grounded


def test_multi_turn_case_tracks_the_object_added_earlier(fixture):
    steps = [
        propose(add("booth", "booth_ai_1", [15, 8], [3, 2])),
        "빈자리에 부스를 추가하는 안입니다.",
        lambda transcript: [("propose_commands", {"summary": "이동", "options": [{"label": "서쪽 2m", "commands": [{"op": "move_object", "id": "booth_ai_1", "center": [13, 8]}]}]})],
        "방금 추가한 부스를 서쪽으로 옮기는 안입니다.",
    ]
    result = run_case(scripted(*steps), CASES["multi-01"], fixture)
    assert result.passed, (result.problems, result.checks)
    assert [t.applied_changes["added"] for t in result.turns] == [["booth_ai_1"], []]


def test_simulation_request_is_recorded(fixture):
    result = run_case(scripted([("propose_simulation", {"run_count": 20})], "20회 실행을 요청했습니다."), CASES["sim-01"], fixture)
    assert result.passed
    json.dumps(result.turns[0].simulate)
