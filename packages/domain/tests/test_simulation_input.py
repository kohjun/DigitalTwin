import pytest

from edt_domain.schema import LayoutDoc, LayoutObject, clock_to_s
from edt_domain.simulation_input import default_demand, prepare_for_simulation


def obj(object_id, kind):
    return LayoutObject.model_validate(
        {
            "id": object_id,
            "type": kind,
            "label": object_id,
            "footprint": {"shape": "rect", "center": [5, 5], "size": [2, 2], "rotation_deg": 0},
            "height_m": 2,
        }
    )


def test_default_demand_adds_up_for_any_participant_count():
    for participants in (1, 7, 50, 100, 333):
        demand = default_demand("14:00", "18:00", participants)
        assert sum(b.count for b in demand.arrival.bins) == participants
        assert sum(b.count for b in demand.departure.bins) == participants


def test_gate_opens_before_start_and_departures_are_near_the_end():
    demand = default_demand("14:00", "18:00", 100)
    assert demand.arrival.gate_open == "13:30"
    assert [(b.start, b.end, b.count) for b in demand.arrival.bins] == [
        ("13:30", "13:40", 15), ("13:40", "13:50", 25), ("13:50", "14:00", 25),
        ("14:00", "14:10", 20), ("14:10", "14:20", 10), ("14:20", "14:30", 5),
    ]
    assert demand.departure.bins[0].start == "17:00"
    assert demand.departure.bins[-1].end == "18:00"


@pytest.mark.parametrize(("start", "end"), [
    ("18:00", "18:20"), ("23:50", "23:59"), ("23:58", "23:59"),
    ("00:10", "00:20"), ("00:00", "00:02"), ("00:00", "00:01"),
])
def test_short_events_keep_valid_time_windows(start, end):
    demand = default_demand(start, end, 8)
    for bins in (demand.arrival.bins, demand.departure.bins):
        assert sum(b.count for b in bins) == 8
        assert all(demand.arrival.gate_open <= b.start < b.end <= end for b in bins)
        assert all(a.end == b.start for a, b in zip(bins, bins[1:]))
    assert demand.departure.bins[-1].end == end
    if clock_to_s(end) - clock_to_s(demand.arrival.gate_open) >= 120:
        assert demand.arrival.bins[-1].end <= demand.departure.bins[0].start


def test_destinations_get_default_service_and_obstacles_do_not():
    layout = LayoutDoc(schema_version="1.0", objects=[obj("a", "booth"), obj("s", "screen")])
    resolved, demand, used = prepare_for_simulation(layout, default_demand("14:00", "18:00", 10))
    assert used == ["a"]
    assert resolved.objects[0].service.mode == "open"
    assert resolved.objects[0].service.source == "default"
    assert resolved.objects[1].service is None
    assert demand.profiles[0].visit_probability == {"a": 0.6}


def test_reception_is_visited_first_and_only_once():
    layout = LayoutDoc(schema_version="1.0", objects=[obj("r", "reception"), obj("a", "booth")])
    _, demand, _ = prepare_for_simulation(layout, default_demand("14:00", "18:00", 10))
    assert demand.itinerary.prefix == ["r"]
    assert "r" not in demand.profiles[0].visit_probability


def test_deleted_objects_are_dropped_from_a_saved_plan():
    plan = default_demand("14:00", "18:00", 10)
    profile = plan.profiles[0].model_copy(update={"visit_probability": {"gone": 0.5, "a": 0.9}})
    plan = plan.model_copy(update={"profiles": [profile]})
    layout = LayoutDoc(schema_version="1.0", objects=[obj("a", "booth")])
    _, demand, _ = prepare_for_simulation(layout, plan)
    assert demand.profiles[0].visit_probability == {"a": 0.9}
