"""Claude 연결부. 공급자 형식 변환은 이 파일에만 둡니다."""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any

import anthropic

from .base import AssistantTurn, ModelError, ToolCall, ToolSpec

DEFAULT_MODEL = "claude-opus-5-5"
DEFAULT_EFFORT = "high"
MAX_TOKENS = 16000
# 안전 분류기가 거절하면 같은 요청을 서버가 거절 유형에 맞는 다른 모델로 다시 실행합니다.
FALLBACK_BETA = "server-side-fallback-2026-07-01"
STOP = {"tool_use": "tool_use", "end_turn": "end", "refusal": "refusal", "max_tokens": "max_tokens", "pause_turn": "pause"}
MODEL_INTERNAL = {"thinking", "redacted_thinking", "tool_use"}


def credentials_available() -> bool:
    """SDK가 찾는 자격 증명(환경 변수 또는 `ant auth login` 프로필)이 있는지 봅니다. 값은 읽지 않습니다."""
    if os.environ.get("ANTHROPIC_API_KEY") or os.environ.get("ANTHROPIC_AUTH_TOKEN") or os.environ.get("ANTHROPIC_PROFILE"):
        return True
    config = Path(os.environ.get("XDG_CONFIG_HOME", Path.home() / ".config")) / "anthropic"
    return config.is_dir() and any(config.iterdir())


def echo_content(blocks: list[dict]) -> list[dict]:
    """다시 보낼 assistant 내용. 응답 도중 다른 모델로 넘어갔으면 마지막 fallback 블록 앞의 사고·도구 호출은 뺍니다."""
    last = max((i for i, b in enumerate(blocks) if b.get("type") == "fallback"), default=-1)
    return [b for i, b in enumerate(blocks) if i > last or b.get("type") not in MODEL_INTERNAL]


def to_messages(transcript: list[dict]) -> list[dict]:
    messages: list[dict] = []
    for entry in transcript:
        match entry["role"]:
            case "user":
                messages.append({"role": "user", "content": entry["text"]})
            case "assistant":
                if entry.get("provider") == "anthropic" and entry.get("raw") is not None:
                    content = entry["raw"]
                else:
                    content = ([{"type": "text", "text": entry["text"]}] if entry["text"] else []) + [
                        {"type": "tool_use", "id": c["id"], "name": c["name"], "input": c["input"]} for c in entry["tool_calls"]
                    ]
                messages.append({"role": "assistant", "content": content})
            case "tool":
                messages.append(
                    {
                        "role": "user",
                        "content": [
                            {"type": "tool_result", "tool_use_id": r["call_id"], "content": r["content"], "is_error": r["is_error"]}
                            for r in entry["results"]
                        ],
                    }
                )
    return messages


class ClaudeModel:
    provider = "anthropic"

    def __init__(self, name: str = DEFAULT_MODEL, effort: str = DEFAULT_EFFORT, client: Any = None):
        self.name = name
        self.effort = effort
        self.client = client or anthropic.Anthropic()

    def complete(self, system: str, tools: list[ToolSpec], transcript: list[dict]) -> AssistantTurn:
        try:
            response = self.client.beta.messages.create(
                model=self.name,
                max_tokens=MAX_TOKENS,
                system=[{"type": "text", "text": system}],
                tools=[{"name": t.name, "description": t.description, "input_schema": t.input_schema} for t in tools],
                messages=to_messages(transcript),
                thinking={"type": "adaptive"},
                output_config={"effort": self.effort},
                cache_control={"type": "ephemeral"},
                betas=[FALLBACK_BETA],
                fallbacks="default",
            )
        except anthropic.AuthenticationError as error:
            raise ModelError("Claude API 자격 증명이 올바르지 않습니다") from error
        except anthropic.PermissionDeniedError as error:
            raise ModelError("Claude API 키에 이 모델 권한이 없습니다") from error
        except anthropic.BadRequestError as error:
            raise ModelError(f"Claude API 요청 오류: {error.message}") from error
        except anthropic.RateLimitError as error:
            raise ModelError("Claude API 사용량 한도에 걸렸습니다. 잠시 뒤 다시 시도하세요", retryable=True) from error
        except anthropic.APIStatusError as error:
            raise ModelError(f"Claude API 오류 ({error.status_code})", retryable=error.status_code >= 500) from error
        except anthropic.APIConnectionError as error:
            raise ModelError("Claude API에 연결하지 못했습니다", retryable=True) from error

        raw = echo_content([block.to_dict() for block in response.content])
        text = "\n".join(b["text"] for b in raw if b.get("type") == "text").strip()
        calls = [ToolCall(id=b["id"], name=b["name"], input=b.get("input") or {}) for b in raw if b.get("type") == "tool_use"]
        usage = response.usage
        return AssistantTurn(
            text=text,
            tool_calls=calls,
            stop=STOP.get(response.stop_reason or "", "end"),
            provider=self.provider,
            model=response.model,
            raw=raw,
            usage={
                "input_tokens": usage.input_tokens or 0,
                "output_tokens": usage.output_tokens or 0,
                "cache_read_input_tokens": usage.cache_read_input_tokens or 0,
                "cache_creation_input_tokens": usage.cache_creation_input_tokens or 0,
            },
        )
