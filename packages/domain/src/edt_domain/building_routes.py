"""Pedestrian centre lines inside the same measured building used by the walkthrough."""

from __future__ import annotations

import heapq
import math
from collections import defaultdict
from itertools import combinations, pairwise

from shapely import STRtree, prepare
from shapely.geometry import LineString, Point, Polygon
from shapely.ops import unary_union
from trimesh.creation import triangulate_polygon

from .building import BuildingTour
from .geometry import polygon_parts
from .schema import Doc
from .schema import Point as XY

BODY_WIDTH_M = .70


def _path[Node](graph: dict, start: Node, end: Node) -> list[Node]:
    """Shortest path in a non-negative weighted graph with stable coordinate ties."""
    costs = {start: 0.}
    previous = {}
    queue = [(0., start)]
    while queue:
        cost, node = heapq.heappop(queue)
        if node == end:
            path = [end]
            while path[-1] != start:
                path.append(previous[path[-1]])
            return list(reversed(path))
        if cost != costs[node]:
            continue
        for other, distance in graph.get(node, {}).items():
            value = cost + distance
            if value < costs.get(other, math.inf):
                costs[other] = value
                previous[other] = node
                heapq.heappush(queue, (value, other))
    return []


class FloorPaths:
    def __init__(self, rings, flights):
        # The floor's tour includes its landing handoffs and furniture/door obstacles.
        area = unary_union([Polygon(r.outer, r.holes) for r in rings])
        self.area = area.buffer(-BODY_WIDTH_M / 2, join_style="mitre")
        # The tour extends the floor collision map halfway along each flight for
        # smooth camera handoffs. A simulated trip pays the entire crossing time.
        # Trim that extension *after* clearance, keeping both landing centres.
        if flights:
            interiors = unary_union([flight.strip(1e-8, 1-1e-8) for flight in flights])
            self.area = self.area.difference(interiors)
        prepare(self.area)
        self.triangles = []
        self.mesh = defaultdict(dict)
        self.portals = []
        self.index = None
        self.cached = {}

    def _triangulate(self):
        for part in polygon_parts(self.area):
            points, faces = triangulate_polygon(part, engine="earcut")
            for face in faces:
                corners = [tuple(map(float, points[i])) for i in face]
                triangle = Polygon(corners)
                if triangle.area <= 0:
                    continue
                self.triangles.append(triangle)
                mids = [((a[0]+b[0])/2, (a[1]+b[1])/2) for a, b in combinations(corners, 2)]
                self.portals.append(mids)
                for a, b in combinations(mids, 2):
                    self.mesh[a][b] = self.mesh[b][a] = math.dist(a, b)
        self.index = STRtree(self.triangles)

    def path(self, a: XY, b: XY) -> list[XY]:
        key = (a, b) if a <= b else (b, a)
        if key not in self.cached:
            self.cached[key] = self._route(*key)
        return self.cached[key] if a <= b else list(reversed(self.cached[key]))

    def _route(self, a: XY, b: XY) -> list[XY]:
        if not self.area.covers(Point(a)) or not self.area.covers(Point(b)):
            return []
        if a == b:
            return [a]
        if self.area.covers(LineString([a, b])):
            return [a, b]
        if self.index is None:
            self._triangulate()
        # Attach endpoints only for this query. Each triangle is convex, including
        # when an endpoint falls on a shared edge of two triangles.
        graph = self.mesh.copy()
        for pos in (a, b):
            graph[pos] = dict(graph.get(pos, {}))
            for i in self.index.query(Point(pos), predicate="intersects"):
                for mid in self.portals[i]:
                    if mid == pos:
                        continue
                    graph[mid] = dict(graph.get(mid, {}))
                    graph[mid][pos] = graph[pos][mid] = math.dist(mid, pos)
        route = _path(graph, a, b)
        if not route:
            return []
        # Straighten the navmesh path only across clear floor. Keep every corner
        # required to walk around furniture, columns or closed doors.
        result = [route[0]]
        index = 0
        while index < len(route)-1:
            end = index+1
            while end+1 < len(route) and self.area.covers(LineString([route[index], route[end+1]])):
                end += 1
            result.append(route[end])
            index = end
        return result


class FlowLeg(Doc):
    from_floor: str
    to_floor: str
    points: list[XY]
    link_id: str | None = None
    length_m: float


class BuildingRoutes:
    def __init__(self, tour: BuildingTour, speeds: dict[str, float]):
        self.floors = {floor.id: floor for floor in tour.floors}
        self.landings = defaultdict(set)
        self.cost = defaultdict(dict)
        self.legs = {}
        self.speeds = speeds
        incident = defaultdict(list)
        for flight in tour.flights:
            link = flight.link
            length = math.hypot(flight.run_m, flight.rise_to_m-flight.rise_from_m)
            self.landings[link.from_floor].add(link.from_pos)
            self.landings[link.to_floor].add(link.to_pos)
            incident[link.from_floor].append(flight)
            incident[link.to_floor].append(flight)
            self._add(self.cost, self.legs, FlowLeg(from_floor=link.from_floor, to_floor=link.to_floor,
                      points=[link.from_pos, link.to_pos], link_id=link.id, length_m=length), speeds[link.kind])
        self.paths = {floor.id: FloorPaths(floor.walk.polygons, incident[floor.id]) for floor in tour.floors}
        for floor, landings in self.landings.items():
            for a, b in combinations(sorted(landings), 2):
                self._floor_edge(self.cost, self.legs, floor, a, b)

    @staticmethod
    def _add(graph, legs, leg, speed):
        start, end = (leg.from_floor, leg.points[0]), (leg.to_floor, leg.points[-1])
        cost = leg.length_m/speed
        if start == end or cost >= graph[start].get(end, math.inf):
            return
        graph[start][end] = graph[end][start] = cost
        legs[start, end] = leg
        legs[end, start] = leg.model_copy(update={"from_floor": leg.to_floor, "to_floor": leg.from_floor,
                                                 "points": list(reversed(leg.points))})

    def _floor_edge(self, graph, legs, floor, a, b):
        points = self.paths[floor].path(a, b)
        if len(points) >= 2:
            length = sum(math.dist(first, second) for first, second in pairwise(points))
            self._add(graph, legs, FlowLeg(from_floor=floor, to_floor=floor, points=points, length_m=length), self.speeds["walk"])

    def route(self, source, target, from_pos, to_pos):
        # A scenario's other origin/destination points cannot alter this group's routing.
        graph = defaultdict(dict, {key: edges.copy() for key, edges in self.cost.items()})
        legs = self.legs.copy()
        endpoints = []
        for floor in (source, target):
            if floor not in self.floors:
                raise ValueError(f"선택한 도면에서 층을 찾을 수 없습니다: {floor}")
        for floor, pos in ((source, from_pos), (target, to_pos)):
            spawn = self.floors[floor].walk.spawn
            if pos is None and spawn:
                pos = spawn.pos
            if pos is None or not self.paths[floor].area.covers(Point(pos)):
                return [], f"{self.floors[floor].name}의 시작·도착 위치에 보행 폭 0.70m를 확보하세요."
            endpoints.append((floor, pos))
            for landing in sorted(self.landings[floor]):
                self._floor_edge(graph, legs, floor, pos, landing)
        nodes = _path(graph, *endpoints)
        if not nodes:
            return [], "선택한 층과 배치에서 통행 가능한 층간 경로를 찾을 수 없습니다."
        return [legs[a, b] for a, b in pairwise(nodes)], None
