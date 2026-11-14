"""공급자에 묶이지 않는 대화 형식과 모델 인터페이스 (docs/02-architecture.md 10절).

대화는 덧붙이기만 합니다. 앞선 턴을 고치거나 지우지 않아야 Claude의 사고 블록과 프롬프트 캐시가 유지됩니다.
공급자별 원본 응답은 assistant 항목의 raw에 그대로 보관하고, 같은 공급자에게 다시 보낼 때 그대로 씁니다.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Literal, Protocol


@dataclass(frozen=True)
class ToolSpec:
    name: str
    description: str
    input_schema: dict[str, Any]


@dataclass(frozen=True)
class ToolCall:
    id: str
    name: str
    input: dict[str, Any]


StopReason = Literal["tool_use", "end", "refusal", "max_tokens", "pause"]


@dataclass(frozen=True)
class AssistantTurn:
    text: str
    tool_calls: list[ToolCall]
    stop: StopReason
    provider: str
    model: str
    raw: Any = None
    usage: dict[str, int] = field(default_factory=dict)


class ModelError(Exception):
    """모델 호출 실패. retryable이면 잠시 뒤 다시 시도해도 됩니다."""

    def __init__(self, message: str, retryable: bool = False):
        super().__init__(message)
        self.message = message
        self.retryable = retryable


def user_entry(text: str, kind: str = "user") -> dict:
    """kind가 user가 아니면 자동으로 붙인 안내입니다(화면에는 숨깁니다)."""
    return {"role": "user", "kind": kind, "text": text}


def assistant_entry(turn: AssistantTurn) -> dict:
    return {
        "role": "assistant",
        "text": turn.text,
        "tool_calls": [{"id": c.id, "name": c.name, "input": c.input} for c in turn.tool_calls],
        "stop": turn.stop,
        "provider": turn.provider,
        "model": turn.model,
        "raw": turn.raw,
    }


def tool_entry(results: list[dict]) -> dict:
    """results: [{"call_id", "content"(str), "is_error"}]"""
    return {"role": "tool", "results": results}


class Model(Protocol):
    provider: str
    name: str

    def complete(self, system: str, tools: list[ToolSpec], transcript: list[dict]) -> AssistantTurn: ...
