"""Render the actual local catalog GLBs, without modifying them or the venue.

blender -b --factory-startup --disable-autoexec --python-exit-code 1 --python tools/render_joinus_thumbnails.py
"""
import json
from pathlib import Path
import sys

import bpy
from mathutils import Vector

sys.path.insert(0, str(Path(__file__).resolve().parent))
from render_joinus import PROPS, ROOT, STUDIO_CATEGORIES, configure

OUTPUT = ROOT / "var/joinus-studio/catalog"


def render(entry):
    key = entry["id"]
    path = PROPS / entry["glb"]
    if path != PROPS / f"{key}.glb" or path.resolve().parent != PROPS.resolve():
        raise ValueError(f"잘못된 가구 경로: {path}")
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    configure(scene, 288, 32)
    scene.render.resolution_y = 216
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    scene.render.film_transparent = True
    scene.view_settings.exposure = 0
    scene.world = bpy.data.worlds.new("Studio")
    scene.world.color = (.52, .54, .56)
    bpy.ops.import_scene.gltf(filepath=str(path))
    points = [obj.matrix_world @ v.co for obj in scene.objects if obj.type == "MESH"
              for v in obj.data.vertices]

    # Fit projected vertices, not a bounding cube. Tall chairs and wide bars
    # keep the same visual padding without cropping thin legs or foliage.
    direction = Vector((1, -.55, .5) if key == "bar_counter_oak" else (.55, -1, .57))
    rotation = (-direction).to_track_quat("-Z", "Y")
    inverse = rotation.inverted()
    local = [inverse @ point for point in points]
    axes = [tuple(axis) for axis in zip(*local)]
    center = rotation @ Vector([(min(axis) + max(axis)) / 2 for axis in axes])
    width, height, _ = (max(axis) - min(axis) for axis in axes)
    bpy.ops.object.camera_add(location=center + direction * 6, rotation=rotation.to_euler())
    scene.camera = bpy.context.object
    scene.camera.data.type = "ORTHO"
    scene.camera.data.ortho_scale = max(width, height * 4 / 3) * 1.18
    for position, power, size in [((-3, -4, 5), 670, 4), ((3, 2, 4), 440, 3)]:
        offset = Vector(position)
        bpy.ops.object.light_add(type="AREA", location=center + offset,
                                 rotation=(-offset).to_track_quat("-Z", "Y").to_euler())
        light = bpy.context.object.data
        light.energy, light.size = power, size
    scene.render.filepath = str(OUTPUT / f"{key}.png")
    bpy.ops.render.render(write_still=True)


if __name__ == "__main__":
    OUTPUT.mkdir(parents=True, exist_ok=True)
    for item in json.loads((PROPS / "catalog.json").read_text(encoding="utf-8"))["entries"]:
        if item["enabled"] and item["category"] in STUDIO_CATEGORIES:
            render(item)
