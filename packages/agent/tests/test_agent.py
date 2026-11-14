"""에이전트 도구·루프·근거 검사 시험. 모델은 정해 둔 응답을 돌려주는 ScriptedModel입니다."""

import json
from pathlib import Path

import pytest
from edt_agent import grounding, spatial
from edt_agent.loop import GROUNDING_NOTE, run_turn
from edt_agent.models.anthropic_model import echo_content, to_messages
from edt_agent.models.scripted import ScriptedModel
from edt_agent.tools import TOOLS, TurnState, run_tool
from edt_agent.workspace import MemoryWorkspace
from edt_domain.layout_report import validate_layout
from edt_domain.schema import DemandPlan, LayoutDoc, VenueGeometry

FIXTURE = Path(__file__).parents[3] / "fixtures" / "venues" / "sample_hall"


@pytest.fixture
def workspace() -> MemoryWorkspace:
    load = lambda name: (FIXTURE / name).read_text(encoding="utf-8")
    return MemoryWorkspace(
        VenueGeometry.model_validate_json(load("venue.json")),
        LayoutDoc.model_validate_json(load("layout.json")),
        DemandPlan.model_validate_json(load("demand.json")),
    )


def booth(object_id: str, center: list[float]) -> dict:
    return {
        "op": "add_object",
        "object": {
            "id": object_id,
            "type": "booth",
            "label": "AI 부스",
            "footprint": {"shape": "rect", "center": center, "size": [3, 2], "rotation_deg": 0},
            "height_m": 2.4,
        },
    }


def test_entrance_right_is_seen_from_the_doorway_looking_in(workspace):
    result = spatial.resolve_location(workspace.venue, workspace.layout, "entrance", "right")
    # 홀 입구는 서쪽 벽(x=0)에 있고 안쪽은 동쪽입니다. 동쪽을 바라보면 오른쪽은 남쪽(y 감소)입니다.
    first = result["candidates"][0]
    assert first["basis"] == "op_main"
    assert first["point"][0] > 0 and first["point"][1] < 7.5
    # 로비 바깥 출입문 후보는 공간 밖이 아니면 함께 나옵니다.
    assert all(c["space_id"] for c in result["candidates"])


def test_object_relations_use_the_front_face(workspace):
    right = spatial.resolve_location(workspace.venue, workspace.layout, "booth_a", "right")["candidates"][0]
    front = spatial.resolve_location(workspace.venue, workspace.layout, "booth_a", "front")["candidates"][0]
    assert right["point"][0] > 4.5 + 1.5
    assert front["point"][1] < 4.0 - 1.0


def test_unknown_reference_is_an_error_not_a_guess(workspace):
    assert "error" in spatial.resolve_location(workspace.venue, workspace.layout, "nowhere", "right")


def test_free_space_candidates_keep_the_layout_valid(workspace):
    found = spatial.find_free_space(workspace.venue, workspace.layout, (3, 2), near=(15, 8))
    assert len(found["candidates"]) >= 2
    before = {(i.code, i.ref) for i in validate_layout(workspace.venue, workspace.layout).issues}
    for candidate in found["candidates"]:
        doc = workspace.layout.model_copy(update={"objects": [*workspace.layout.objects, LayoutDoc.model_validate({"schema_version": "1.0", "objects": [booth("x", candidate["center"])["object"]]}).objects[0]]})
        report = validate_layout(workspace.venue, doc)
        assert not report.blocked
        assert {(i.code, i.ref) for i in report.issues} - before == set()


def test_propose_commands_reports_new_errors_and_keeps_valid_options(workspace):
    state = TurnState()
    result = run_tool(
        "propose_commands",
        {"summary": "부스 추가", "options": [{"label": "빈자리", "commands": [booth("booth_ai_1", [13, 8])]}, {"label": "출구 앞", "commands": [booth("booth_ai_1", [19, 7])]}]},
        workspace,
        state,
    )
    good, bad = result["options"]
    assert good["ok"] and good["changes"]["added"] == ["booth_ai_1"]
    assert not bad["ok"] and any(i["code"] == "L-06" for i in bad["new_issues"])
    assert [o["ok"] for o in state.options] == [True, False]


def test_propose_commands_rejects_undo_and_unknown_ops(workspace):
    state = TurnState()
    with pytest.raises(Exception, match="입력 형식 오류"):
        run_tool("propose_commands", {"summary": "되돌리기", "options": [{"label": "x", "commands": [{"op": "restore_revision", "number": 0}]}]}, workspace, state)
    assert not state.has_proposal


def test_command_errors_are_reported_per_option(workspace):
    state = TurnState()
    result = run_tool("propose_commands", {"summary": "이동", "options": [{"label": "없는 시설", "commands": [{"op": "move_object", "id": "ghost", "center": [1, 1]}]}]}, workspace, state)
    assert result["options"][0]["ok"] is False and "ghost" in result["options"][0]["error"]
    assert result["shown_to_user"] is False and not state.has_proposal


def test_tool_schemas_are_plain_json_and_named_uniquely():
    names = [t.name for t in TOOLS]
    assert len(names) == len(set(names))
    for tool in TOOLS:
        json.dumps(tool.input_schema)
        assert tool.input_schema["type"] == "object"


def test_grounding_accepts_quoted_and_converted_values():
    transcript = [
        {"role": "user", "kind": "user", "text": "부스 2개 추가"},
        {"role": "tool", "results": [{"call_id": "a", "content": json.dumps({"wait_mean_s": {"mean": 210.0, "p10": 150, "p90": 290}, "utilization": 0.834}), "is_error": False}]},
    ]
    assert grounding.check("평균 대기는 3.5분(P10–P90 150–290초)이고 이용률은 83%입니다.", transcript).ok
    report = grounding.check("대기가 12분 줄어듭니다.", transcript)
    assert not report.ok and report.unsupported == ["12"]


def test_grounding_ignores_ids_and_small_ordinals():
    assert grounding.check("booth_a와 reception_1 중 2번째 안을 고르세요. P90 기준입니다.", []).ok


def test_automatic_check_notes_are_not_evidence():
    transcript = [{"role": "user", "kind": "auto_check", "text": GROUNDING_NOTE.format(items="42")}]
    assert not grounding.check("42명이 기다립니다", transcript).ok


def test_turn_runs_tools_and_keeps_the_last_valid_proposal(workspace):
    model = ScriptedModel(
        [
            [("list_objects", {})],
            [("find_free_space", {"size": [3, 2], "near": [15, 8]})],
            lambda transcript: [("propose_commands", {"summary": "부스 추가", "options": [{"label": "빈자리", "commands": [booth("booth_ai_1", json.loads(transcript[-1]["results"][0]["content"])["candidates"][0]["center"])]}]})],
            "통로 폭을 지키는 빈자리에 부스를 추가하는 안을 만들었습니다. 승인하면 적용됩니다.",
        ]
    )
    result = run_turn(model, workspace, [], "빈 곳에 부스 하나 추가해줘")
    assert [t["tool"] for t in result.trace] == ["list_objects", "find_free_space", "propose_commands"]
    assert result.state.options and result.state.options[0]["ok"]
    assert result.grounding.ok and result.stop == "end"
    # 대화는 사용자, (assistant, tool) x3, assistant 순서로 덧붙습니다.
    assert [e["role"] for e in result.entries] == ["user", "assistant", "tool", "assistant", "tool", "assistant", "tool", "assistant"]


def test_ungrounded_reply_gets_one_rewrite(workspace):
    model = ScriptedModel([[("run_precheck", {})], "대기는 17분입니다.", "사전 분석 결과를 확인했습니다. 수치는 결과 표를 보세요."])
    result = run_turn(model, workspace, [], "대기 얼마나 돼?")
    kinds = [e.get("kind") for e in result.entries if e["role"] == "user"]
    assert kinds == ["user", "auto_check"]
    assert result.grounding.ok and model.calls == 3


def test_reply_that_stays_ungrounded_is_flagged(workspace):
    model = ScriptedModel(["대기는 17분입니다.", "그래도 17분입니다."])
    result = run_turn(model, workspace, [], "대기 얼마나 돼?")
    assert not result.grounding.ok and result.grounding.unsupported == ["17"]


def test_tool_errors_go_back_to_the_model(workspace):
    model = ScriptedModel([[("find_free_space", {"size": [0, 2]})], "크기를 다시 알려 주세요."])
    result = run_turn(model, workspace, [], "부스 추가")
    tool_results = next(e for e in result.entries if e["role"] == "tool")["results"]
    assert tool_results[0]["is_error"] and not result.trace[0]["ok"]


def test_memory_workspace_cannot_simulate(workspace):
    model = ScriptedModel([[("propose_simulation", {"run_count": 5})], "실행할 수 없는 환경입니다."])
    result = run_turn(model, workspace, [], "시뮬레이션 돌려줘")
    assert result.state.simulate is None


def test_claude_history_replays_raw_content_and_tool_results():
    transcript = [
        {"role": "user", "kind": "user", "text": "안녕"},
        {"role": "assistant", "text": "", "tool_calls": [{"id": "t1", "name": "list_objects", "input": {}}], "provider": "anthropic", "raw": [{"type": "thinking", "thinking": "", "signature": "s"}, {"type": "tool_use", "id": "t1", "name": "list_objects", "input": {}}]},
        {"role": "tool", "results": [{"call_id": "t1", "content": "{}", "is_error": False}]},
    ]
    messages = to_messages(transcript)
    assert messages[1]["content"][0]["type"] == "thinking"
    assert messages[2]["content"][0] == {"type": "tool_result", "tool_use_id": "t1", "content": "{}", "is_error": False}


def test_fallback_echo_drops_reasoning_before_the_switch():
    blocks = [
        {"type": "thinking", "thinking": "", "signature": "a"},
        {"type": "text", "text": "부분"},
        {"type": "fallback", "from": {"model": "x"}, "to": {"model": "y"}},
        {"type": "thinking", "thinking": "", "signature": "b"},
        {"type": "tool_use", "id": "t", "name": "list_objects", "input": {}},
    ]
    assert [b["type"] for b in echo_content(blocks)] == ["text", "fallback", "thinking", "tool_use"]
