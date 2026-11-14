"""골든 평가 실행기. 실제 모델을 부르므로 API 비용이 듭니다.

    uv run edt-agent-eval --limit 3          # 앞의 3개만
    uv run edt-agent-eval --cases add-02,ask-01
    uv run edt-agent-eval --model claude-sonnet-5-5 --effort medium
"""

from __future__ import annotations

import argparse
import json
import sys
from dataclasses import asdict
from datetime import datetime
from pathlib import Path

from ..models.anthropic_model import DEFAULT_EFFORT, DEFAULT_MODEL, ClaudeModel, credentials_available
from ..models.base import ModelError
from .score import REPO, load_cases, load_fixture, run_case

TARGET_PASS_RATE = 0.9
# 1M 토큰당 달러(입력, 출력, 캐시 읽기, 캐시 쓰기). 표에 없는 모델은 비용을 계산하지 않습니다.
PRICES = {
    "claude-opus-5-5": (4.0, 20.0, 0.20, 5.0),
    "claude-sonnet-5-5": (2.0, 10.0, 0.10, 2.5),
    "claude-haiku-5-5": (0.10, 0.50, 0.01, 0.125),
}


def _cost(model: str, usage: dict[str, int]) -> float | None:
    price = PRICES.get(model)
    if price is None:
        return None
    keys = ("input_tokens", "output_tokens", "cache_read_input_tokens", "cache_creation_input_tokens")
    return sum(usage.get(k, 0) * p for k, p in zip(keys, price, strict=True)) / 1_000_000


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="AI 에이전트 골든 지시문 평가")
    parser.add_argument("--model", default=DEFAULT_MODEL)
    parser.add_argument("--effort", default=DEFAULT_EFFORT, choices=["low", "medium", "high", "xhigh", "max"])
    parser.add_argument("--cases", help="쉼표로 구분한 사례 ID")
    parser.add_argument("--limit", type=int)
    parser.add_argument("--out", type=Path, default=REPO / "var" / "agent-eval")
    args = parser.parse_args(argv)

    if not credentials_available():
        print("Claude API 자격 증명이 없습니다. ANTHROPIC_API_KEY를 설정하거나 `ant auth login`을 실행하세요.", file=sys.stderr)
        return 2
    data = load_cases()
    cases = data["cases"]
    if args.cases:
        wanted = set(args.cases.split(","))
        cases = [c for c in cases if c["id"] in wanted]
    if args.limit:
        cases = cases[: args.limit]
    fixture = load_fixture(data["fixture"])

    results = []
    for case in cases:
        try:
            result = run_case(lambda: ClaudeModel(name=args.model, effort=args.effort), case, fixture)
        except ModelError as error:
            print(f"모델 호출 실패로 중단합니다: {error.message}", file=sys.stderr)
            break
        results.append(result)
        mark = "통과" if result.passed else "실패"
        detail = result.error or "; ".join([*result.problems, *(f"{c['kind']}: {c['detail']}" for c in result.checks if not c["ok"])])
        grounded = "" if result.grounded else " [근거 없는 수치]"
        print(f"{mark}  {case['id']:<9} {detail}{grounded}")

    if not results:
        return 2
    passed = sum(r.passed for r in results)
    usage: dict[str, int] = {}
    for r in results:
        for key, value in r.usage.items():
            usage[key] = usage.get(key, 0) + value
    cost = _cost(args.model, usage)
    rate = passed / len(results)
    print(f"\n통과 {passed}/{len(results)} ({rate:.0%}), 목표 {TARGET_PASS_RATE:.0%}")
    print(f"검증기 통과 {sum(r.valid for r in results)}/{len(results)}, 수치 근거 통과 {sum(r.grounded for r in results)}/{len(results)}")
    print(f"토큰 {usage}" + (f", 약 ${cost:.2f}" if cost is not None else ""))

    args.out.mkdir(parents=True, exist_ok=True)
    path = args.out / f"{datetime.now():%Y%m%d-%H%M%S}-{args.model}.json"
    report = {
        "model": args.model,
        "effort": args.effort,
        "passed": passed,
        "total": len(results),
        "pass_rate": rate,
        "usage": usage,
        "cost_usd": cost,
        "results": [asdict(r) for r in results],
    }
    path.write_text(json.dumps(report, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"리포트: {path}")
    return 0 if rate >= TARGET_PASS_RATE and len(results) == len(data["cases"]) else 1


if __name__ == "__main__":
    raise SystemExit(main())
