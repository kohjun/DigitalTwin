"""구조 문서에서 화이트박스 GLB를 만듭니다. 도메인은 Z-up이고 변환은 출력 직전에 한 번만 합니다."""

from __future__ import annotations

import numpy as np
import trimesh
from shapely.geometry import MultiPolygon, Polygon
from shapely.geometry import Point as ShapelyPoint
from shapely.geometry.base import BaseGeometry
from shapely.ops import unary_union

from .compiler import MAX_WALL_GAP_M, WALL_RENDER_THICKNESS_M
from .geometry import door_frame, footprint_polygon
from .schema import VenueGeometry

DEFAULT_CEILING_M = 3.0
Z_UP_TO_Y_UP = np.array([[1, 0, 0, 0], [0, 0, 1, 0], [0, -1, 0, 0], [0, 0, 0, 1]], dtype=float)
COLORS = {
    "floor": (236, 239, 243, 255),
    "walls": (205, 212, 220, 255),
    "columns": (160, 170, 182, 255),
    "fixed": (150, 162, 176, 255),
    "steps": (188, 196, 206, 255),
    "ceiling": (245, 246, 248, 255),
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


def build_glb(venue: VenueGeometry) -> bytes:
    floor = venue.floors[0]
    spaces = {s.id: Polygon(s.boundary) for s in floor.spaces}
    all_spaces = unary_union(list(spaces.values()))
    boundaries = {s.id: s.boundary for s in floor.spaces}
    ceilings = {s.id: s.ceiling_m for s in floor.spaces}
    thickness = WALL_RENDER_THICKNESS_M

    # 인접 공간의 벽 띠가 겹치지 않도록 천장이 높은 공간부터 차지합니다.
    wall_bands: dict[str, BaseGeometry] = {}
    claimed: BaseGeometry = Polygon()
    for space in sorted(floor.spaces, key=lambda s: -s.ceiling_m):
        band = spaces[space.id].buffer(thickness, join_style="mitre").difference(all_spaces).difference(claimed)
        wall_bands[space.id] = band
        claimed = claimed.union(band)

    groups: dict[str, list[trimesh.Trimesh]] = {name: [] for name in COLORS}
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
        strip = frame.strip(-0.01, depth + 0.02)
        ceiling = ceilings[opening.space_id]
        sill = opening.sill_m or 0.0
        for space_id, band in wall_bands.items():
            hole = band.intersection(strip)
            if hole.is_empty:
                continue
            cut_by_space[space_id].append(strip)
            groups["walls"] += _extrude(hole, 0.0, sill)
            groups["walls"] += _extrude(hole, sill + opening.height_m, ceiling)

    for space_id, band in wall_bands.items():
        cuts = cut_by_space[space_id]
        solid = band.difference(unary_union(cuts)) if cuts else band
        groups["walls"] += _extrude(solid, 0.0, ceilings[space_id])

    for space in floor.spaces:
        groups["floor"] += _extrude(spaces[space.id], -0.05, 0.0)
        groups["ceiling"] += _extrude(spaces[space.id], space.ceiling_m, space.ceiling_m + 0.05)
    for column in floor.columns:
        polygon = footprint_polygon(column.footprint)
        owner = next((s for s in floor.spaces if spaces[s.id].intersects(polygon)), None)
        groups["columns"] += _extrude(polygon, 0.0, owner.ceiling_m if owner else DEFAULT_CEILING_M)
    for item in floor.fixed_objects:
        groups["fixed"] += _extrude(footprint_polygon(item.footprint), 0.0, item.height_m)
    for zone in floor.floor_zones:
        if zone.level_m > 0:
            groups["steps"] += _extrude(Polygon(zone.boundary), 0.0, zone.level_m)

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
