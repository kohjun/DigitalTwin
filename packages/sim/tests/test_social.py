"""대화·재합류를 실제 접근과 업무 우선순위에 따라 검증한다."""

from pathlib import Path
from types import SimpleNamespace

import pytest
from edt_domain.schema import Bin, DemandPlan
from edt_sim.model import Agent, State
from edt_sim.runner import Case, Run, RunOptions
from edt_sim.social import GroupSocial
from shapely.geometry import Polygon

HALL = Path(__file__).parents[3] / "fixtures" / "venues" / "sample_hall"


def pair():
    members = [
        Agent(index, 0, 300, 1, 30, [], [], group_id=0, state=State.DECIDING, engine_id=index, entered_s=0)
        for index in range(2)
    ]
    positions = {0: (1, 2), 1: (1, 3)}
    run = SimpleNamespace(
        agents=members,
        current_positions=positions,
        options=RunOptions(seed=7),
        space=SimpleNamespace(clear=Polygon([(0, 0), (12, 0), (12, 12), (0, 12)])),
        agenda=[],
        breaks=[],
        exit_centers=[(0, 0)],
        linger_points=[(3, 3)],
        position=lambda agent: positions[agent.index],
        send=lambda agent, target: setattr(agent, "target", target),
        _waiting_areas=lambda: None,
    )
    return GroupSocial(run), *members


def test_pause_starts_only_when_both_arrive_and_ends_once():
    social, leader, member = pair()
    assert social.pause(leader, 20) and social.pause(member, 20)
    assert leader.target != member.target
    assert social.events == []
    social.run.current_positions[0] = leader.target
    assert social.pause(leader, 21)
    assert social.events == []
    social.run.current_positions[1] = member.target
    assert social.pause(leader, 22)
    event, = social.events
    assert event["members"] == [0, 1]
    assert event["start_s"] == 22
    assert event["end_s"] == leader.ready_at == member.ready_at
    assert 8 <= leader.ready_at - 22 <= 16
    assert not social.pause(leader, leader.ready_at)
    assert not social.pause(member, member.ready_at)
    assert social.metrics() == {"group_conversations": 1, "conversation_participants": 2, "group_reunions": 0}


@pytest.mark.parametrize("blocker", ["arrival", "route", "program", "break", "departure", "queue", "wall"])
def test_group_never_overrides_required_activity_or_walkability(blocker):
    social, leader, member = pair()
    if blocker == "arrival":
        leader.entered_s = 19
    elif blocker == "route":
        leader.route.append("reception_1")
    elif blocker == "program":
        member.pending_programs.add("show")
        social.run.agenda = [{"key": "show", "gather_at": 45}]
    elif blocker == "break":
        social.run.breaks = [{"start": 38}]
    elif blocker == "departure":
        member.departure_s = 49
    elif blocker == "queue":
        member.state = State.QUEUED
    elif blocker == "wall":
        social.run.space.clear = Polygon(
            [(0, 0), (12, 0), (12, 12), (0, 12)], holes=[[(1.8, 1), (2.1, 1), (2.1, 7), (1.8, 7)]]
        )
    assert not social.pause(leader, 20)
    assert not social.events and not social.meetings
    assert leader.state is State.DECIDING and leader.target is None


def test_gathering_has_a_timeout_even_if_no_one_can_catch_up():
    social, leader, member = pair()
    member.state = State.IN_SERVICE
    assert social.pause(leader, 20)
    assert not social.pause(leader, 40)
    assert not social.pause(leader, 41)
    assert social.events == []


def test_follower_stays_put_when_leader_stands_still():
    social, leader, member = pair()
    target = social.companion_target(member, leader, (1, 2), 20)
    social.run.current_positions[1] = target
    assert social.companion_target(member, leader, (1, 2), 26) == target


def test_followers_do_not_aim_at_their_leader_and_crossing_a_wall_is_not_a_reunion():
    social, leader, member = pair()
    social.run.current_positions[1] = (6, 2)
    assert social.companion_target(member, leader, (1, 2), 20) != (1, 2)
    social.run.space.clear = Polygon(
        [(0, 0), (12, 0), (12, 12), (0, 12)], holes=[[(1.8, 1), (2.1, 1), (2.1, 7), (1.8, 7)]]
    )
    social.run.current_positions[1] = (2.3, 2)
    social.companion_target(member, leader, (1, 2), 25)
    assert social.metrics()["group_reunions"] == 0
    social.run.current_positions[1] = (1.3, 2.8)
    for t in (30, 35):
        social.companion_target(member, leader, (1, 2), t)
    assert social.metrics()["group_reunions"] == 1


def test_real_pair_checks_in_meets_and_leaves_reproducibly():
    case = Case.load(HALL)
    data = case.demand.model_dump()
    data["total_participants"] = 2
    data["arrival"]["bins"] = [Bin(start="13:30", end="13:31", count=2)]
    data["departure"]["bins"] = [Bin(start="13:45", end="13:46", count=2)]
    data["arrival"]["group_size"] = {"2": 1}
    data["profiles"][0]["visit_probability"] = {"booth_a": 1}
    case = Case(case.venue, case.layout, DemandPlan.model_validate(data))
    first = Run(case)
    second = Run(case)
    a, b = first.run().summary, second.run().summary
    assert a["trajectory_sha256"] == b["trajectory_sha256"]
    assert a["entered"] == a["exited"] == a["stations"]["reception_1"]["served"] == 2
    assert a["stuck"] == a["outside_walkable_samples"] == 0
    assert first.social.events == second.social.events
    assert a["group_conversations"] == 1 and a["conversation_participants"] == 2
