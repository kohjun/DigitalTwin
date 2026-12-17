"""Exercise the real API → rehearsal → worker boundary without a database or queue."""

import json
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import uuid4

import pytest
from edt_api import simulations
from edt_domain.scenario import apply_scenario
from edt_domain.schema import DemandPlan, LayoutDoc, VenueGeometry
from edt_domain.simulation_input import SimulationInput, prepare_for_simulation
from fastapi import HTTPException

HALL = Path(__file__).resolve().parents[3] / "fixtures/venues/sample_hall"


@pytest.fixture
def handoff(monkeypatch):
    def read(name):
        return json.loads((HALL / f"{name}.json").read_text(encoding="utf-8"))

    version = SimpleNamespace(geometry=read("venue"), fidelity_tier="standard", quality_report={})
    event = SimpleNamespace(id=uuid4(), name="체험 행사", event_type="expo")
    layout = SimpleNamespace(
        id=uuid4(), name="기본 배치", event=event, event_id=event.id, venue_version=version
    )
    revision = SimpleNamespace(number=7, doc=read("layout"))
    demand_data = read("demand")
    demand_data["arrival"]["group_size"] = {"2": 0.4, "1": 0.4, "4": 0.1, "3": 0.1}
    demand = DemandPlan.model_validate(demand_data)
    enqueue = Mock()
    monkeypatch.setattr(simulations, "head_revision", lambda db, row: revision)
    monkeypatch.setattr(simulations, "demand_of", lambda db, row: (demand, False))
    monkeypatch.setattr(simulations, "latest_behavior", lambda db, event_type: None)
    monkeypatch.setattr(simulations, "enqueue_batch", enqueue)

    def start(scenario=None, **kwargs):
        return simulations.start_batch(object(), object(), "test-compiler", layout, 3, scenario, **kwargs)

    return SimpleNamespace(start=start, enqueue=enqueue, layout=layout, revision=revision, demand=demand)


@pytest.mark.parametrize("with_scenario", [False, True])
def test_worker_input_keeps_previous_serialization_and_separate_audit(handoff, with_scenario):
    # Exercise default service resolution and preserve non-sorted sampling order in the frozen bytes.
    handoff.revision.doc["objects"][1].pop("service")
    ops = [{"op": "scale_participants", "factor": 1.2}] if with_scenario else []
    scenario = simulations.ScenarioIn(name="방문객 증가", ops=ops) if ops else None
    layout, demand, defaults = prepare_for_simulation(
        LayoutDoc.model_validate(handoff.revision.doc), handoff.demand
    )
    venue = VenueGeometry.model_validate(handoff.layout.venue_version.geometry).on_floor(layout.floor_id)
    if scenario:
        layout, demand = apply_scenario(layout, demand, scenario.ops)
    previous = SimulationInput(
        venue=venue,
        layout=layout,
        demand=demand,
        compiler_version="test-compiler",
        scenario_name=scenario.name if scenario else None,
        defaults_used=defaults,
        seeds=[1001, 1002, 1003],
    )

    assert handoff.start(scenario) is handoff.enqueue.return_value
    handoff.enqueue.assert_called_once()
    _, _, row, revision, frozen, behavior, submitted_ops, trust = handoff.enqueue.call_args.args
    assert row is handoff.layout and revision is handoff.revision
    assert behavior == simulations.BEHAVIOR_MODEL_VERSION
    assert submitted_ops == ops
    assert frozen.defaults_used == ["booth_a"]
    assert frozen.model_dump_json().encode() == previous.model_dump_json().encode()
    assert "service" not in revision.doc["objects"][1]
    assert handoff.demand.total_participants == 50
    audit = trust["rehearsal"]
    assert (audit["project_id"], audit["revision"], audit["status"]) == (str(row.id), 7, "ready")
    assert all(step["status"] == "done" and "output" not in step for step in audit["steps"].values())
    assert audit["layout"]["blocked"] is False
    assert audit["capacity"]["facilities"]


@pytest.mark.parametrize(
    "reason, message",
    [
        ("unlinked", "행사를 먼저"),
        ("draft", "Standard"),
        ("no_destination", "방문할 시설"),
        ("invalid_scenario", "대상없음"),
        ("overlap", "배치 오류"),
        ("too_many", "50"),
    ],
)
def test_blocked_batch_never_reaches_queue(handoff, reason, message):
    scenario = None
    if reason == "unlinked":
        handoff.layout.event_id = handoff.layout.event = None
    elif reason == "draft":
        handoff.layout.venue_version.fidelity_tier = "draft"
    elif reason == "no_destination":
        handoff.revision.doc = {"schema_version": "1.0", "objects": []}
    elif reason == "invalid_scenario":
        scenario = simulations.ScenarioIn(
            name="잘못된 대상",
            ops=[{"op": "set_visit_probability", "object_id": "대상없음", "value": 0.3}],
        )
    elif reason == "overlap":
        items = handoff.revision.doc["objects"]
        items[2]["footprint"] = items[1]["footprint"]
    with pytest.raises(HTTPException) as error:
        if reason == "too_many":
            simulations.start_batch(object(), object(), "test-compiler", handoff.layout, 51)
        else:
            handoff.start(scenario)
    assert error.value.status_code == 422
    assert message in error.value.detail
    handoff.enqueue.assert_not_called()


def test_event_preview_matches_worker_and_preserves_original(handoff):
    plan = simulations.EventPlan(kind="wedding", participants=24, start="10:00", end="11:00", staff_count=3)
    scenario = simulations.ScenarioIn(name="증원", ops=[{"op": "scale_participants", "factor": 1.5}])
    before = json.dumps(handoff.revision.doc)
    revision, frozen, _, trust = simulations._prepare_batch(
        object(), "test-compiler", handoff.layout, 3, scenario, plan
    )
    assert frozen.demand.total_participants == 36
    assert frozen.demand.programs[0].kind == "ceremony"
    assert len(frozen.layout.staff) == 3
    assert trust["event_plan"]["kind"] == "wedding"
    assert json.dumps(handoff.revision.doc) == before
    handoff.enqueue.assert_not_called()
    digest = simulations._preview_hash(revision, frozen)
    handoff.start(scenario, event_plan=plan, preview_hash=digest)
    assert handoff.enqueue.call_args.args[4] == frozen
    handoff.revision.number += 1
    with pytest.raises(HTTPException) as exc:
        handoff.start(scenario, event_plan=plan, preview_hash=digest)
    assert exc.value.status_code == 409
    handoff.enqueue.assert_called_once()


def test_invalid_event_target_not_queued(handoff):
    plan = simulations.EventPlan(
        kind="party", participants=20, start="17:00", end="18:00", staff_count=2,
        program_target_id="reception_1",
    )
    with pytest.raises(HTTPException) as exc:
        handoff.start(event_plan=plan)
    assert exc.value.status_code == 422
    handoff.enqueue.assert_not_called()
