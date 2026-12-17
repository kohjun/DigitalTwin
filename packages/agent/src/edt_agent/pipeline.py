"""공간 프로젝트 한 판본을 순차 처리하는 로컬 에이전트 실행기."""

import hashlib
import json
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from graphlib import CycleError, TopologicalSorter


class StepBlocked(Exception):
    """사용자가 입력을 보완하면 다시 실행할 수 있는 경우. 메시지는 보고서에 공개된다."""


@dataclass(frozen=True)
class AgentStep:
    key: str
    needs: tuple[str, ...]
    run: Callable[[dict, dict], dict]


def _check_keys(value: object) -> None:
    # json.dumps는 정수 키와 튜플을 조용히 바꾼다. 문서가 달라진 상태로 실행하지 않는다.
    if isinstance(value, dict):
        for key, child in value.items():
            if not isinstance(key, str):
                raise TypeError("JSON 객체의 키는 문자열이어야 합니다.")
            _check_keys(child)
    elif isinstance(value, list):
        for child in value:
            _check_keys(child)
    elif not isinstance(value, (str, int, float, bool, type(None))):
        raise TypeError("JSON에서 지원하지 않는 값입니다.")


def _encode(document: dict) -> bytes:
    try:
        if not isinstance(document, dict):
            raise TypeError("프로젝트와 단계 결과는 JSON 객체여야 합니다.")
        _check_keys(document)
        # 분포의 누적 확률을 순회하는 순서도 재현 조건이다. 지문과 사본에 같은 순서를 쓴다.
        return json.dumps(document, allow_nan=False, ensure_ascii=False, separators=(",", ":")).encode(
            "utf-8"
        )
    except (ValueError, TypeError, RecursionError) as error:
        raise ValueError("유효한 JSON 문서가 아닙니다.") from error


def _ordered(steps: Iterable[AgentStep]) -> list[AgentStep]:
    registered: dict[str, AgentStep] = {}
    for step in steps:
        if not isinstance(step.key, str) or not step.key.strip() or step.key in registered:
            raise ValueError("작업 이름이 비어 있거나 중복됩니다.")
        step.key.encode("utf-8")
        if not isinstance(step.needs, tuple) or not all(isinstance(k, str) for k in step.needs):
            raise ValueError(f"{step.key}의 선행 작업 목록이 잘못되었습니다.")
        if len(set(step.needs)) != len(step.needs) or not callable(step.run):
            raise ValueError(f"{step.key}의 선행 작업이 중복되거나 실행 함수가 없습니다.")
        registered[step.key] = step
    if not registered:
        raise ValueError("실행할 작업이 없습니다.")
    for step in registered.values():
        for key in step.needs:
            if key not in registered:
                raise ValueError(f"{step.key}의 선행 작업 {key}이(가) 없습니다.")
    graph = TopologicalSorter({key: step.needs for key, step in registered.items()})
    try:
        return [registered[key] for key in graph.static_order()]
    except CycleError as error:
        raise ValueError("작업 의존 관계에 순환이 있습니다.") from error


def run_pipeline(steps: Iterable[AgentStep], project: dict) -> dict:
    """모든 의존성을 먼저 검사한다. 한 단계가 실패해도 독립적인 검사는 계속한다.

    신뢰된 로컬 함수만 등록한다. 입력과 출력은 실행마다 JSON 사본으로 격리하며
    외부 자원 접근이나 부작용을 제한하는 프로세스 샌드박스는 제공하지 않는다.
    """
    source = _encode(project)
    results: dict[str, dict] = {}
    outputs: dict[str, bytes] = {}
    for step in _ordered(steps):
        blocked_by = [key for key in step.needs if key not in outputs]
        result = results[step.key] = {
            "needs": list(step.needs),
            "blocked_by": blocked_by,
            "status": "blocked",
            "message": "",
            "output": None,
            "output_sha256": None,
        }
        if blocked_by:
            result["message"] = "선행 작업을 완료해 주세요. " + ", ".join(blocked_by)
            continue

        inputs = {key: json.loads(outputs[key]) for key in step.needs}
        try:
            value = step.run(json.loads(source), inputs)
            encoded = _encode(value)
        except StepBlocked as error:
            result["message"] = str(error).encode("utf-8", "replace").decode() or "입력을 확인해 주세요."
        except Exception as error:  # noqa: BLE001 - 각 콜백의 예외를 격리해 독립 작업은 계속한다.
            # 예외에 담긴 원본 자료나 접근 키가 사용자에게 노출되지 않게 한다.
            result.update(status="failed", message=f"작업 실행에 실패했습니다. ({type(error).__name__})")
        else:
            outputs[step.key] = encoded
            result.update(
                status="done",
                output=json.loads(encoded),
                output_sha256=hashlib.sha256(encoded).hexdigest(),
            )

    statuses = {step["status"] for step in results.values()}
    return {
        "status": "failed" if "failed" in statuses else "blocked" if "blocked" in statuses else "ready",
        "project_sha256": hashlib.sha256(source).hexdigest(),
        "order": list(results),
        "steps": results,
    }
