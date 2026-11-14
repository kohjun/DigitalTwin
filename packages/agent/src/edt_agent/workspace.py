"""메모리 작업 공간. 골든 평가와 시험에서 DB 없이 도구를 실행합니다. 시뮬레이션은 하지 않습니다."""

from __future__ import annotations

from dataclasses import dataclass, field

from edt_domain.capacity import precheck
from edt_domain.schema import DemandPlan, LayoutDoc, VenueGeometry
from edt_domain.simulation_input import prepare_for_simulation

from .tools import WorkspaceContext


def demand_summary(demand: DemandPlan, is_default: bool) -> dict:
    return {
        "total_participants": demand.total_participants,
        "gate_open": demand.arrival.gate_open,
        "official_start": demand.arrival.official_start,
        "arrival_bins": [b.model_dump() for b in demand.arrival.bins],
        "profiles": [{"id": p.id, "share": p.share} for p in demand.profiles],
        "is_default": is_default,
    }


@dataclass
class MemoryWorkspace:
    venue: VenueGeometry
    layout: LayoutDoc
    demand: DemandPlan
    event: dict = field(default_factory=dict)
    revision: int = 0
    batches: dict[str, dict] = field(default_factory=dict)

    def context(self) -> WorkspaceContext:
        return WorkspaceContext(self.venue, self.layout, self.revision, self.event, demand_summary(self.demand, False))

    def precheck(self) -> dict:
        resolved, resolved_demand, _ = prepare_for_simulation(self.layout, self.demand)
        return precheck(self.venue, resolved, resolved_demand).model_dump(mode="json")

    def list_batches(self) -> list[dict]:
        return [{k: b.get(k) for k in ("id", "status", "layout_name", "layout_revision", "scenario_name")} for b in self.batches.values()]

    def batch_results(self, batch_id: str) -> dict:
        from .results_view import summarize_batch
        from .tools import ToolFailure

        if batch_id not in self.batches:
            raise ToolFailure(f"실행을 찾을 수 없습니다: {batch_id}")
        return summarize_batch(self.batches[batch_id])

    def compare(self, batch_a: str, batch_b: str) -> dict:
        from .tools import ToolFailure

        raise ToolFailure("이 작업 공간에서는 실행 비교를 할 수 없습니다")

    def can_simulate(self) -> str | None:
        return "이 작업 공간에서는 시뮬레이션을 실행할 수 없습니다"
