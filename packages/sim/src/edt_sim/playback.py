"""브라우저 재생용 파일을 씁니다. 형식은 docs/04-simulation-design.md 13절을 따릅니다."""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
from edt_domain.geometry import footprint_polygon, installation_base, queue_positions
from edt_domain.schema import OpenService, RectFootprint
from shapely.geometry import Polygon
from shapely.ops import unary_union

from .model import State
from .runner import NULL_COORD, Case, RunResult

CHUNK_FRAMES = 600
CUTAWAY_HEIGHT_M = 1.1


def _coords(ring) -> list[list[float]]:
    return [[round(x, 3), round(y, 3)] for x, y in list(ring.coords)[:-1]]


def _polygon(polygon: Polygon) -> dict:
    return {"exterior": _coords(polygon.exterior), "holes": [_coords(r) for r in polygon.interiors]}


def _polygons(geometry) -> list[dict]:
    if geometry is None or geometry.is_empty:
        return []
    parts = [geometry] if isinstance(geometry, Polygon) else list(geometry.geoms)
    return [_polygon(p) for p in parts if isinstance(p, Polygon)]


def build_scene(case: Case, result: RunResult) -> dict:
    floor = case.venue.floors[0]
    space = result.space

    # 벽과 기둥은 내부가 보이도록 낮게 잘라서 그립니다.
    fixed = [
        {"id": c.id, "polygon": _polygon(footprint_polygon(c.footprint)), "height_m": CUTAWAY_HEIGHT_M}
        for c in floor.columns
    ]
    fixed += [
        {"id": f.id, "polygon": _polygon(footprint_polygon(f.footprint)), "height_m": f.height_m}
        for f in floor.fixed_objects
    ]
    blocked = [_polygon(Polygon(z.boundary)) for z in floor.no_go_zones]
    blocked += [_polygon(Polygon(z.boundary)) for z in floor.floor_zones if not z.walkable]

    objects, queues, areas = [], [], []
    for obj in case.layout.objects:
        entry: dict = {
            "id": obj.id,
            "type": obj.type,
            "label": obj.label,
            "polygon": _polygon(footprint_polygon(obj.footprint)),
            "height_m": obj.height_m,
            "blocks_walking": obj.blocks_walking,
            "model_preset": obj.model_preset,
            "color": obj.color,
            "model_asset_id": obj.model_asset_id,
        }
        if obj.mount_offset_m or obj.support_zone_id:
            entry["base_m"] = installation_base(floor, obj)
        if isinstance(obj.footprint, RectFootprint):
            entry["center"] = [round(obj.footprint.center[0], 3), round(obj.footprint.center[1], 3)]
            entry["size"] = [round(obj.footprint.size[0], 3), round(obj.footprint.size[1], 3)]
            entry["rotation_deg"] = round(obj.footprint.rotation_deg, 2)
        objects.append(entry)
        if isinstance(obj.service, OpenService):
            areas.append({"id": obj.id, "polygon": _polygon(Polygon(obj.service.area))})
        elif obj.service is not None:
            queues.append({"id": obj.id, "points": [[round(x, 3), round(y, 3)] for x, y in queue_positions(obj.service.queue)]})

    staff = [
        {
            "id": s.id,
            "role": s.role,
            "assigned_object": s.assigned_object,
            "position": [round(s.position[0], 3), round(s.position[1], 3)],
        }
        for s in case.layout.staff
    ]
    zones = [
        {"id": z.id, "label": z.label, "points": [[round(x, 3), round(y, 3)] for x, y in z.polygon]}
        for z in case.layout.zones
    ]

    levels = [z for z in floor.floor_zones if z.slope or z.survey or any(z.height_range)]
    recesses = [Polygon(z.boundary) for z in levels if z.height_range[0] < 0 or z.slope or z.survey]
    scene = {
        "bounds": [round(v, 3) for v in space.walkable.bounds],
        "walkable": _polygon(space.walkable),
        "walls": _polygons(space.walls),
        "wall_height_m": CUTAWAY_HEIGHT_M,
        "fixed": fixed,
        "blocked": blocked,
        "objects": objects,
        "queues": queues,
        "open_areas": areas,
        "staff": staff,
        "zones": zones,
        "portals": [
            {"id": p.opening_id, "is_entry": p.is_entry, "is_exit": p.is_exit, "apron": _polygon(p.apron)}
            for p in space.portals
        ],
    }
    if levels:
        scene["floor_levels"] = [z.model_dump(mode="json") for z in levels]
    if space.closed_doors:
        scene["closed_doors"] = [door.model_dump(mode="json") for door in space.closed_doors]
    if recesses:
        scene["floor_panels"] = _polygons(space.walkable.difference(unary_union(recesses)))
    return scene


def write_playback(out_dir: Path | str, case: Case, result: RunResult) -> Path:
    root = Path(out_dir)
    root.mkdir(parents=True, exist_ok=True)
    for stale in root.glob("traj_*.bin"):
        stale.unlink()

    frames = result.positions.shape[0]
    chunks = []
    for index, start in enumerate(range(0, frames, CHUNK_FRAMES)):
        name = f"traj_{index:04d}.bin"
        end = min(start + CHUNK_FRAMES, frames)
        (root / name).write_bytes(result.positions[start:end].tobytes() + result.states[start:end].tobytes())
        chunks.append(name)

    density = None
    if result.density is not None:
        grid = result.density
        # 셀당 1바이트, 0.1명/㎡ 단위입니다.
        scaled = np.clip(np.rint(grid.values * 10), 0, 255).astype(np.uint8)
        (root / "density.bin").write_bytes(scaled.tobytes())
        density = {
            "file": "density.bin",
            "frames": scaled.shape[0],
            "ny": scaled.shape[1],
            "nx": scaled.shape[2],
            "cell_m": grid.cell_m,
            "origin": grid.origin,
            "frame_s": grid.frame_s,
        }

    manifest = {
        "version": 1,
        "tick_s": result.tick_s,
        "n_agents": result.positions.shape[1],
        "n_frames": frames,
        "chunk_frames": CHUNK_FRAMES,
        "chunks": chunks,
        "null_coord": NULL_COORD,
        "clock_start": case.demand.arrival.gate_open,
        "density": density,
        "state_names": [s.name.lower() for s in State if s <= State.GONE or "event" in result.summary],
        "scene": build_scene(case, result),
        "summary": result.summary,
        "conversations": result.conversations,
    }
    if "event" in result.summary:
        manifest["event"] = {**result.summary["event"], "intervals": result.event_intervals, "chats": result.event_chats}
    path = root / "manifest.json"
    path.write_text(json.dumps(manifest, ensure_ascii=False), encoding="utf-8")
    return path
