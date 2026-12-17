"""Measured exterior flights and the floor-specific collision maps used while walking them."""

import math
from collections import defaultdict

import trimesh
from shapely.geometry import Point, Polygon
from shapely.ops import unary_union

from .geometry import polygon_parts, surface_level
from .mesh import _extrude, export_meshes, floor_meshes
from .schema import Doc, LayoutDoc, VenueGeometry, VerticalLink
from .walkthrough import CollisionPolygon, WalkthroughDoc, build_walkthrough


class Flight(Doc):
    link: VerticalLink
    rise_from_m: float
    rise_to_m: float
    run_m: float
    treads: int

    def point(self, progress: float, side: float = 0) -> tuple[float, float]:
        x, y = self.link.from_pos
        dx, dy = self.link.to_pos[0] - x, self.link.to_pos[1] - y
        return x + dx * progress - dy * side / self.run_m, y + dy * progress + dx * side / self.run_m

    def strip(self, start: float, end: float) -> Polygon:
        half = self.link.width_m / 2
        return Polygon([self.point(start, -half), self.point(end, -half), self.point(end, half), self.point(start, half)])


class TourFloor(Doc):
    id: str
    name: str
    elevation_m: float
    walk: WalkthroughDoc
    layout: LayoutDoc
    layout_name: str | None = None
    layout_revision: int | None = None


class BuildingTour(Doc):
    floors: list[TourFloor]
    flights: list[Flight]
    geometry_revision: int | None = None


def measured_flights(venue: VenueGeometry) -> list[Flight]:
    floors = {f.id: f for f in venue.floors}
    flights = []
    for link in venue.vertical_links:
        if link.from_pos is None:
            continue  # Older surveyed inventory has dimensions but no plan location.
        run = math.dist(link.from_pos, link.to_pos)
        if run < .01:
            raise ValueError(f"{link.id}의 수평 길이를 확인하세요")
        heights = []
        for floor_id, pos in [(link.from_floor, link.from_pos), (link.to_floor, link.to_pos)]:
            floor = floors[floor_id]
            levels = []
            for zone in floor.floor_zones:
                if zone.walkable and Polygon(zone.boundary).covers(Point(pos)):
                    levels.append(surface_level(zone, pos))
            heights.append(floor.elevation_m + max(levels, default=0))
        rise = abs(heights[1] - heights[0])
        count = 1
        if link.kind == "stairs":
            if link.step_height_m is not None and (not math.isfinite(link.step_height_m) or link.step_height_m <= 0):
                raise ValueError(f"{link.id}의 단 높이를 확인하세요")
            count = link.step_count or max(1, math.ceil(rise / (link.step_height_m or .18) - 1e-9))
            if count > 512:
                raise ValueError(f"{link.id}의 단 수 또는 단 높이를 확인하세요")
        flights.append(Flight(link=link, run_m=run, rise_from_m=heights[0], rise_to_m=heights[1], treads=count))
    return flights


def build_tour(venue: VenueGeometry, layouts: dict[str, LayoutDoc]) -> BuildingTour:
    flights = measured_flights(venue)
    if not flights:
        raise ValueError("양끝을 측정한 층간 통로가 없습니다")
    linked = {key for flight in flights for key in (flight.link.from_floor, flight.link.to_floor)}
    walks, regions = {}, {}
    for floor in venue.floors:
        if floor.id in linked:
            walk = build_walkthrough(venue.on_floor(floor.id), layouts.get(floor.id))
            walks[floor.id] = walk
            regions[floor.id] = unary_union([Polygon(p.outer, p.holes) for p in walk.polygons])
    floors = []
    for floor in venue.floors:
        adjacent = [f for f in flights if floor.id in (f.link.from_floor, f.link.to_floor)]
        if not adjacent:
            continue
        layout = layouts.get(floor.id) or LayoutDoc(schema_version="1.0", floor_id=floor.id)
        walk, region = walks[floor.id], regions[floor.id]
        rooms = unary_union([Polygon(s.boundary) for s in floor.spaces])
        extensions = []
        for index, flight in enumerate(adjacent):
            lower = flight.link.from_floor == floor.id
            landing = flight.link.from_pos if lower else flight.link.to_pos
            # The compiler snaps the floor to millimetres while the surveyed
            # endpoints retain their precision. Join its lip across the same
            # 2 mm tolerance used for validating the landing below.
            lip = .002 / flight.run_m
            if flight.link.width_m < .71:
                raise ValueError(f"{floor.name}의 {flight.link.id} 통행 폭은 보행자 지름 0.70m보다 넓어야 합니다")
            if region.distance(Point(landing)) > .002:
                raise ValueError(f"{floor.name}에서 {flight.link.id}의 끝점을 통행 가능한 바닥 경계에 맞추세요")
            if flight.strip(0, 1).intersection(rooms).area > .002 * flight.link.width_m:
                raise ValueError(f"{floor.name}의 외부 통로가 실내 또는 층 바닥을 관통합니다")
            if any(flight.strip(0, 1).intersection(other.strip(0, 1)).area > .002 for other in adjacent[:index]):
                raise ValueError(f"{floor.name}에서 겹치는 층간 통로를 분리하세요")
            approach = flight.point(-.35/flight.run_m if lower else 1+.35/flight.run_m, 0)
            if not region.union(flight.strip(-lip, 1+lip)).buffer(-.349).covers(Point(approach)):
                raise ValueError(f"{floor.name}에서 {flight.link.id} 진입 지점의 보행 폭을 확보하세요")
            # Overlap a walker radius on both sides of the handoff, so neither world's
            # end cap stops the walker at the midpoint. No existing obstacle is removed.
            overlap = min(.5, .5 / flight.run_m)
            extensions.append(flight.strip(-lip if lower else .5-overlap, .5+overlap if lower else 1+lip))
            if flight.run_m < 1:
                # A short connector also needs a walker radius on the opposite landing.
                ext = .5 / flight.run_m
                far = flight.strip(1, .5+ext) if lower else flight.strip(.5-ext, 0)
                other = flight.link.to_floor if lower else flight.link.from_floor
                extensions.append(far.intersection(regions[other]))
        region = unary_union([region, *extensions])
        polygons = [CollisionPolygon(outer=list(p.exterior.coords)[:-1], holes=[list(h.coords)[:-1] for h in p.interiors])
                    for p in polygon_parts(region)]
        walk = walk.model_copy(update={"polygons": polygons, "segment_count": sum(len(p.outer) + sum(map(len, p.holes)) for p in polygons)})
        floors.append(TourFloor(id=floor.id, name=floor.name, elevation_m=floor.elevation_m, walk=walk, layout=layout))
    return BuildingTour(floors=floors, flights=flights)


def building_glb(venue: VenueGeometry) -> bytes:
    flights = measured_flights(venue)
    groups = defaultdict(list)
    linked = {key for f in flights for key in (f.link.from_floor, f.link.to_floor)}
    for floor in venue.floors:
        if floor.id in linked:
            for name, meshes in floor_meshes(venue.on_floor(floor.id)).items():
                for mesh in meshes:
                    mesh.apply_translation((0, 0, floor.elevation_m))
                groups[name].extend(meshes)
    for flight in flights:
        rise = flight.rise_to_m - flight.rise_from_m
        # The top of the last tread is flush with the upper landing in either direction.
        if flight.link.kind == "stairs":
            for i in range(flight.treads):
                start, end = i/flight.treads, (i+1)/flight.treads
                z0, z1 = flight.rise_from_m + start*rise, flight.rise_from_m + end*rise
                groups["steps"].extend(_extrude(flight.strip(start, end), min(z0, z1)-.09, max(z0, z1)))
        else:
            mesh = trimesh.creation.extrude_polygon(flight.strip(0, 1), .12)
            x, y = flight.link.from_pos
            dx, dy = flight.link.to_pos[0]-x, flight.link.to_pos[1]-y
            vertices = mesh.vertices.copy()
            vertices[:, 2] += flight.rise_from_m - .12 + rise*((vertices[:, 0]-x)*dx + (vertices[:, 1]-y)*dy)/flight.run_m**2
            mesh.vertices = vertices
            groups["steps"].append(mesh)
        for side in (-flight.link.width_m/2, flight.link.width_m/2):
            posts = max(1, math.ceil(flight.run_m/1.2))
            for i in range(posts+1):
                t = i/posts
                x, y = flight.point(t, side)
                z = flight.rise_from_m + rise*t
                groups["fixed"].append(trimesh.creation.cylinder(radius=.024, sections=8, segment=[(x,y,z), (x,y,z+.95)]))
            groups["fixed"].append(trimesh.creation.cylinder(radius=.036, sections=8, segment=[
                (*flight.point(0,side), flight.rise_from_m+.95), (*flight.point(1,side), flight.rise_to_m+.95)]))
    return export_meshes(groups)
