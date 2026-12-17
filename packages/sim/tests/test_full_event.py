"""Individual movements, seat occupancy and social encounters agree in playback."""

import json
import math
from dataclasses import replace
from itertools import combinations
from pathlib import Path

import numpy as np
import pytest
from edt_domain.schema import Bin, Itinerary, LayoutObject, RectFootprint
from edt_sim.event_activity import _can_talk
from edt_sim.full_event import Place
from edt_sim.model import State
from edt_sim.playback import write_playback
from edt_sim.runner import Case, Run, RunOptions, simulate
from shapely.geometry import box


def hall(guests=6, seats=4, minutes=1, room=None):
    base = Case.load(Path(__file__).parents[3] / "fixtures/venues/sample_hall")
    chairs = [
        LayoutObject(
            id=f"seat{i}", type="chair_row", seat_count=1, label="의자", height_m=.82,
            footprint=RectFootprint(shape="rect", center=(7 + i * .84, 4), size=(.48, .48)),
            model_preset="chair_wood",
        )
        for i in range(seats)
    ]
    layout = base.layout.model_copy(update={"objects": [base.layout.objects[0], *chairs], "staff": []})
    demand = base.demand.model_copy(update={
        "total_participants": guests,
        "arrival": base.demand.arrival.model_copy(update={
            "bins": [Bin(start="13:30", end="13:31", count=guests)], "group_size": {"1": 1.}
        }),
        "departure": base.demand.departure.model_copy(update={
            "bins": [Bin(start="13:39", end="13:40", count=guests)]
        }),
        "profiles": [base.demand.profiles[0].model_copy(update={"visit_probability": {"reception_1": 1.}})],
        "itinerary": Itinerary(prefix=["reception_1"], free_visit=False, event_minutes=minutes, event_room_id=room),
    })
    return Case(base.venue, layout, demand)


def test_seating_and_interactions_are_timed_and_each_guest_reaches_exit(tmp_path):
    case = hall()
    result = simulate(case, RunOptions(seed=2))
    manifest = json.loads(write_playback(tmp_path, case, result).read_text(encoding="utf-8"))
    stats = result.summary["event"]
    assert manifest["event"] == {**stats, "intervals": result.event_intervals, "chats": result.event_chats}
    assert manifest["state_names"] == [s.name.lower() for s in State]
    assert stats["end_s"] - stats["start_s"] == 60
    assert stats["seated"] == 4 and stats["standing"] == 2
    assert stats["circulated"] == 4 and stats["exited"] == 6
    assert stats["conversations"] == len(result.event_chats) == 2
    assert stats["seated_conversations"] == stats["group_conversations"] == stats["solo_walkers"] == 1
    assert stats["cleared_s"] == result.summary["exit_complete_s"] > 0
    assert result.summary["last_exit_s"] == stats["end_s"] + stats["cleared_s"]
    assert result.summary["outside_walkable_samples"] == result.summary["stuck"] == 0
    assert np.all(result.states[-1] == State.GONE)
    occupied = {}
    exits = set()
    for person, states in enumerate(result.states.T):
        first_service = np.flatnonzero(states == State.IN_SERVICE)[0]
        first_leave = np.flatnonzero(states == State.EXITING)[0]
        exits.add(first_leave)
        assert first_service < stats["start_s"] < stats["break_s"] < stats["resume_s"] < stats["end_s"]
        assert first_leave >= stats["end_s"]
        assert not np.any(states[first_service:first_leave] == State.OUTSIDE)
        if State.SEATED not in states:
            continue
        seat_frames = np.flatnonzero(states == State.SEATED)
        assert first_service < seat_frames[0] < stats["break_s"] and seat_frames[-1] > stats["resume_s"]
        centers = np.unique(result.positions[seat_frames, person], axis=0)
        assert centers.shape == (1, 2)
        assert tuple(centers[0]) not in occupied
        occupied[tuple(centers[0])] = person
    assert set(occupied) == {(700 + 84 * i, 400) for i in range(4)}
    assert len(exits) > 1
    for interval in result.event_intervals:
        a = interval["agent"]
        start, end = int(interval["start_s"]), int(interval["end_s"])
        assert start < end
        states = result.states[start:end, a]
        assert np.all(states == State[interval["state"].upper()])
        if interval["state"] == "seated":
            assert interval["yaw"] == pytest.approx(math.pi)
            assert interval["seat_id"] == f"seat{(result.positions[start, a, 0] - 700) // 84}"
        assert "partner" not in interval
    seated, group = sorted(result.event_chats, key=lambda c: not c["seated"])
    assert len(seated["members"]) == 2 and len(group["members"]) == 3
    for chat in result.event_chats:
        start, end = int(chat["start_s"]), int(chat["end_s"])
        assert stats["break_s"] <= start < end <= stats["resume_s"]
        members = chat["members"]
        assert len(members) == len(set(members))
        assert np.all(result.states[start:end, members] == (State.SEATED if chat["seated"] else State.TALKING))
        for a, b in combinations(members, 2):
            assert 50 < math.dist(result.positions[start, a], result.positions[start, b]) <= 210
    center = result.positions[int(group["start_s"]), group["members"]].mean(axis=0)
    talking = [v for v in result.event_intervals if v["state"] == "talking"]
    assert {v["agent"] for v in talking} == set(group["members"])
    for v in talking:
        assert (v["start_s"], v["end_s"]) == (group["start_s"], group["end_s"])
        dx, dy = center - result.positions[int(v["start_s"]), v["agent"]]
        assert math.cos(v["yaw"] - math.atan2(dx, dy)) > .99
    walks = [v for v in result.event_intervals if v["state"] == "circulating"]
    assert len({v["start_s"] for v in walks if not v.get("solo")}) == 3
    solo = [v for v in walks if v.get("solo")]
    walker = solo[0]["agent"]
    assert len(solo) == 2 and solo[1]["agent"] == walker
    assert walker not in seated["members"] + group["members"]
    returns = [v for v in result.event_intervals if v["state"] == "walking"]
    assert {v["agent"] for v in returns} == set(range(6)) - set(occupied.values())
    for v in returns:
        after = solo[-1]["end_s"] if v["agent"] == walker else group["end_s"]
        assert after <= v["start_s"] < v["end_s"] < stats["end_s"]
        assert result.states[int(v["end_s"]), v["agent"]] == State.STANDING
    pause = result.states[int(solo[0]["end_s"]):int(solo[1]["start_s"]), walker]
    assert len(pause) >= 2 and np.all(pause == State.STANDING)
    assert any(v["start_s"] < group["end_s"] and v["end_s"] > group["start_s"] for v in solo)
    assert max(group["start_s"], seated["start_s"]) < min(group["end_s"], seated["end_s"])
    again = simulate(case, RunOptions(seed=2))
    assert again.event_chats == result.event_chats
    assert again.event_intervals == result.event_intervals
    assert again.summary["trajectory_sha256"] == result.summary["trajectory_sha256"]


def test_quiet_guests_and_larger_groups_share_one_room():
    result = simulate(hall(10, 8, 2), RunOptions(seed=2))
    stats = result.summary["event"]
    participants = {i for c in result.event_chats for i in c["members"]}
    assert any(len(c["members"]) >= 4 and not c["seated"] for c in result.event_chats)
    assert sum(len(c["members"]) >= 3 for c in result.event_chats) == stats["group_conversations"]
    assert any(i not in participants and State.SEATED in states and State.CIRCULATING not in states
               for i, states in enumerate(result.states.T))
    assert stats["exited"] == 10 and result.summary["outside_walkable_samples"] == result.summary["stuck"] == 0


def test_seated_neighbours_need_a_sight_line_and_cannot_face_away():
    left = Place((1, 1), seat=(1, 2), yaw=math.pi)
    right = Place((2, 1), seat=(2, 2), yaw=math.pi)
    room = box(0, 0, 5, 5)
    assert _can_talk(left, right, room)
    assert not _can_talk(left, right, room.difference(box(1.4, 0, 1.5, 3)))
    assert not _can_talk(left, replace(right, yaw=math.pi / 2), room)
    assert not _can_talk(left, replace(right, seat=(4, 2)), room)


@pytest.mark.parametrize(("height", "chats"), [(.68, 1), (1.8, 0)])
def test_low_furniture_permits_seated_chat_but_a_partition_blocks_it(height, chats):
    case = hall(2, 2)
    divider = LayoutObject(
        id="divider", type="prop", label="가림막", height_m=height,
        footprint=RectFootprint(shape="rect", center=(7.42, 4), size=(.1, .5)),
    )
    layout = case.layout.model_copy(update={"objects": [*case.layout.objects, divider]})
    result = simulate(replace(case, layout=layout), RunOptions(seed=2))
    assert result.summary["event"]["seated"] == result.summary["event"]["exited"] == 2
    assert result.summary["event"]["seated_conversations"] == len(result.event_chats) == chats


@pytest.mark.parametrize(("guests", "seats", "room"), [(1, 0, None), (1, 1, "sp_lobby"), (5, 0, None)])
def test_no_chairs_and_off_room_chairs_are_not_invented(guests, seats, room):
    result = simulate(hall(guests, seats, room=room))
    stats = result.summary["event"]
    assert stats["standing"] == stats["exited"] == guests
    assert stats["seated"] == 0 and State.SEATED not in result.states
    assert stats["seated_conversations"] == 0
    assert stats["conversations"] == stats["group_conversations"] <= guests // 3
    # The narrow lobby only has two available spots 82 cm apart.
    if room:
        assert stats["solo_walkers"] == stats["circulated"] == 0
    else:
        assert stats["solo_walkers"] == 1
    assert all(not c["seated"] and 3 <= len(c["members"]) <= 5 for c in result.event_chats)


def test_blocked_approach_falls_back_to_standing_in_place():
    case = hall(1, 1)
    run = Run(case)
    run.outside[0].arrival_s = 0
    run._spawn_due(1)
    agent = run.active[0]
    agent.route.clear()
    agent.done.add("reception_1")
    run.event.advance(1)
    position = run.position(agent)
    assert agent.state == State.TO_SEAT
    run.event.advance(run.event.arrive_by[agent] + 1)
    assert agent.state == State.STANDING
    assert run.event.assigned[agent].approach == position
    assert not run.event.seated


def test_opt_in_preserves_admission_only_and_rejects_conflicting_itinerary(tmp_path):
    case = hall(minutes=0)
    result = simulate(case)
    manifest = json.loads(write_playback(tmp_path, case, result).read_text(encoding="utf-8"))
    assert "event" not in manifest and "event" not in result.summary
    assert result.summary["exited"] == 6
    assert manifest["state_names"] == [s.name.lower() for s in State if s <= State.GONE]
    with pytest.raises(ValueError, match="일정"):
        simulate(replace(case, demand=case.demand.model_copy(update={"itinerary": Itinerary(event_minutes=1)})))
    with pytest.raises(ValueError, match="행사 공간"):
        simulate(hall(room="missing"))
