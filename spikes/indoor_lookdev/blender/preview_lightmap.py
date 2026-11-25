"""내보낸 GLB + 라이트맵을 새 장면에 다시 불러와 '알베도 × 라이트맵 ÷ scale'만으로 렌더합니다(웹 뷰어와 같은 계산).

    C:\\tools\\blender-4.3.2\\blender.exe -b --factory-startup --python spikes/indoor_lookdev/blender/preview_lightmap.py

GLB의 TEXCOORD_1과 라이트맵 이미지 방향(glTF v 뒤집기 포함)이 맞는지 Cycles LookDev와 비교하려는 확인용입니다.
반사(스페큘러)와 가구는 없습니다. 결과: output/lookdev/preview_lightmap_photo1.png(웹 배포 폴더 output/web에는 두지 않음)
"""

from __future__ import annotations

import json
from pathlib import Path

import bpy
from mathutils import Vector

SPIKE = Path(__file__).resolve().parents[1]
WEB = SPIKE / "output" / "web"


def main() -> int:
    manifest = json.loads((WEB / "lightmap_manifest.json").read_text(encoding="utf-8"))
    parts = json.loads((SPIKE / "output" / "room_parts.json").read_text(encoding="utf-8"))
    for obj in list(bpy.data.objects):
        bpy.data.objects.remove(obj, do_unlink=True)
    bpy.ops.import_scene.gltf(filepath=str(WEB / manifest["glb"]["static"]))
    images = {atlas: bpy.data.images.load(str(WEB / row["file"])) for atlas, row in manifest["lightmaps"].items()}
    for img in images.values():
        img.colorspace_settings.name = "sRGB"  # sRGB로 인코딩된 8비트 → 선형으로 복원
    for obj in [o for o in bpy.data.objects if o.type == "MESH"]:
        atlas = manifest["meshes"].get(obj.name)
        if not atlas:
            continue
        scale = manifest["lightmaps"][atlas]["scale"]
        uv1 = obj.data.uv_layers[1].name
        for slot in obj.material_slots:
            src = slot.material
            mat = bpy.data.materials.new(f"{src.name}_lm_{atlas}")
            mat.use_nodes = True
            nodes, links = mat.node_tree.nodes, mat.node_tree.links
            nodes.clear()
            out = nodes.new("ShaderNodeOutputMaterial")
            emit = nodes.new("ShaderNodeEmission")
            uvn = nodes.new("ShaderNodeUVMap")
            uvn.uv_map = uv1
            lm = nodes.new("ShaderNodeTexImage")
            lm.image = images[atlas]
            lm.interpolation = "Linear"
            links.new(uvn.outputs["UV"], lm.inputs["Vector"])
            mul = nodes.new("ShaderNodeMix")
            mul.data_type = "RGBA"
            mul.blend_type = "MULTIPLY"
            mul.inputs["Factor"].default_value = 1.0
            colors = [i for i in mul.inputs if i.type == "RGBA"]
            result = [o for o in mul.outputs if o.type == "RGBA"][0]
            bsdf = next((n for n in src.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
            base_link = bsdf.inputs["Base Color"].links[0] if bsdf and bsdf.inputs["Base Color"].links else None
            if base_link:
                tex = nodes.new("ShaderNodeTexImage")
                tex.image = base_link.from_node.image if base_link.from_node.type == "TEX_IMAGE" else None
                uv0 = nodes.new("ShaderNodeUVMap")
                uv0.uv_map = obj.data.uv_layers[0].name
                mapping = nodes.new("ShaderNodeMapping")
                src_map = next((n for n in src.node_tree.nodes if n.type == "MAPPING"), None)
                if src_map:
                    for key in ("Location", "Rotation", "Scale"):
                        mapping.inputs[key].default_value = src_map.inputs[key].default_value
                links.new(uv0.outputs["UV"], mapping.inputs["Vector"])
                links.new(mapping.outputs["Vector"], tex.inputs["Vector"])
                links.new(tex.outputs["Color"], colors[0])
            else:
                colors[0].default_value = bsdf.inputs["Base Color"].default_value if bsdf else (0.5, 0.5, 0.5, 1)
            links.new(lm.outputs["Color"], colors[1])
            links.new(result, emit.inputs["Color"])
            emit.inputs["Strength"].default_value = 1.0 / scale
            links.new(emit.outputs["Emission"], out.inputs["Surface"])
            slot.material = mat
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.samples = 16
    scene.cycles.device = "CPU"
    scene.world = bpy.data.worlds.new("black")
    scene.view_settings.view_transform = "AgX"
    scene.view_settings.look = "AgX - Medium High Contrast"
    scene.view_settings.exposure = manifest["blender_lookdev"]["exposure_ev"]
    cam_spec = next(c for c in parts["cameras"] if c["name"] == "cam_photo1_hall_south")
    cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
    scene.collection.objects.link(cam)
    cam.data.lens = cam_spec["lens_mm"]
    cam.data.sensor_width = 36.0
    # glTF Y-up으로 들어왔으므로 venue (x, y, h) → Blender 가져오기 후 (x, y, h)로 돌아옵니다(가져오기가 Y-up→Z-up 변환)
    cam.location = cam_spec["pos"]
    cam.rotation_euler = (Vector(cam_spec["target"]) - Vector(cam_spec["pos"])).to_track_quat("-Z", "Y").to_euler()
    scene.camera = cam
    scene.render.resolution_x, scene.render.resolution_y = 576, 768
    scene.render.filepath = str(SPIKE / "output" / "lookdev" / "preview_lightmap_photo1.png")
    bpy.ops.render.render(write_still=True)
    print("PREVIEW done")
    return 0


if __name__ == "__main__":
    import sys

    try:
        sys.exit(main())
    except Exception as error:  # noqa: BLE001
        import traceback

        traceback.print_exc()
        print("PREVIEW_FAILED", error)
        sys.exit(1)
