"""Phase 2-2 (Blender 4.3.2): 절차 재질 → UV0 반복 타일 텍스처(웹 GLB용)

    C:\\tools\\blender-4.3.2\\blender.exe -b spikes/indoor_lookdev/output/blender/room_source.blend --python spikes/indoor_lookdev/blender/bake_textures.py

glTF는 Blender 절차 노드를 담지 못하므로, 노드(벽돌·노이즈)를 쓰는 재질만 타일 하나 크기로 굽습니다.
- 타일 크기(m)는 플랭크 무늬 주기(길이 L, 행 주기 2W)의 정수배. 90° 회전된 재질은 축을 바꿉니다. 노이즈 결은 주기적이지 않아
  타일 경계에 아주 약한 이음이 생길 수 있습니다(결 대비를 낮춰 둠).
- 맵: basecolor(sRGB, DIFFUSE 색만), orm(R=1, G=거칠기, B=금속성), normal(탄젠트 공간)
- 평면(타일 크기)에 UV_Albedo = 미터 좌표, UV_Bake = 0–1을 주고 UV_Bake로 굽습니다.

출력: output/bake/textures/<재질>_{basecolor,orm,normal}.webp, textures.json(재질별 타일 크기 m)
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import bmesh
import bpy
import numpy as np

SPIKE = Path(__file__).resolve().parents[1]
OUTPUT = SPIKE / "output"
TEX = OUTPUT / "bake" / "textures"
sys.path.insert(0, str(Path(__file__).resolve().parent))
import build_room  # noqa: E402  같은 폴더의 재질 사양(PROP_MATERIALS)

RES = {"floor_lvt": 1024}
DEFAULT_RES = 512


def use_gpu() -> None:
    prefs = bpy.context.preferences.addons["cycles"].preferences
    for kind in ("OPTIX", "CUDA"):
        try:
            prefs.compute_device_type = kind
            devices = prefs.get_devices_for_type(kind)
            if any(d.type == kind for d in devices):
                for d in devices:
                    d.use = d.type == kind
                bpy.context.scene.cycles.device = "GPU"
                return
        except (TypeError, ValueError):
            continue


def tile_size(spec: dict) -> tuple[float, float]:
    kind = spec.get("kind")
    if kind in ("wood_plank", "wood_vertical"):
        length, width = spec.get("plank", [1.2, 0.2])
        rotated = kind == "wood_vertical" or spec.get("rotate", True)
        row = 2 * width
        across = row * max(1, round(length / row))
        return (across, length) if rotated else (length, across)
    return (2.0, 2.0)


def procedural(mat) -> bool:
    return mat.use_nodes and any(n.type in ("TEX_BRICK", "TEX_NOISE") for n in mat.node_tree.nodes)


def tile_plane(tu: float, tv: float):
    mesh = bpy.data.meshes.new("tile")
    bm = bmesh.new()
    verts = [bm.verts.new(co) for co in ((0, 0, 0), (tu, 0, 0), (tu, tv, 0), (0, tv, 0))]
    face = bm.faces.new(verts)
    albedo = bm.loops.layers.uv.new(build_room.UV0)
    bake_uv = bm.loops.layers.uv.new("UV_Bake")
    for loop in face.loops:
        x, y = loop.vert.co.x, loop.vert.co.y
        loop[albedo].uv = (x, y)
        loop[bake_uv].uv = (x / tu, y / tv)
    bm.to_mesh(mesh)
    bm.free()
    mesh.uv_layers.active = mesh.uv_layers["UV_Bake"]
    obj = bpy.data.objects.new("tile", mesh)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def bake_one(obj, mat, kind: str, size: int, colorspace: str) -> np.ndarray:
    image = bpy.data.images.new(f"{mat.name}_{kind}", size, size, alpha=False, float_buffer=True)
    image.colorspace_settings.name = "Linear Rec.709" if colorspace == "linear" else "Non-Color"
    node = mat.node_tree.nodes.get("TX_TARGET") or mat.node_tree.nodes.new("ShaderNodeTexImage")
    node.name = "TX_TARGET"
    node.image = image
    for n in mat.node_tree.nodes:
        n.select = False
    node.select = True
    mat.node_tree.nodes.active = node
    for o in bpy.data.objects:
        o.select_set(False)
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bake = bpy.context.scene.render.bake
    bake.margin = 0
    bake.use_clear = True
    if kind == "basecolor":
        bake.use_pass_direct = False
        bake.use_pass_indirect = False
        bake.use_pass_color = True
        bpy.ops.object.bake(type="DIFFUSE", pass_filter={"COLOR"}, margin=0)
    elif kind == "roughness":
        bpy.ops.object.bake(type="ROUGHNESS", margin=0)
    else:
        bake.normal_space = "TANGENT"
        bpy.ops.object.bake(type="NORMAL", normal_space="TANGENT", margin=0)
    arr = np.empty(size * size * 4, dtype=np.float32)
    image.pixels.foreach_get(arr)
    return arr.reshape(size, size, 4)


def save_webp(rgb: np.ndarray, path: Path, srgb: bool) -> None:
    h, w, _ = rgb.shape
    data = np.clip(rgb, 0.0, 1.0)
    if srgb:
        data = np.where(data <= 0.0031308, data * 12.92, 1.055 * np.power(np.clip(data, 0.0031308, None), 1 / 2.4) - 0.055)
    image = bpy.data.images.new(path.stem, w, h, alpha=False, float_buffer=False)
    image.colorspace_settings.name = "Non-Color"
    image.pixels.foreach_set(np.concatenate([data, np.ones((h, w, 1), np.float32)], axis=2).astype(np.float32).ravel())
    image.filepath_raw = str(path)
    image.file_format = "WEBP"
    image.save(quality=90)


def main() -> int:
    TEX.mkdir(parents=True, exist_ok=True)
    data = json.loads((OUTPUT / "room_parts.json").read_text(encoding="utf-8"))
    specs = {**build_room.PROP_MATERIALS, **data["materials"]}
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    use_gpu()
    scene.cycles.samples = 16
    used = {slot.material for o in bpy.data.objects if o.type == "MESH" for slot in o.material_slots if slot.material}
    result = {}
    for mat in sorted(used, key=lambda m: m.name):
        if not procedural(mat):
            continue
        spec = specs.get(mat.name, {})
        tu, tv = tile_size(spec)
        size = RES.get(mat.name, DEFAULT_RES)
        obj = tile_plane(tu, tv)
        obj.data.materials.append(mat)
        base = bake_one(obj, mat, "basecolor", size, "linear")
        rough = bake_one(obj, mat, "roughness", size, "linear")
        normal = bake_one(obj, mat, "normal", size, "noncolor")
        metallic = float(spec.get("metallic", 0.0))
        orm = np.stack([np.ones_like(rough[..., 0]), rough[..., 0], np.full_like(rough[..., 0], metallic)], axis=2)
        files = {}
        for kind, arr, srgb in (("basecolor", base[..., :3], True), ("orm", orm, False), ("normal", normal[..., :3], False)):
            path = TEX / f"{mat.name}_{kind}.webp"
            save_webp(arr, path, srgb)
            files[kind] = path.name
        result[mat.name] = {"tile_m": [round(tu, 4), round(tv, 4)], "size_px": size, "files": files, "metallic": metallic}
        bpy.data.objects.remove(obj, do_unlink=True)
        print(f"TEXTURE {mat.name} tile {tu:.2f}x{tv:.2f} m {size}px")
    (TEX / "textures.json").write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as error:  # noqa: BLE001
        import traceback

        traceback.print_exc()
        print("TEXTURE_FAILED", error)
        sys.exit(1)
