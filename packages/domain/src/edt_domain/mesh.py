"""구조 문서에서 화이트박스 GLB를 만듭니다. 도메인은 Z-up이고 변환은 출력 직전에 한 번만 합니다."""

from __future__ import annotations

import numpy as np
import trimesh
from shapely.geometry import MultiPolygon, Polygon
from shapely.geometry import Point as ShapelyPoint
from shapely.geometry.base import BaseGeometry
from shapely.ops import unary_union

from .compiler import MAX_WALL_GAP_M, WALL_RENDER_THICKNESS_M
from .geometry import door_frame, footprint_polygon, structural_walls, surface_plane
from .schema import Floor, VenueGeometry

DEFAULT_CEILING_M = 3.0
Z_UP_TO_Y_UP = np.array([[1, 0, 0, 0], [0, 0, 1, 0], [0, -1, 0, 0], [0, 0, 0, 1]], dtype=float)
COLORS = {
    "floor": (236, 239, 243, 255),
    "walls": (205, 212, 220, 255),
    "columns": (160, 170, 182, 255),
    "fixed": (150, 162, 176, 255),
    "steps": (188, 196, 206, 255),
    "ceiling": (245, 246, 248, 255),
    "terrace": (191, 163, 125, 255),
    "floor_survey": (164, 181, 143, 255),
}


def _parts(geometry: BaseGeometry) -> list[Polygon]:
    if isinstance(geometry, Polygon):
        return [geometry] if geometry.area > 1e-6 else []
    if isinstance(geometry, MultiPolygon) or hasattr(geometry, "geoms"):
        return [p for g in geometry.geoms for p in _parts(g)]
    return []


def _extrude(geometry: BaseGeometry, bottom: float, top: float) -> list[trimesh.Trimesh]:
    meshes = []
    if top <= bottom:
        return meshes
    for polygon in _parts(geometry):
        mesh = trimesh.creation.extrude_polygon(polygon, top - bottom)
        mesh.apply_translation((0, 0, bottom))
        meshes.append(mesh)
    return meshes


def wall_sections(floor: Floor, spaces: dict[str, Polygon]):
    """Opaque wall sections and the floor strips joining measured openings."""
    boundaries = {s.id: s.boundary for s in floor.spaces}
    ceilings = {s.id: s.ceiling_m for s in floor.spaces}
    thickness = floor.wall_thickness_m or WALL_RENDER_THICKNESS_M

    wall_bands = structural_walls(floor, spaces, thickness)

    footprints = unary_union(list(spaces.values()))
    cut_by_space: dict[str, list[Polygon]] = {s.id: [] for s in floor.spaces}
    for opening in floor.openings:
        if opening.space_id not in spaces:
            continue
        frame = door_frame(boundaries[opening.space_id], opening)
        if frame is None:
            continue
        depth = thickness
        if opening.connects_to in spaces:
            gap = spaces[opening.connects_to].distance(ShapelyPoint(frame.midpoint))
            depth = max(depth, min(gap, MAX_WALL_GAP_M))
            if opening.kind == "door" and 0 < gap <= MAX_WALL_GAP_M:
                threshold = frame.strip(0.0, gap).difference(footprints)
                yield "floor", opening.id, threshold, -0.05, 0.0
        strip = frame.strip(-thickness / 2 - 0.01 if opening.connects_to in spaces else -0.01, depth + 0.02)
        ceiling = ceilings[opening.space_id]
        sill = opening.sill_m or 0.0
        for space_id, band in wall_bands.items():
            hole = band.intersection(strip)
            if hole.is_empty:
                continue
            cut_by_space[space_id].append(strip)
            yield "walls", space_id, hole, 0.0, sill
            yield "walls", space_id, hole, sill + opening.height_m, ceiling

    for space_id, band in wall_bands.items():
        cuts = cut_by_space[space_id]
        solid = band.difference(unary_union(cuts)) if cuts else band
        yield "walls", space_id, solid, 0.0, ceilings[space_id]


def floor_meshes(venue: VenueGeometry) -> dict[str, list[trimesh.Trimesh]]:
    floor = venue.floors[0]
    spaces = {s.id: Polygon(s.boundary) for s in floor.spaces}
    groups: dict[str, list[trimesh.Trimesh]] = {name: [] for name in COLORS}
    for group, _, shape, bottom, top in wall_sections(floor, spaces):
        groups[group] += _extrude(shape, bottom, top)

    recesses = unary_union([Polygon(z.boundary) for z in floor.floor_zones if z.level_m < 0 or z.slope or z.survey])
    for space in floor.spaces:
        surface = "terrace" if space.is_outdoor else "floor"
        slab = spaces[space.id] if recesses.is_empty else spaces[space.id].difference(recesses)
        groups[surface] += _extrude(slab, -0.05, 0.0)
        if not space.is_outdoor:
            groups["ceiling"] += _extrude(spaces[space.id], space.ceiling_m, space.ceiling_m + 0.05)
    for column in floor.columns:
        polygon = footprint_polygon(column.footprint)
        owner = next((s for s in floor.spaces if spaces[s.id].intersects(polygon)), None)
        groups["columns"] += _extrude(polygon, 0.0, owner.ceiling_m if owner else DEFAULT_CEILING_M)
    for item in floor.fixed_objects:
        groups["fixed"] += _extrude(footprint_polygon(item.footprint), 0.0, item.height_m)
    for zone in floor.floor_zones:
        if zone.survey:
            points = np.asarray(zone.survey.points)
            patch = trimesh.creation.extrude_triangulation(points[:, :2], np.asarray(zone.survey.faces), 1)
            heights = {tuple(p[:2]): p[2] for p in points}
            bottom = min(0, zone.height_range[0]) - .05
            patch.vertices = [(x, y, heights[x, y] if z > .5 else bottom) for x, y, z in patch.vertices]
            groups["floor_survey"].append(patch)
        elif zone.slope:
            a, b, c = surface_plane(zone)
            bottom = min(0.0, zone.height_range[0]) - 0.05
            ramp = trimesh.creation.extrude_polygon(Polygon(zone.boundary), 1)
            vertices = ramp.vertices.copy()
            top = vertices[:, 2] > 0.5
            vertices[:, 2] = bottom
            vertices[top, 2] = a*vertices[top, 0] + b*vertices[top, 1] + c
            ramp.vertices = vertices
            groups["steps"].append(ramp)
        elif zone.level_m > 0:
            groups["steps"] += _extrude(Polygon(zone.boundary), 0.0, zone.level_m)
        elif zone.level_m < 0:
            pit = Polygon(zone.boundary)
            groups["steps"] += _extrude(pit, zone.level_m - 0.05, zone.level_m)
            groups["steps"] += _extrude(pit.buffer(0.01, join_style="mitre").difference(pit), zone.level_m, 0)

    return groups


def export_meshes(groups: dict[str, list[trimesh.Trimesh]]) -> bytes:
    scene = trimesh.Scene()
    for name, meshes in groups.items():
        if not meshes:
            continue
        mesh = trimesh.util.concatenate(meshes)
        mesh.apply_transform(Z_UP_TO_Y_UP)
        # 꼭짓점을 면마다 분리해야 모서리의 법선이 평균되어 어둡게 뭉개지지 않습니다.
        mesh.unmerge_vertices()
        # 재질을 명시하지 않으면 glTF 기본값이 금속이라 직사광을 받지 않는 면이 검게 나옵니다.
        material = trimesh.visual.material.PBRMaterial(
            name=name, baseColorFactor=COLORS[name], metallicFactor=0.0, roughnessFactor=1.0
        )
        mesh.visual = trimesh.visual.TextureVisuals(material=material)
        mesh.vertex_normals  # noqa: B018 - 내보내기에 포함되도록 미리 계산합니다.
        scene.add_geometry(mesh, node_name=name, geom_name=name)
    return scene.export(file_type="glb", include_normals=True)


def build_glb(venue: VenueGeometry) -> bytes:
    return export_meshes(floor_meshes(venue))
