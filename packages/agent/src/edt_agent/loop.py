"""에이전트 루프: 지시 → 도구 호출 → 명령 초안 검증 → 미리보기 제안 → 근거 검사.

대화는 덧붙이기만 합니다. 검사에 걸리면 자동 안내를 사용자 차례로 덧붙여 한 번 고쳐 쓰게 합니다.
"""

from __future__ import annotations

from dataclasses import dataclass, field

from . import grounding
from .models.base import Model, ModelError, assistant_entry, tool_entry, user_entry
from .tools import TOOLS, ToolFailure, TurnState, Workspace, run_tool, to_text

MAX_MODEL_CALLS = 16
MAX_TOOL_CALLS = 30

SYSTEM_PROMPT = """당신은 행사장 디지털 트윈의 배치 편집 도우미입니다. 사용자의 지시를 편집 명령과 시뮬레이션 요청으로 바꾸고, 결과를 근거와 함께 설명합니다.

변경 규칙
- 배치안은 propose_commands로 검증한 제안으로만 바꿉니다. 제안은 사용자가 미리보기에서 승인해야 적용됩니다. 승인 전에는 "적용했다"고 말하지 마세요.
- 사용자 메시지 앞의 [배치안 리비전 N]이 지난번과 다르면 배치안이 바뀐 것이니 list_objects로 다시 확인합니다. [승인], [거절]으로 시작하는 메시지는 사용자가 제안을 처리한 기록입니다.
- 시설 ID는 list_objects에서 확인하고 지어내지 마세요. 새 시설의 ID는 유형_ai_번호처럼 기존과 겹치지 않게 짓습니다.
- 새 시설은 get_venue_summary의 catalog에 있는 유형과 기본 크기·높이를 씁니다. 사용자가 크기를 말하면 그 크기를 씁니다.
- 좌표는 m 단위이고 x는 동쪽, y는 북쪽입니다. 사각형 시설은 center, size(폭, 깊이), rotation_deg(반시계)로 놓습니다. 시설의 앞면은 회전 전 기준 남쪽(-y)입니다.
- 처리 방식(service)이 있는 시설을 옮기거나 돌리면 접근 지점과 대기열 경로는 그대로 남습니다. 같은 제안에 configure_service를 다시 넣어 맞춥니다(기존 hours, units, 서비스 시간은 list_objects 값을 그대로 씁니다).
- "입구 오른쪽"처럼 위치를 말로 표현하면 resolve_location으로 좌표를 구합니다. 입구 기준 방향은 입구에서 안쪽을 바라본 기준입니다. 후보가 여럿이면 후보마다 선택지를 만들어(최대 3개) 사용자가 고르게 합니다.
- 놓을 자리는 find_free_space로 통로 폭이 유지되는 곳을 고릅니다. resolve_location의 좌표가 막혀 있으면 그 좌표를 near로 넣어 가까운 빈자리를 찾습니다.
- propose_commands 결과에 new_issues가 있거나 blocked가 true면 고쳐서 다시 제안합니다. 출구·비상구로 가는 길을 막는 안은 내지 마세요. 두 번 고쳐도 문제가 남으면 남은 문제를 그대로 알립니다.
- 지시가 모호해 대상을 정할 수 없으면 짐작하지 말고 짧게 되묻거나, 해석마다 선택지를 만듭니다.
- 비상 대피 분석과 법적 수용 인원 판단은 이 도구의 범위가 아닙니다. 요청받으면 그렇다고 답합니다.

시뮬레이션과 결과
- 실행은 propose_simulation으로 요청하고, 사용자가 승인해야 실행됩니다. 결과는 list_batches와 get_results, 비교는 compare_batches로 확인합니다.
- 결과는 반복 실행의 범위(P10–P90)로 전하고 한 값으로 단정하지 마세요. 시뮬레이션 추정이며 대피 및 법적 안전 검증이 아니라는 점을 결과 설명에 밝힙니다.

답변 규칙
- 한국어로 2~5문장, 짧게 씁니다. 무엇을 제안했는지, 남은 문제가 무엇인지 씁니다.
- 답변의 모든 수치는 도구 결과에 있는 값을 그대로 쓰거나 단위만 바꿔(초→분, 비율→%) 씁니다. 도구 결과에 없는 수치를 계산하거나 지어내지 마세요. 답변 뒤에 자동으로 검사합니다.
- 도구 호출은 필요한 만큼만 합니다. 개선안 탐색은 선택지 3개, 고쳐 쓰기 2번까지입니다."""

GROUNDING_NOTE = "[자동 검사] 답변의 다음 수치를 이번 대화의 도구 결과나 사용자 입력에서 찾지 못했습니다: {items}. 도구 결과의 값만 인용하도록 답변을 다시 쓰세요. 필요하면 도구를 다시 부르세요."
REFUSAL_REPLY = "이 요청은 처리하지 못했습니다. 다른 표현으로 다시 지시해 주세요."
BUDGET_REPLY = "도구 호출 예산을 다 써서 여기서 멈췄습니다. 지금까지의 제안을 확인하거나 지시를 나눠서 다시 요청해 주세요."


@dataclass
class TurnResult:
    reply: str
    entries: list[dict]
    state: TurnState
    grounding: grounding.GroundingReport
    trace: list[dict] = field(default_factory=list)
    usage: dict[str, int] = field(default_factory=dict)
    stop: str = "end"


def _add_usage(total: dict[str, int], usage: dict[str, int]) -> None:
    for key, value in usage.items():
        total[key] = total.get(key, 0) + value


def run_turn(model: Model, workspace: Workspace, transcript: list[dict], text: str) -> TurnResult:
    """사용자 지시 하나를 처리합니다. transcript는 고치지 않고, 새로 덧붙일 항목을 entries로 돌려줍니다."""
    entries: list[dict] = [user_entry(text)]
    state = TurnState()
    trace: list[dict] = []
    usage: dict[str, int] = {}
    tool_calls = 0
    regrounded = False
    reply, stop = "", "end"

    for _ in range(MAX_MODEL_CALLS):
        turn = model.complete(SYSTEM_PROMPT, TOOLS, transcript + entries)
        _add_usage(usage, turn.usage)
        entries.append(assistant_entry(turn))
        if turn.tool_calls and turn.stop in ("tool_use", "pause"):
            results = []
            for call in turn.tool_calls:
                tool_calls += 1
                if tool_calls > MAX_TOOL_CALLS:
                    results.append({"call_id": call.id, "content": "도구 호출 예산을 넘었습니다. 지금까지의 결과로 답하세요.", "is_error": True})
                    continue
                try:
                    content, is_error = to_text(run_tool(call.name, call.input, workspace, state)), False
                except ToolFailure as error:
                    content, is_error = str(error), True
                trace.append({"tool": call.name, "ok": not is_error})
                results.append({"call_id": call.id, "content": content, "is_error": is_error})
            entries.append(tool_entry(results))
            continue
        if turn.stop == "pause":
            continue

        stop = turn.stop
        if turn.stop == "refusal":
            reply = turn.text or REFUSAL_REPLY
            break
        reply = turn.text
        report = grounding.check(reply, transcript + entries)
        if report.ok or regrounded or turn.stop != "end":
            break
        regrounded = True
        entries.append(user_entry(GROUNDING_NOTE.format(items=", ".join(report.unsupported)), kind="auto_check"))
    else:
        reply, stop = reply or BUDGET_REPLY, "budget"

    return TurnResult(
        reply=reply,
        entries=entries,
        state=state,
        grounding=grounding.check(reply, transcript + entries),
        trace=trace,
        usage=usage,
        stop=stop,
    )


__all__ = ["SYSTEM_PROMPT", "ModelError", "TurnResult", "run_turn"]
