"""Plan independent activities for the seated event. Movement and actual encounters
are still resolved by the pedestrian engine, not by the planned appointments."""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import TYPE_CHECKING

from edt_domain.geometry import footprint_polygon, installation_base
from edt_domain.schema import Point
from shapely.geometry import LineString, MultiPoint, Polygon
from shapely.ops import unary_union

from .model import State

if TYPE_CHECKING:
    from .full_event import FullEvent, Place
    from .model import Agent


@dataclass
class Visit:
    agent: Agent
    target: Point
    leave_s: float
    second: Point | None = None
    departed: bool = False
    pause_until: float | None = None
    return_s: float | None = None


@dataclass
class Outing:
    visits: list[Visit]
    cutoff: float
    chat_end: float | None = None


def _can_talk(a: Place, b: Place, sight) -> bool:
    # A neighbour can turn sideways, but should not talk through a backrest.
    dx, dy = b.seat[0] - a.seat[0], b.seat[1] - a.seat[1]
    length = math.hypot(dx, dy)
    if not .42 <= length <= 2.1:
        return False
    return (
        dx * math.sin(a.yaw) + dy * math.cos(a.yaw) >= -.2 * length
        and dx * math.sin(b.yaw) + dy * math.cos(b.yaw) <= .2 * length
        and sight.covers(LineString([a.seat, b.seat]))
    )


def _seat_groups(event: FullEvent, guests: list[Agent], budget: int):
    seated = [a for a in guests if a.state == State.SEATED]
    if budget < 2 or len(seated) < 2:
        return
    floor = event.run.case.venue.floors[0]
    # The walk mesh excludes chairs and low tables. For seated conversation test
    # eye-level sight lines in room space instead, keeping columns and partitions.
    hall = unary_union([Polygon(room.boundary) for room in floor.spaces])
    blockers = [event.run.space.walls, *(footprint_polygon(c.footprint) for c in floor.columns)]
    blockers.extend(footprint_polygon(o.footprint) for o in floor.fixed_objects if o.height_m >= 1.1)
    for obj in event.run.case.layout.objects:
        base = installation_base(floor, obj)
        if not obj.seat_count and base <= 1.1 <= base + obj.height_m:
            blockers.append(footprint_polygon(obj.footprint))
    sight = hall.difference(unary_union(blockers))
    assigned = event.assigned
    taken = set()
    for i, a in enumerate(seated):
        if a in taken:
            continue
        threshold = min(budget, int(event.run.rng.integers(2, 4)))
        group = [a]
        for b in sorted((b for b in seated[i+1:] if b not in taken),
                        key=lambda b: math.dist(assigned[a].seat, assigned[b].seat)):
            if math.dist(assigned[a].seat, assigned[b].seat) > 2.1:
                break
            if all(_can_talk(assigned[p], assigned[b], sight) for p in group):
                group.append(b)
            if len(group) == threshold:
                break
        if len(group) > 1:
            yield group
            taken.update(group)
            budget -= len(group)
            if budget < 2:
                break


# Inward-facing arcs on the existing, clearance-checked 82 cm grid. Compact
# groups need a clear interior too: a thin wall may separate valid endpoints.
_ARCS = {
    3: ((0, 0), (1, 0), (0, 1)),
    4: ((0, 0), (1, 0), (1, 1), (0, 1)),
    5: ((0, 1), (1, 0), (2, 0), (2, 1), (1, 2)),
}


def _choose_group(event: FullEvent, members: list[Agent], free, keys):
    # Bound the search even in a large hall. Prefer a place near all guests,
    # so a short event still leaves time for an actual conversation.
    best, best_cost = None, math.inf
    homes = [event.assigned[a].approach for a in members]
    arc = _ARCS[len(members)]
    sx, sy = event.run.rng.choice([-1, 1], size=2).tolist()
    for key in keys:
        i, j = key
        if key not in free:
            continue
        cells = [(i + dx * sx, j + dy * sy) for dx, dy in arc]
        if not all(cell in free for cell in cells):
            continue
        points = [free[cell] for cell in cells]
        distances = [math.dist(p, q) for p, q in zip(homes, points, strict=True)]
        cost = max(d / a.speed for d, a in zip(distances, members, strict=True))
        if min(distances) < .95 or cost >= best_cost:
            continue
        if event.run.space.clear.covers(MultiPoint(points).convex_hull):
            best, best_cost = cells, cost
    return best


def _sample(free, keys, rng):
    if len(keys) <= 96:
        return keys
    return [keys[i] for i in rng.integers(len(keys), size=96) if keys[i] in free]


def _targets(event: FullEvent, guests: list[Agent], solos: int):
    rng = event.run.rng
    occupied = {event.assigned[a].approach for a in event.assigned if a.state == State.STANDING}
    free = {key: p for key, p in event.grid.items() if p not in occupied}
    keys = list(free)
    rng.shuffle(keys)
    if not keys:
        return
    # Reserve separate positions for each gathering and each solo outing.
    while len(guests) - solos >= 3:
        size = min(len(guests) - solos, int(rng.integers(3, 6)))
        members = guests[-size:]
        del guests[-size:]
        cells = _choose_group(event, members, free, _sample(free, keys, rng))
        if cells:
            yield [(a, free.pop(cell), None) for a, cell in zip(members, cells, strict=True)]
    for a in guests[:solos]:
        home = event.assigned[a].approach
        first = next((key for key in _sample(free, keys, rng)
                      if key in free and 1.4 <= math.dist(home, free[key]) <= 7), None)
        if first is None:
            continue
        point = free.pop(first)
        second = next((key for key in _sample(free, keys, rng)
                       if key in free and 1.25 <= math.dist(point, free[key]) <= 4
                       and math.dist(home, free[key]) > 1.25), None)
        yield [(a, point, free.pop(second) if second else None)]


def plan_activities(event: FullEvent) -> list[Outing]:
    """Seeded scenario assumptions, not measured attendance probabilities."""
    rng = event.run.rng
    guests = [a for a in event.assigned if a.state in (State.STANDING, State.SEATED)]
    rng.shuffle(guests)
    n = len(guests)
    start, span = event.break_s, event.resume_s - event.break_s
    # Leave enough guests for a standing circle and a solitary walk in small rooms.
    reserved = min(n - 4 if n >= 6 else n, max(2, round(n / 3)))
    seated = set()
    for members in _seat_groups(event, guests, reserved):
        seated.update(members)
        # Stagger conversations without ever changing the underlying seated pose.
        begin = start + int(rng.uniform(0, max(0., span - 18)))
        end = min(event.resume_s, begin + int(rng.integers(15, 45)))
        event.chats.append({"members": [a.index for a in members], "start_s": begin, "end_s": end, "seated": True})
    available = [a for a in guests if a not in seated]
    quiet = min(max(0, len(available) - 4), max(1, n // 6))
    if quiet:
        del available[-quiet:]
    outings = []
    for targets in _targets(event, available, max(1, round(len(available) / 4))):
        # Most of the interval is available for staggered starts. The remainder
        # lets people reach their own spot and linger before the return journey.
        base = start + float(rng.uniform(0, max(0., span - 27)))
        # Distinct, jittered departure slots prevent an entire group standing
        # up on the same tick. Its members were already shuffled above.
        slot = min(span / 5, 9) / len(targets)
        visits = [Visit(a, target, base + i * slot + float(rng.uniform(0, max(0., slot - 1))), second)
                  for i, (a, target, second) in enumerate(targets)]
        outings.append(Outing(visits, min(event.resume_s, base + float(rng.uniform(31, 59)))))
    return outings
