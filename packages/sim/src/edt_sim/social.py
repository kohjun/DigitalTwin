"""자유 시간에만 일행이 통로 옆에서 잠깐 모이고, 걸을 때는 서로 자리를 비켜 준다."""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import TYPE_CHECKING

from edt_domain.schema import Point
from shapely import contains_xy
from shapely.geometry import LineString

from .model import Agent, State

if TYPE_CHECKING:
    from .runner import Run


# 관측값이 없는 경우의 가정. 시설 이용이나 세션을 중단하고 대화하지 않는다.
MEET_TIMEOUT_S = 20
TALK_MIN_S = 8
TALK_MAX_S = 16
FREE_TIME_S = MEET_TIMEOUT_S + TALK_MAX_S + 5
SEPARATED_M = 3.5
REUNITED_M = 1.6


@dataclass
class _Meeting:
    center: Point
    deadline: float
    targets: dict[Agent, Point]


class GroupSocial:
    def __init__(self, run: Run):
        self.run = run
        self.groups: dict[int, list[Agent]] = {}
        for agent in run.agents:
            if agent.group_id >= 0:
                self.groups.setdefault(agent.group_id, []).append(agent)
        self.groups = {key: members for key, members in self.groups.items() if len(members) > 1}
        self.meetings: dict[int, _Meeting] = {}
        self.attempted: set[int] = set()
        self.separated: set[Agent] = set()
        self.reunions = 0
        self.events: list[dict] = []
        self.blocked = run._waiting_areas() if self.groups else None

    def metrics(self) -> dict[str, int]:
        return {
            "group_conversations": len(self.events),
            "conversation_participants": sum(len(event["members"]) for event in self.events),
            "group_reunions": self.reunions,
        }

    def _clear(self, start: Point, end: Point) -> bool:
        return start == end or self.run.space.clear.covers(LineString([start, end]))

    def _free(self, agent: Agent, t: float) -> bool:
        return (
            agent.engine_id in self.run.current_positions
            and not agent.route
            and not agent.program_until
            and agent.departure_s > t + FREE_TIME_S
            and not any(
                p["key"] in agent.pending_programs and p["gather_at"] <= t + FREE_TIME_S
                for p in self.run.agenda
            )
            and not any(t < b["start"] <= t + FREE_TIME_S for b in self.run.breaks)
        )

    def _spot(self, agent: Agent) -> Point | None:
        position = self.run.position(agent)
        for center in sorted(self.run.linger_points, key=lambda p: math.dist(position, p)):
            if math.dist(position, center) > 7:
                break
            if self.blocked is not None and contains_xy(self.blocked, *center):
                continue
            if any(math.dist(center, p) < 2.0 for p in self.run.exit_centers):
                continue
            if any(math.dist(center, p) < 1.2 for p in self.run.current_positions.values()):
                continue
            if self._clear(position, center):
                return center
        return None

    def _observe(self, member: Agent, leader: Agent) -> None:
        """멀어진 뒤 같은 쪽에서 실제로 다시 만난 경우만 센다."""
        a, b = self.run.position(member), self.run.position(leader)
        gap = math.dist(a, b)
        if gap >= SEPARATED_M:
            self.separated.add(member)
        elif member in self.separated and gap <= REUNITED_M and self._clear(a, b):
            self.separated.remove(member)
            self.reunions += 1

    def companion_target(self, agent: Agent, leader: Agent, target: Point, t: float) -> Point:
        """같은 좌표를 쫓지 않도록 일행마다 목표점 주위의 다른 자리를 배정한다."""
        self._observe(agent, leader)
        # 따라오는 사람의 위치로 방향을 갱신하면 정지한 리더 주변을 계속 돌게 된다.
        heading = leader.group_id * 2.4
        rank = agent.index - leader.index
        distance = 0.8 + 0.15 * min(rank // 3, 3)
        for offset in (0, 1, -1, 2, -2):
            angle = heading + math.pi + (rank * 2.4 + offset * 0.6)
            spot = (target[0] + distance * math.cos(angle), target[1] + distance * math.sin(angle))
            if contains_xy(self.run.space.clear, *spot) and self._clear(target, spot):
                return spot
        return target

    def pause(self, agent: Agent, t: float) -> bool:
        """일행당 한 번, 모이는 시간은 최대 20초로 제한한다. 합류 전에는 대화로 세지 않는다."""
        group = self.groups.get(agent.group_id)
        if not group or agent.route or agent.station or agent.program_until:
            return False
        leader = group[0]
        meeting = self.meetings.get(agent.group_id)
        if not meeting:
            if agent is not leader or agent.group_id in self.attempted:
                return False
            if not agent.done and (agent.entered_s is None or t - agent.entered_s < 15):
                return False
            if not self._free(leader, t):
                return False
            others = [
                member for member in group[1:]
                if member.state in (State.DECIDING, State.LINGERING, State.IN_SERVICE)
                and self._free(member, t)
                and math.dist(self.run.position(member), self.run.position(leader)) <= 8
            ]
            if not others:
                return False
            self.attempted.add(agent.group_id)
            center = self._spot(leader)
            if not center:
                return False
            meeting = _Meeting(center, t + MEET_TIMEOUT_S, {})
            self.meetings[agent.group_id] = meeting
        if t >= meeting.deadline or leader.station or leader.route or leader.state in (State.EXITING, State.GONE):
            del self.meetings[agent.group_id]
            return False
        if not self._free(agent, t):
            if agent is leader:
                del self.meetings[agent.group_id]
            return False
        position = self.run.position(agent)
        if agent not in meeting.targets:
            angle = (agent.index - leader.index) * 2 * math.pi / len(group)
            radius = min(0.85, 0.48 + 0.06 * (len(group) - 2))
            point = (meeting.center[0] + radius * math.cos(angle), meeting.center[1] + radius * math.sin(angle))
            if not self._clear(position, point) or not self._clear(meeting.center, point):
                if agent is leader:
                    del self.meetings[agent.group_id]
                return False
            meeting.targets[agent] = point
        agent.state = State.LINGERING
        agent.ready_at = t + self.run.options.tick_s
        self.run.send(agent, meeting.targets[agent])
        if agent is not leader:
            self._observe(agent, leader)
            return True
        present = [
            member for member, point in meeting.targets.items()
            if member.state is State.LINGERING and not member.station and self._free(member, t)
            and math.dist(self.run.position(member), point) < 0.42
            and self._clear(self.run.position(member), meeting.center)
        ]
        if leader in present and len(present) > 1:
            duration = TALK_MIN_S + (self.run.options.seed + agent.group_id) % (TALK_MAX_S - TALK_MIN_S + 1)
            for member in present:
                member.ready_at = t + duration
                self.run.send(member, self.run.position(member))
                if member is not leader:
                    self._observe(member, leader)
            self.events.append({"start_s": t, "end_s": t + duration, "members": [m.index for m in present]})
            del self.meetings[agent.group_id]
        return True
