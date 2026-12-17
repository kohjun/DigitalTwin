"""Optional seated rehearsal. The walking engine owns travel, including the return and exit.

Only a participant who reaches a verified approach may occupy a seat. A seated person
is outside the pedestrian engine (the furniture already blocks walking), but remains
in the trajectory at the seat. Standing up requires a collision-free insertion.
"""

from __future__ import annotations

import math
from collections import deque
from dataclasses import dataclass
from itertools import pairwise
from typing import TYPE_CHECKING

import numpy as np
from edt_domain.building_routes import FloorPaths
from edt_domain.geometry import footprint_polygon
from edt_domain.schema import Point, RectFootprint
from edt_domain.seat_access import EDGE_OFFSET_M, measure_seats
from edt_domain.walkthrough import CollisionPolygon
from shapely import contains_xy
from shapely.geometry import LineString, MultiPoint, Polygon
from shapely.ops import unary_union

from .event_activity import Outing, Visit, plan_activities
from .model import Agent, State

if TYPE_CHECKING:
    from .runner import Run


@dataclass(frozen=True)
class Place:
    approach: Point
    seat: Point | None = None
    object_id: str | None = None
    yaw: float | None = None


def _places(run: Run, room: Polygon | None):
    report = measure_seats(run.case.venue, run.case.layout, run.space)
    if not report:
        return
    items = {item.id: item for item in run.case.layout.objects}
    for row in report.rows:
        if not row.reachable:
            continue
        item = items[row.object_id]
        fp = item.footprint
        polygon = footprint_polygon(fp)
        if room is not None and not room.covers(polygon):
            continue
        if row.approach_line:
            (x, y), (u, v) = row.approach_line
            length = math.dist((x, y), (u, v))
            sign = 1 if polygon.exterior.is_ccw else -1
            nx, ny = sign * (v - y) / length, sign * (x - u) / length
            depth = fp.size[1 - row.edge_index % 2] if isinstance(fp, RectFootprint) else .48
            inset = EDGE_OFFSET_M + min(.38, depth / 2)
        else:
            circle = row.approach_circle
            length = math.tau * circle.radius_m
        # Truncated / impossible seat counts must not cause an unbounded expansion.
        step = max(1, math.ceil(.42 * row.seats / length))
        for lo, hi in row.reachable_ranges:
            for index in range(lo, hi + 1, step):
                if row.approach_line:
                    f = (index - .5) / row.seats
                    approach = x + f * (u - x), y + f * (v - y)
                    seat = approach[0] - nx * inset, approach[1] - ny * inset
                    if not contains_xy(polygon, *seat):
                        continue
                    # Chairs face the front edge, although pulled out from the rear.
                    yaw = math.atan2(nx, ny)
                    if item.model_preset in {"chair_wood", "banquet_chair", "chair_row"}:
                        yaw = math.pi - math.radians(fp.rotation_deg) if isinstance(fp, RectFootprint) else yaw
                else:
                    angle = math.radians(circle.first_deg) + math.tau * (index - 1) / row.seats
                    nx, ny = math.cos(angle), math.sin(angle)
                    approach = circle.center[0] + nx * circle.radius_m, circle.center[1] + ny * circle.radius_m
                    # An explicitly annotated circular row surrounds a table.
                    seat = approach
                    yaw = math.atan2(-nx, -ny)
                if contains_xy(run.space.clear, *approach):
                    yield Place(approach, seat, item.id, yaw)


def _gathering_grid(run: Run, room: Polygon | None, places: list[Place]) -> dict[tuple[int, int], Point]:
    """Exclusive standing spots, in the entry component, away from queues and doors."""
    entry = run.entries[0].apron.representative_point()
    area = next((p for p in getattr(run.space.clear, "geoms", [run.space.clear]) if p.covers(entry)), None)
    if area is None:
        return {}
    if room is not None:
        area = area.intersection(room)
    blocked = [p.apron.buffer(1.2) for p in run.space.portals]
    blocked.extend(p.buffer(.8) for p in run.space.door_passages)
    waiting = run._waiting_areas()
    if waiting is not None:
        blocked.append(waiting.buffer(.5))
    if places:
        blocked.append(MultiPoint([p.approach for p in places]).buffer(.55))
    area = area.difference(unary_union(blocked)).buffer(-.16)
    if area.is_empty:
        return {}
    x, y, u, v = area.bounds
    # Nearby positions can form conversation circles. Bound allocations for large venues.
    nx = min(400, max(1, int((u - x) / .82)))
    ny = min(400, max(1, int((v - y) / .82)))
    xs = (x + u) / 2 + (np.arange(nx) - (nx - 1) / 2) * .82
    ys = (y + v) / 2 + (np.arange(ny) - (ny - 1) / 2) * .82
    js, ids = np.nonzero(contains_xy(area, xs, ys[:, None]))
    return {(int(i), int(j)): (float(xs[i]), float(ys[j])) for i, j in zip(ids, js, strict=True)}


class FullEvent:
    def __init__(self, run: Run, deadline: float):
        self.run = run
        self.deadline = deadline
        itinerary = run.case.demand.itinerary
        self.duration = itinerary.event_minutes * 60
        self.required = set(itinerary.prefix)
        room = None
        if itinerary.event_room_id:
            room = next((Polygon(s.boundary) for s in run.case.venue.floors[0].spaces
                         if s.id == itinerary.event_room_id), Polygon())
            if room.is_empty:
                raise ValueError("선택한 행사 공간을 찾을 수 없습니다.")
        floor = run.space.walkable
        self.paths = FloorPaths([CollisionPolygon(
            outer=list(floor.exterior.coords), holes=[list(r.coords) for r in floor.interiors],
        )], [])
        self.waypoints: dict[Agent, deque[Point]] = {}
        self.arrive_by: dict[Agent, float] = {}
        self.places = list(_places(run, room))
        self.grid = _gathering_grid(run, room, self.places)
        self.spots = list(self.grid.values())
        run.rng.shuffle(self.spots)
        self.assigned: dict[Agent, Place] = {}
        self.seated: set[Agent] = set()
        self.standing: set[Agent] = set()
        self.circulated: set[Agent] = set()
        self.solo_walkers: set[Agent] = set()
        self.outings: list[Outing] | None = None
        self.chats: list[dict] = []
        self.exit_times: dict[Agent, float] = {}
        self.start_s = self.break_s = self.resume_s = self.end_s = None
        self.intervals: list[dict] = []
        self.open: dict[Agent, dict] = {}

    def _change(self, agent: Agent, state: State, t: float, **details):
        previous = self.open.pop(agent, None)
        if previous:
            previous["end_s"] = t
        agent.state = state
        # A standing guest returns on foot. Only the return has a prior event
        # interval, so the initial walk from reception stays out of this track.
        if state >= State.SEATED or (state == State.WALKING and previous is not None):
            record = {"agent": agent.index, "state": state.name.lower(), "start_s": t, **details}
            self.open[agent] = record
            self.intervals.append(record)

    def _walk(self, agent: Agent, point: Point):
        # A pedestrian cannot thread through the few centimetres between chairs.
        # Use the same body-width route as the tour for waypoints around entire rows.
        pos = self.run.position(agent)
        route = self.paths.path(pos, point) or [pos, point]
        self.waypoints[agent] = deque(route[2:])
        self.run.send(agent, route[1] if len(route) > 1 else point)
        return sum(math.dist(a, b) for a, b in pairwise(route))

    def _return(self, agent: Agent, t: float):
        place = self.assigned[agent]
        self._change(agent, State.TO_SEAT if place.seat else State.WALKING, t)
        distance = self._walk(agent, place.approach)
        self.arrive_by[agent] = t + 30 + 2 * distance / max(.4, agent.speed)

    def _settle(self, agent: Agent, t: float):
        place = self.assigned[agent]
        pos = self.run.position(agent)
        if math.dist(pos, place.approach) > .24:
            if t < self.arrive_by[agent]:
                return
            # No seat occupancy is claimed for an approach blocked by other guests.
            # Keep the visitor where they actually stopped instead of snapping them.
            place = self.assigned[agent] = Place(pos)
        self.waypoints.pop(agent, None)
        if not place.seat:
            self.run.send(agent, pos)
            if agent not in self.seated:
                self.standing.add(agent)
            self._change(agent, State.STANDING, t)
        elif pos == place.approach or self.run.space.walkable.covers(LineString([pos, place.approach])):
            self.run.engine.remove(agent.engine_id)
            del self.run.current_positions[agent.engine_id]
            agent.engine_id = agent.target = None
            self.seated.add(agent)
            self._change(agent, State.SEATED, t, seat_id=place.object_id, yaw=place.yaw)

    def _stand_up(self, agent: Agent, t: float) -> bool:
        if agent.state != State.SEATED:
            return True
        point = self.assigned[agent].approach
        identity = self.run.engine.spawn(point, agent.speed)
        if identity is None:
            return False
        self.run.current_positions[identity] = point
        agent.engine_id = identity
        agent.anchor, agent.anchor_t = point, t
        return True

    def _visit(self, visit: Visit, t: float, solo: bool, cutoff: float):
        guest = visit.agent
        if guest.state == State.GONE or t < visit.leave_s:
            return
        if not visit.departed:
            if not self._stand_up(guest, t):
                return
            visit.departed = True
            self._change(guest, State.CIRCULATING, t, solo=solo)
            self._walk(guest, visit.target)
        if visit.pause_until is not None and t >= visit.pause_until:
            visit.target, visit.second, visit.pause_until = visit.second, None, None
            self._change(guest, State.CIRCULATING, t, solo=True)
            self._walk(guest, visit.target)
        if guest.state != State.CIRCULATING:
            return
        pos = self.run.position(guest)
        if math.dist(pos, self.assigned[guest].approach) > .4:
            self.circulated.add(guest)
            if solo:
                self.solo_walkers.add(guest)
        if self.waypoints.get(guest) or math.dist(pos, visit.target) > .16:
            return
        self.run.send(guest, pos)
        self._change(guest, State.STANDING, t)
        if solo:
            pause = t + int(self.run.rng.integers(2, 7))
            if visit.second and cutoff - pause >= 5:
                visit.pause_until = pause
            else:
                visit.return_s = pause

    def _outing(self, outing: Outing, t: float) -> bool:
        solo = outing.chat_end is None and len(outing.visits) == 1
        active = []
        for visit in outing.visits:
            guest = visit.agent
            if guest.state == State.GONE:
                continue
            if t >= outing.cutoff or (visit.return_s is not None and t >= visit.return_s):
                if visit.departed:
                    self._return(guest, t)
                continue
            if guest.state == State.TALKING and t >= outing.chat_end:
                self._change(guest, State.STANDING, t)
            self._visit(visit, t, solo, outing.cutoff)
            active.append(visit)
        outing.visits = active
        if (outing.chat_end is None and len(active) >= 3 and outing.cutoff - t >= 5
                and all(v.departed and v.agent.state == State.STANDING for v in active)):
            # Record one conversation only after everyone has reached the same
            # unobstructed patch. Participants are free to depart separately.
            positions = [self.run.position(v.agent) for v in active]
            area = MultiPoint(positions).convex_hull
            if not self.run.space.clear.covers(area):
                return True
            linger = self.run.rng.permutation(len(active)).tolist()
            end = min(t + int(self.run.rng.integers(8, 28)), max(t + 5, math.floor(outing.cutoff) - max(linger)))
            outing.chat_end = end
            self.chats.append({"members": [v.agent.index for v in active], "start_s": t, "end_s": end, "seated": False})
            for visit, (x, y), delay in zip(active, positions, linger, strict=True):
                self._change(visit.agent, State.TALKING, t, yaw=math.atan2(area.centroid.x - x, area.centroid.y - y))
                visit.return_s = end + delay
        return bool(active)

    def advance(self, t: float):
        for agent in self.run.active:
            if self.waypoints.get(agent) and math.dist(self.run.position(agent), agent.target) < .28:
                self.run.send(agent, self.waypoints[agent].popleft())
            if agent.state == State.DECIDING and not agent.route and self.required <= agent.done:
                pos = self.run.position(agent)
                if self.places:
                    place = min(self.places, key=lambda p: math.dist(p.approach, pos))
                    self.places.remove(place)
                else:
                    place = Place(self.spots.pop() if self.spots else pos)
                self.assigned[agent] = place
                self._return(agent, t)
            elif agent in self.assigned and agent.state in (State.WALKING, State.TO_SEAT):
                self._settle(agent, t)
        if self.start_s is None:
            if t < self.deadline and (self.run.outside or any(
                a.state not in (State.SEATED, State.STANDING, State.EXITING) for a in self.run.active
            )):
                return
            self.start_s = t
            self.break_s = t + self.duration * .20
            self.resume_s = t + self.duration * .78
            self.end_s = t + self.duration
            self.exit_times = {a: self.end_s + int(self.run.rng.integers(0, 13)) for a in self.run.active}
        if t >= self.end_s:
            for guest in self.run.active:
                if t < self.exit_times.get(guest, self.end_s):
                    continue
                if guest in self.assigned and guest.state != State.EXITING and self._stand_up(guest, t):
                    self.waypoints.pop(guest, None)
                    self._change(guest, State.EXITING, t)
                    self.run._go_exit(guest)
        elif t >= self.break_s:
            if self.outings is None:
                self.outings = plan_activities(self)
            if self.outings:
                self.outings = [outing for outing in self.outings if self._outing(outing, t)]

    def finish(self, t: float, exited: int, last_exit: float):
        for record in self.open.values():
            record["end_s"] = t + self.run.options.tick_s
        self.intervals = [r for r in self.intervals if r["start_s"] < r["end_s"]]
        self.chats = sorted(
            ({**chat, "end_s": min(chat["end_s"], t + self.run.options.tick_s)}
             for chat in self.chats if chat["start_s"] <= t), key=lambda chat: chat["start_s"],
        )
        return {
            "start_s": self.start_s, "break_s": self.break_s, "resume_s": self.resume_s, "end_s": self.end_s,
            "seated": len(self.seated), "standing": len(self.standing), "circulated": len(self.circulated),
            "conversations": len(self.chats), "seated_conversations": sum(c["seated"] for c in self.chats),
            "group_conversations": sum(len(c["members"]) >= 3 for c in self.chats),
            "solo_walkers": len(self.solo_walkers), "exited": exited,
            "cleared_s": round(max(0., last_exit - (self.end_s or t)), 1),
        }
