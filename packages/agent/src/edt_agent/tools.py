"""에이전트 도구. 정의는 JSON 스키마로만 쓰고 공급자 형식은 models/ 연결부가 바꿉니다.

변경은 propose_commands로 검증만 하고, 적용은 사용자가 미리보기에서 승인할 때 API가 합니다.
모델에게 적용 도구는 주지 않습니다.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Annotated, Any, Protocol

from edt_domain.commands import (
    AddObject,
    AddZone,
    AssignStaff,
    ClearService,
    CommandError,
    ConfigureService,
    DeleteObject,
    DeleteZone,
    MoveObject,
    RemoveStaff,
    ResizeObject,
    RotateObject,
    SetDoorState,
    SetMinAisle,
    SetQueuePath,
    UpdateObject,
    UpdateService,
    UpdateZone,
)
from edt_domain.schema import LayoutDoc, VenueGeometry
from pydantic import BaseModel, Field, TypeAdapter, ValidationError

from . import spatial
from .models.base import ToolSpec

# 실행 취소(restore_revision)는 사람이 하는 일이라 뺍니다.
AgentCommand = Annotated[
    AddObject
    | MoveObject
    | RotateObject
    | ResizeObject
    | UpdateObject
    | DeleteObject
    | UpdateService
    | SetQueuePath
    | AssignStaff
    | SetDoorState
    | SetMinAisle
    | ConfigureService
    | ClearService
    | RemoveStaff
    | AddZone
    | UpdateZone
    | DeleteZone,
    Field(discriminator="op"),
]
MAX_OPTIONS = 3
MAX_COMMANDS = 30
MAX_RUNS = 50


class ProposalOption(BaseModel):
    label: str = Field(min_length=1, max_length=80)
    commands: list[AgentCommand] = Field(min_length=1, max_length=MAX_COMMANDS)


class ProposeInput(BaseModel):
    summary: str = Field(min_length=1, max_length=300)
    options: list[ProposalOption] = Field(min_length=1, max_length=MAX_OPTIONS)


@dataclass
class WorkspaceContext:
    venue: VenueGeometry
    layout: LayoutDoc
    revision: int
    event: dict
    demand_summary: dict


class Workspace(Protocol):
    """도구가 읽는 현재 상태. API는 DB로, 평가와 시험은 메모리로 구현합니다."""

    def context(self) -> WorkspaceContext: ...
    def precheck(self) -> dict: ...
    def list_batches(self) -> list[dict]: ...
    def batch_results(self, batch_id: str) -> dict: ...
    def compare(self, batch_a: str, batch_b: str) -> dict: ...
    def can_simulate(self) -> str | None:
        """실행할 수 없으면 이유를 돌려줍니다."""
        ...


@dataclass
class TurnState:
    """한 턴 동안 모은 제안. 마지막으로 검증에 통과한 것만 사용자에게 보입니다."""

    options: list[dict] = field(default_factory=list)
    summary: str | None = None
    base_revision: int | None = None
    simulate: dict | None = None

    @property
    def has_proposal(self) -> bool:
        return bool(self.options) or self.simulate is not None


def _command_schema() -> tuple[dict, dict]:
    schema = TypeAdapter(list[AgentCommand]).json_schema(ref_template="#/$defs/{model}")
    return schema["items"], schema.get("$defs", {})


_ITEMS, _DEFS = _command_schema()
POINT = {"type": "array", "items": {"type": "number"}, "minItems": 2, "maxItems": 2}

TOOLS: list[ToolSpec] = [
    ToolSpec(
        "get_venue_summary",
        "공간 구조, 문(역할·안쪽 방향·안쪽을 볼 때의 오른쪽), 기둥, 고정 시설, 금지 구역, 최소 통로 폭, 시설 카탈로그(기본 크기), 행사 정보와 수요 요약을 돌려줍니다. 대화 처음에 한 번 부르세요.",
        {"type": "object", "properties": {}, "additionalProperties": False},
    ),
    ToolSpec(
        "list_objects",
        "현재 배치안의 시설물(ID, 유형, 이름, 중심, 크기, 회전, 범위, 처리 방식), 혼잡 구역, 문 상태, 최소 통로 폭을 돌려줍니다. 시설 ID는 반드시 여기서 확인하세요.",
        {"type": "object", "properties": {}, "additionalProperties": False},
    ),
    ToolSpec(
        "resolve_location",
        "'입구 오른쪽', '무대 앞' 같은 위치 표현을 좌표 후보로 바꿉니다. 문 기준은 문에서 공간 안쪽을 바라본 방향, 시설 기준은 시설 앞면에서 시설을 바라본 방향입니다. "
        "ref는 문 ID, 역할(entrance, main_entrance, exit, emergency_exit), 시설 ID, 구역 ID, 공간 ID, center 중 하나입니다.",
        {
            "type": "object",
            "properties": {
                "ref": {"type": "string"},
                "relation": {"type": "string", "enum": list(spatial.RELATIONS)},
                "distance_m": {"type": "number", "minimum": 0, "description": "기준에서 떨어진 거리. 없으면 기본값"},
            },
            "required": ["ref", "relation"],
            "additionalProperties": False,
        },
    ),
    ToolSpec(
        "find_free_space",
        "주어진 크기의 시설을 놓아도 새 배치 오류와 통로 폭 경고가 생기지 않는 중심 좌표 후보를 찾습니다. near를 주면 가까운 순서입니다.",
        {
            "type": "object",
            "properties": {
                "size": {**POINT, "description": "[폭, 깊이] m"},
                "rotation_deg": {"type": "number"},
                "near": {**POINT, "description": "가까울수록 좋은 기준 좌표"},
                "within": {"type": "string", "description": "이 구역이나 공간 안에서만 찾습니다"},
                "clearance_m": {"type": "number", "minimum": 0, "description": "주변 여유 폭. 없으면 최소 통로 폭"},
                "blocks_walking": {"type": "boolean", "description": "사람이 지나갈 수 없는 시설인지. 기본 true"},
            },
            "required": ["size"],
            "additionalProperties": False,
        },
    ),
    ToolSpec(
        "propose_commands",
        "편집 명령 초안을 저장하지 않고 검증합니다(dry_run). 선택지는 최대 3개이고 각 선택지는 현재 배치안에 독립적으로 적용됩니다. "
        "결과의 new_issues가 비어 있고 blocked가 false여야 좋은 안입니다. 문제가 있으면 고쳐서 다시 부르세요. "
        "마지막으로 부른 결과가 사용자에게 미리보기로 보이고, 사용자가 승인해야 적용됩니다.",
        {
            "type": "object",
            "properties": {
                "summary": {"type": "string", "description": "이 제안이 하는 일을 한 문장으로"},
                "options": {
                    "type": "array",
                    "minItems": 1,
                    "maxItems": MAX_OPTIONS,
                    "items": {
                        "type": "object",
                        "properties": {
                            "label": {"type": "string", "description": "선택지 이름. 예: 입구 오른쪽"},
                            "commands": {"type": "array", "minItems": 1, "maxItems": MAX_COMMANDS, "items": _ITEMS},
                        },
                        "required": ["label", "commands"],
                        "additionalProperties": False,
                    },
                },
            },
            "required": ["summary", "options"],
            "additionalProperties": False,
            "$defs": _DEFS,
        },
    ),
    ToolSpec(
        "run_precheck",
        "현재 배치안(승인 전 제안은 제외)의 시뮬레이션 전 분석: 시설별 처리 능력, 수요 대비 여유, 입력 기본값 사용 여부를 돌려줍니다.",
        {"type": "object", "properties": {}, "additionalProperties": False},
    ),
    ToolSpec(
        "propose_simulation",
        "현재 배치안으로 시뮬레이션 실행을 요청합니다. 사용자가 승인하면 실행되고, 이번 턴의 편집 제안이 있으면 그 제안을 적용한 뒤 실행합니다.",
        {
            "type": "object",
            "properties": {"run_count": {"type": "integer", "minimum": 1, "maximum": MAX_RUNS, "description": "반복 회차. 기본 20"}},
            "additionalProperties": False,
        },
    ),
    ToolSpec(
        "list_batches",
        "이 배치안과 같은 행사의 최근 시뮬레이션 실행 목록(ID, 배치안, 리비전, 상태, 시나리오)을 돌려줍니다.",
        {"type": "object", "properties": {}, "additionalProperties": False},
    ),
    ToolSpec(
        "get_results",
        "시뮬레이션 실행 결과를 범위(P10–P90)로 돌려줍니다: 전체 지표, 대기가 긴 시설, 혼잡 구역, 병목, 신뢰도와 가정.",
        {"type": "object", "properties": {"batch_id": {"type": "string"}}, "required": ["batch_id"], "additionalProperties": False},
    ),
    ToolSpec(
        "compare_batches",
        "두 실행을 같은 시드끼리 짝지어 B-A 차이를 범위로 비교합니다. 값이 작을수록 좋은 지표입니다.",
        {
            "type": "object",
            "properties": {"batch_a": {"type": "string"}, "batch_b": {"type": "string"}},
            "required": ["batch_a", "batch_b"],
            "additionalProperties": False,
        },
    ),
]
TOOL_NAMES = {t.name for t in TOOLS}


class ToolFailure(Exception):
    pass


def _point(value: Any, name: str) -> tuple[float, float] | None:
    if value is None:
        return None
    if not isinstance(value, list | tuple) or len(value) != 2 or not all(isinstance(v, int | float) for v in value):
        raise ToolFailure(f"{name}는 [x, y] 숫자 두 개여야 합니다")
    return (float(value[0]), float(value[1]))


def _validation_message(error: ValidationError) -> str:
    parts = []
    for item in error.errors()[:6]:
        location = ".".join(str(p) for p in item["loc"])
        parts.append(f"{location}: {item['msg']}")
    return "입력 형식 오류 - " + "; ".join(parts)


def run_tool(name: str, args: dict, workspace: Workspace, state: TurnState) -> dict:
    """도구 하나를 실행합니다. 실패는 ToolFailure로 알리고, 호출한 쪽이 오류 결과로 모델에 돌려줍니다."""
    if name not in TOOL_NAMES:
        raise ToolFailure(f"없는 도구입니다: {name}")
    ctx = workspace.context()
    match name:
        case "get_venue_summary":
            return {**spatial.describe_venue(ctx.venue, ctx.layout), "event": ctx.event, "demand": ctx.demand_summary, "layout_revision": ctx.revision}
        case "list_objects":
            return {**spatial.describe_objects(ctx.layout), "layout_revision": ctx.revision}
        case "resolve_location":
            distance = args.get("distance_m")
            return spatial.resolve_location(ctx.venue, ctx.layout, str(args.get("ref", "")), str(args.get("relation", "")), distance)
        case "find_free_space":
            size = _point(args.get("size"), "size")
            if size is None or size[0] <= 0 or size[1] <= 0:
                raise ToolFailure("size는 0보다 큰 [폭, 깊이]여야 합니다")
            return spatial.find_free_space(
                ctx.venue,
                ctx.layout,
                size,
                rotation_deg=float(args.get("rotation_deg") or 0.0),
                near=_point(args.get("near"), "near"),
                within=args.get("within"),
                clearance_m=args.get("clearance_m"),
                blocks_walking=bool(args.get("blocks_walking", True)),
            )
        case "propose_commands":
            try:
                body = ProposeInput.model_validate(args)
            except ValidationError as error:
                raise ToolFailure(_validation_message(error)) from error
            results, accepted = [], []
            for index, option in enumerate(body.options):
                try:
                    outcome = spatial.dry_run(ctx.venue, ctx.layout, option.commands)
                except (CommandError, ValidationError) as error:
                    results.append({"option": index, "label": option.label, "ok": False, "error": str(error)})
                    continue
                summary = outcome["summary"]
                ok = not summary["blocked"] and not [i for i in summary["new_issues"] if i["severity"] == "error"]
                results.append({"option": index, "label": option.label, "ok": ok, **summary})
                accepted.append(
                    {
                        "label": option.label,
                        "commands": [c.model_dump(mode="json", exclude_unset=isinstance(c, UpdateObject)) for c in option.commands],
                        "ok": ok,
                        "summary": summary,
                    }
                )
            if accepted:
                state.options = accepted
                state.summary = body.summary
                state.base_revision = ctx.revision
            return {
                "options": results,
                "shown_to_user": bool(accepted),
                "note": "명령 오류가 있는 선택지는 사용자에게 보이지 않습니다" if len(accepted) < len(body.options) else None,
            }
        case "run_precheck":
            return workspace.precheck()
        case "propose_simulation":
            reason = workspace.can_simulate()
            if reason:
                raise ToolFailure(reason)
            run_count = int(args.get("run_count") or 20)
            state.simulate = {"run_count": max(1, min(MAX_RUNS, run_count))}
            return {"requested": state.simulate, "note": "사용자가 승인하면 실행됩니다. 결과는 실행이 끝난 뒤 get_results로 확인합니다"}
        case "list_batches":
            return {"batches": workspace.list_batches()}
        case "get_results":
            return workspace.batch_results(str(args.get("batch_id", "")))
        case "compare_batches":
            return workspace.compare(str(args.get("batch_a", "")), str(args.get("batch_b", "")))
    raise ToolFailure(f"없는 도구입니다: {name}")


def to_text(result: dict) -> str:
    return json.dumps(result, ensure_ascii=False, separators=(",", ":"), default=str)
