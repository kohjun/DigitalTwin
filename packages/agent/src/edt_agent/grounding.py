"""수치 근거 검사 (docs/02-architecture.md 10절). 답변의 수치는 도구 결과나 사용자 입력에 있는 값만 허용합니다.

허용하는 변환: 반올림(소수 0–2자리), 초를 분·시간으로, 비율을 백분율로, 부호 반전.
0–3의 정수는 순서·개수 표현으로 보고 검사하지 않습니다.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass, field

# 앞뒤가 영문자·숫자·밑줄이면 ID나 지표 이름(P90, booth_2)의 일부라서 수치로 보지 않습니다.
NUMBER = re.compile(r"(?<![A-Za-z0-9_.])-?\d{1,3}(?:,\d{3})+(?:\.\d+)?(?![\d_])|(?<![A-Za-z0-9_.])-?\d+(?:\.\d+)?(?![\d_])")
CLOCK = re.compile(r"\b([01]?\d|2[0-3]):([0-5]\d)\b")
EXEMPT_INTEGERS = {0, 1, 2, 3}


@dataclass(frozen=True)
class GroundingReport:
    ok: bool
    checked: int
    unsupported: list[str] = field(default_factory=list)


def _numbers_in(value: object, out: set[float]) -> None:
    if isinstance(value, bool) or value is None:
        return
    if isinstance(value, int | float):
        out.add(float(value))
    elif isinstance(value, str):
        for match in NUMBER.finditer(CLOCK.sub(" ", value)):
            out.add(float(match.group().replace(",", "")))
    elif isinstance(value, dict):
        for item in value.values():
            _numbers_in(item, out)
    elif isinstance(value, list | tuple):
        for item in value:
            _numbers_in(item, out)


def _variants(value: float) -> set[float]:
    found = set()
    for base in (value, value / 60, value / 3600, value * 100):
        for digits in (0, 1, 2):
            rounded = round(base, digits)
            found.add(rounded)
            found.add(-rounded)
    return found


def allowed_values(transcript: list[dict]) -> tuple[set[float], set[str]]:
    """대화의 도구 결과와 사용자 입력에서 인용 가능한 수치와 시각을 모읍니다."""
    raw: set[float] = set()
    clocks: set[str] = set()
    for entry in transcript:
        texts: list[str] = []
        if entry["role"] == "user":
            # 자동 검사 안내에는 걸린 수치가 들어 있으므로 근거로 쓰지 않습니다.
            if entry.get("kind", "user") == "user":
                texts.append(entry["text"])
        elif entry["role"] == "tool":
            texts.extend(r["content"] for r in entry["results"])
        elif entry["role"] == "assistant":
            for call in entry["tool_calls"]:
                _numbers_in(call["input"], raw)
        for text in texts:
            clocks.update(f"{int(h):02d}:{m}" for h, m in CLOCK.findall(text))
            try:
                _numbers_in(json.loads(text), raw)
            except (ValueError, TypeError):
                _numbers_in(text, raw)
    values: set[float] = set()
    for value in raw:
        values |= _variants(value)
    return values, clocks


def check(reply: str, transcript: list[dict]) -> GroundingReport:
    values, clocks = allowed_values(transcript)
    unsupported: list[str] = []
    checked = 0
    for h, m in CLOCK.findall(reply):
        checked += 1
        if f"{int(h):02d}:{m}" not in clocks:
            unsupported.append(f"{h}:{m}")
    for match in NUMBER.finditer(CLOCK.sub(" ", reply)):
        token = match.group()
        number = float(token.replace(",", ""))
        if number.is_integer() and abs(number) in EXEMPT_INTEGERS:
            continue
        checked += 1
        digits = len(token.split(".")[1]) if "." in token else 0
        if round(number, digits) not in values and round(abs(number), digits) not in values:
            unsupported.append(token)
    return GroundingReport(ok=not unsupported, checked=checked, unsupported=sorted(set(unsupported), key=unsupported.index))
