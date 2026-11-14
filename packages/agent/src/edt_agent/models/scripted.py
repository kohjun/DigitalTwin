"""정해 둔 응답을 차례로 돌려주는 모델. API 키 없이 루프와 도구 연결을 시험합니다."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass

from .base import AssistantTurn, ToolCall, ToolSpec

# 한 단계: 최종 답 문자열, 도구 호출 목록, 또는 대화를 보고 단계를 만드는 함수
Step = str | list[tuple[str, dict]] | Callable[[list[dict]], "str | list[tuple[str, dict]]"]


@dataclass
class ScriptedModel:
    steps: list[Step]
    provider: str = "scripted"
    name: str = "scripted"

    def __post_init__(self) -> None:
        self.calls = 0
        self.seen: list[list[dict]] = []

    def complete(self, system: str, tools: list[ToolSpec], transcript: list[dict]) -> AssistantTurn:
        self.seen.append(list(transcript))
        if self.calls >= len(self.steps):
            return AssistantTurn(text="", tool_calls=[], stop="end", provider=self.provider, model=self.name)
        step = self.steps[self.calls]
        self.calls += 1
        if callable(step):
            step = step(transcript)
        if isinstance(step, str):
            return AssistantTurn(text=step, tool_calls=[], stop="end", provider=self.provider, model=self.name)
        calls = [ToolCall(id=f"call_{self.calls}_{i}", name=name, input=args) for i, (name, args) in enumerate(step)]
        return AssistantTurn(text="", tool_calls=calls, stop="tool_use", provider=self.provider, model=self.name)
