"""Bake the studio tour lighting without movable furniture or changes to the source.
C:/tools/blender-4.3.2/blender.exe -b --factory-startup --disable-autoexec --python-exit-code 1 -P tools/bake_joinus_walk.py -- --samples 192
"""
import json
from pathlib import Path
import sys
import tempfile

import bpy

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "tools"), str(ROOT / "spikes/indoor_lookdev/blender")]
import bake_lightmaps as bake
import render_joinus as tour


def main():
    samples = bake.args().get("samples")
    if not 1 <= samples <= 4096:
        raise ValueError("Expected 1 to 4096 samples")
    bpy.ops.wm.open_mainfile(filepath=str(tour.SOURCE), use_scripts=False, load_ui=False)
    scene = bpy.context.scene
    tour.configure(scene, 4096, samples)
    tour.style_room(scene)
    # The atlas belongs to the exported, unbevelled meshes. A bevel changes the
    # UV boundary even when the model looks identical in a photograph.
    for obj in bake.static_objects():
        for mod in obj.modifiers:
            if mod.name in {"Edge glints", "Plane normals"}:
                mod.show_render = False
        if obj.get("lightmap_atlas") and not obj.data.uv_layers.get(bake.UV1):
            raise ValueError(f"Missing {bake.UV1}: {obj.name}")
    for obj in scene.objects:
        if obj.name.startswith("prop_") and obj.name != "prop_chandelier":
            obj.hide_render = True
            for child in obj.children_recursive:
                child.hide_render = True
    # Keep the fixed chandelier. The shared baker hides the original props collection.
    lamp = scene.objects.get("prop_chandelier")
    if lamp and lamp.name in bpy.data.collections["props"].objects:
        if lamp.name not in scene.collection.objects:
            scene.collection.objects.link(lamp)
        bpy.data.collections["props"].objects.unlink(lamp)
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "None"
    scene.view_settings.exposure = 0
    scene.cycles.use_adaptive_sampling = False
    bake.SIZES = {"A": 4096, "B": 2048}
    bake.BAKE_MARGIN_PX = 6
    work = ROOT / "var/joinus-walk"
    work.mkdir(exist_ok=True, parents=True)
    with tempfile.TemporaryDirectory(dir=work) as folder:
        bake.BAKE = Path(folder)
        print("Walk bake", samples, bake.use_gpu(), flush=True)
        bake.main()
        stats = json.loads((bake.BAKE / "bake_stats.json").read_text(encoding="utf-8"))
        for key, atlas in stats["atlases"].items():
            if not (atlas["coverage_px"] > 0 and atlas["linear_peak_percentiles"]["p99_9"] > 0
                    and atlas["clip_ratio_after_scale"] < .005):
                raise ValueError(f"Invalid lighting on atlas {key}: {atlas}")
        for name in ("lightmap_A.webp", "lightmap_B.webp", "bake_stats.json"):
            (bake.BAKE / name).replace(work / name)
    print("Walk lighting ready", work, flush=True)


if __name__ == "__main__":
    main()
