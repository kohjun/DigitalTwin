"""Capture fixed-room radiance, independent of editable furniture and the camera."""
import json
import sys
import tempfile
from pathlib import Path

import bpy
from mathutils import Vector

sys.path.insert(0, str(Path(__file__).resolve().parent))
import render_joinus as tour


def main():
    bpy.ops.wm.open_mainfile(filepath=str(tour.SOURCE), use_scripts=False, load_ui=False)
    scene = bpy.context.scene
    tour.configure(scene, 1024, 64)
    tour.style_room(scene)
    for obj in scene.objects:
        if obj.name.startswith("prop_") and obj.name != "prop_chandelier":
            obj.hide_render = True
            for child in obj.children_recursive:
                child.hide_render = True
    cam = bpy.data.objects.new("Aisle reflection", bpy.data.cameras.new("Aisle reflection"))
    scene.collection.objects.link(cam)
    scene.camera = cam
    # Centre of Three's equirectangular lookup is +X, image right is -Y in Blender.
    cam.location = (13.52, 10.12, 1.5)
    cam.rotation_euler = Vector((1, 0, 0)).to_track_quat("-Z", "Y").to_euler()
    cam.data.type = "PANO"
    cam.data.panorama_type = "EQUIRECTANGULAR"
    scene.render.resolution_y = 512
    scene.view_settings.exposure = 0
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "None"
    scene.render.image_settings.file_format = "HDR"
    directory = tour.ROOT / "var/joinus-walk"
    directory.mkdir(exist_ok=True, parents=True)
    probes = json.loads((tour.TOUR_FILE.parent / "walkProbes.json").read_text(encoding="utf-8"))
    with tempfile.TemporaryDirectory(dir=directory) as staging:
        for key, pos in probes.items():
            cam.location = pos
            width = 1024 if key == "bar" else 512
            scene.render.resolution_x, scene.render.resolution_y = width, width // 2
            name = "reflection.hdr" if key == "bar" else f"reflection-{key}.hdr"
            pending = Path(staging) / name
            scene.render.filepath = str(pending)
            bpy.ops.render.render(write_still=True)
            if not pending.is_file() or pending.stat().st_size < 10000:
                raise ValueError(f"Missing HDR radiance data for {key}")
        for path in Path(staging).glob("*.hdr"):
            path.replace(directory / path.name)


if __name__ == "__main__":
    main()
