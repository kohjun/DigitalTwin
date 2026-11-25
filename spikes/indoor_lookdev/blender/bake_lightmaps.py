"""Phase 2-2 (Blender 4.3.2): room_source.blend → 라이트맵 베이크(아틀라스 A 2048, B 1024)

    C:\\tools\\blender-4.3.2\\blender.exe -b spikes/indoor_lookdev/output/blender/room_source.blend --python spikes/indoor_lookdev/blender/bake_lightmaps.py [-- --samples 512]

1. props 컬렉션을 숨기고(hide_render) 정적 메시만 대상으로, 아틀라스마다 DIFFUSE(직접+간접, 색 제외)를 float 이미지에 굽습니다.
   UV는 UV_Lightmap(활성 UV), 재질은 UV_Albedo를 명시적으로 읽으므로 활성 UV를 바꿔도 모양은 같습니다.
2. 컴포지터 Denoise(OIDN, HDR)로 노이즈를 지웁니다(베이크 자체에는 디노이저가 없음).
3. 섬 안 픽셀(베이크한 곳, alpha)만으로 밝기 분포와 1.0 초과(8비트 잘림) 비율을 잽니다.
4. 상위 99.9% 밝기가 1.0이 되도록 scale을 곱하고(어두운 펍이라 대개 1보다 큼 → 8비트 정밀도 확보), sRGB로 인코딩해
   8비트 WebP로 저장합니다. Three.js(r155+, lightmap = 조도)에서는 lightMapIntensity = π / scale, texture.colorSpace = SRGB,
   channel = 1, flipY = false로 씁니다.

출력: output/bake/lightmap_{A,B}.webp, lightmap_{A,B}_raw.exr(디노이즈 전), lightmap_{A,B}_dn.exr, bake_stats.json
"""

from __future__ import annotations

import json
import math
import sys
import time
from pathlib import Path

import bmesh
import bpy
import numpy as np

SPIKE = Path(__file__).resolve().parents[1]
OUTPUT = SPIKE / "output"
BAKE = OUTPUT / "bake"
UV1 = "UV_Lightmap"
SIZES = {"A": 2048, "B": 1024}
BAKE_MARGIN_PX = 3  # 섬 사이 최소 간격(A 8.2px, B 7.2px)의 절반보다 작게
TARGET_PERCENTILE = 99.9


def args() -> dict:
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    opts = {"samples": 512}
    for i in range(0, len(argv) - 1, 2):
        opts[argv[i].lstrip("-")] = int(argv[i + 1])
    return opts


def use_gpu() -> str:
    prefs = bpy.context.preferences.addons["cycles"].preferences
    for kind in ("OPTIX", "CUDA"):
        try:
            prefs.compute_device_type = kind
            devices = prefs.get_devices_for_type(kind)
            if any(d.type == kind for d in devices):
                for d in devices:
                    d.use = d.type == kind
                bpy.context.scene.cycles.device = "GPU"
                return kind
        except (TypeError, ValueError):
            continue
    bpy.context.scene.cycles.device = "CPU"
    return "CPU"


def static_objects():
    return [o for o in bpy.data.objects if o.type == "MESH" and o.name.split("_")[0] in ("floor", "wall", "ceiling", "col", "fix")]


def bake_atlas(atlas: str, objects, size: int) -> bpy.types.Image:
    image = bpy.data.images.new(f"lightmap_{atlas}", size, size, alpha=True, float_buffer=True)
    image.generated_color = (0.0, 0.0, 0.0, 0.0)
    mats = {slot.material for o in objects for slot in o.material_slots if slot.material}
    for mat in mats:
        nodes = mat.node_tree.nodes
        node = nodes.get("LM_TARGET") or nodes.new("ShaderNodeTexImage")
        node.name = "LM_TARGET"
        node.image = image
        for n in nodes:
            n.select = False
        node.select = True
        nodes.active = node
    for obj in bpy.data.objects:
        obj.select_set(False)
    for obj in objects:
        obj.data.uv_layers.active = obj.data.uv_layers[UV1]
        obj.select_set(True)
    bpy.context.view_layer.objects.active = objects[0]
    bake = bpy.context.scene.render.bake
    bake.use_pass_direct = True
    bake.use_pass_indirect = True
    bake.use_pass_color = False
    bake.margin = BAKE_MARGIN_PX
    bake.margin_type = "EXTEND"
    bake.use_clear = True
    bake.target = "IMAGE_TEXTURES"
    bpy.ops.object.bake(type="DIFFUSE", pass_filter={"DIRECT", "INDIRECT"}, margin=BAKE_MARGIN_PX, use_clear=True)
    return image


def pixels(image) -> np.ndarray:
    arr = np.empty(image.size[0] * image.size[1] * 4, dtype=np.float32)
    image.pixels.foreach_get(arr)
    return arr.reshape(image.size[1], image.size[0], 4)


def save_exr(image, path: Path) -> None:
    image.filepath_raw = str(path)
    image.file_format = "OPEN_EXR"
    image.save()


def denoise(path_in: Path, path_out: Path, size: int) -> np.ndarray:
    """컴포지터 Denoise(OIDN)로 EXR을 디노이즈합니다. 렌더는 Workbench로 최소 비용만 씁니다."""
    scene = bpy.context.scene
    engine = scene.render.engine
    scene.render.engine = "BLENDER_WORKBENCH"
    scene.render.resolution_x = scene.render.resolution_y = size
    scene.render.resolution_percentage = 100
    scene.use_nodes = True
    tree = scene.node_tree
    tree.nodes.clear()
    source = bpy.data.images.load(str(path_in), check_existing=False)
    image_node = tree.nodes.new("CompositorNodeImage")
    image_node.image = source
    dn = tree.nodes.new("CompositorNodeDenoise")
    dn.use_hdr = True
    dn.prefilter = "NONE"
    out = tree.nodes.new("CompositorNodeOutputFile")
    out.base_path = str(path_out.parent)
    out.format.file_format = "OPEN_EXR"
    out.format.color_depth = "32"
    out.file_slots[0].path = path_out.stem + "_"
    comp = tree.nodes.new("CompositorNodeComposite")
    tree.links.new(image_node.outputs["Image"], dn.inputs["Image"])
    tree.links.new(dn.outputs["Image"], out.inputs[0])
    tree.links.new(dn.outputs["Image"], comp.inputs["Image"])
    bpy.ops.render.render(write_still=False)
    written = sorted(path_out.parent.glob(path_out.stem + "_*.exr"))[-1]
    written.replace(path_out)
    scene.render.engine = engine
    result = bpy.data.images.load(str(path_out), check_existing=False)
    return pixels(result)


def srgb_encode(linear: np.ndarray) -> np.ndarray:
    return np.where(linear <= 0.0031308, linear * 12.92, 1.055 * np.power(np.clip(linear, 0.0031308, None), 1 / 2.4) - 0.055)


def save_webp(rgb01: np.ndarray, alpha: np.ndarray, path: Path) -> None:
    h, w, _ = rgb01.shape
    image = bpy.data.images.new(path.stem + "_8bit", w, h, alpha=False, float_buffer=False)
    image.colorspace_settings.name = "Non-Color"  # 이미 sRGB로 인코딩한 값을 그대로 씁니다
    rgba = np.concatenate([rgb01, np.ones((h, w, 1), dtype=np.float32)], axis=2)
    image.pixels.foreach_set(rgba.astype(np.float32).ravel())
    image.filepath_raw = str(path)
    image.file_format = "WEBP"
    bpy.context.scene.render.image_settings.quality = 92
    image.save(quality=92)


def world_area(objects) -> float:
    total = 0.0
    for obj in objects:
        bm = bmesh.new()
        bm.from_mesh(obj.data)
        total += sum(f.calc_area() for f in bm.faces)
        bm.free()
    return total


def uv_usage(objects) -> float:
    total = 0.0
    for obj in objects:
        bm = bmesh.new()
        bm.from_mesh(obj.data)
        uv = bm.loops.layers.uv[UV1]
        for f in bm.faces:
            pts = [l[uv].uv for l in f.loops]
            total += abs(sum(pts[i].x * pts[(i + 1) % len(pts)].y - pts[(i + 1) % len(pts)].x * pts[i].y for i in range(len(pts)))) / 2
        bm.free()
    return total


def main() -> int:
    opts = args()
    BAKE.mkdir(parents=True, exist_ok=True)
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    device = use_gpu()
    scene.cycles.samples = opts["samples"]
    scene.cycles.use_denoising = False
    scene.cycles.max_bounces = 8
    bpy.data.collections["props"].hide_render = True
    statics = static_objects()
    stats = {"device": device, "samples": opts["samples"], "bake_type": "DIFFUSE", "passes": ["DIRECT", "INDIRECT"], "color_pass": False, "props_hidden": True, "bake_margin_px": BAKE_MARGIN_PX, "atlases": {}}
    for atlas, size in SIZES.items():
        objects = [o for o in statics if o.get("lightmap_atlas") == atlas]
        started = time.time()
        image = bake_atlas(atlas, objects, size)
        bake_seconds = round(time.time() - started, 1)
        raw_path = BAKE / f"lightmap_{atlas}_raw.exr"
        save_exr(image, raw_path)
        raw = pixels(image)
        mask = raw[..., 3] > 0.5
        started = time.time()
        dn = denoise(raw_path, BAKE / f"lightmap_{atlas}_dn.exr", size)
        denoise_seconds = round(time.time() - started, 1)
        rgb = np.clip(dn[..., :3], 0.0, None)
        peak = rgb.max(axis=2)[mask]
        p50, p99, p999, pmax = (float(np.percentile(peak, q)) for q in (50, 99, TARGET_PERCENTILE, 100))
        clip_before = float((peak > 1.0).mean())
        scale = 1.0 / p999 if p999 > 0 else 1.0
        clip_after = float((peak * scale > 1.0).mean())
        encoded = srgb_encode(np.clip(rgb * scale, 0.0, 1.0))
        encoded[~mask] = 0.0
        webp = BAKE / f"lightmap_{atlas}.webp"
        save_webp(encoded.astype(np.float32), mask, webp)
        area = world_area(objects)
        usage = uv_usage(objects)
        texel_cm = 100.0 / math.sqrt(usage * size * size / area) if usage and area else None
        stats["atlases"][atlas] = {
            "size_px": size,
            "objects": [o.name for o in objects],
            "bake_seconds": bake_seconds,
            "denoise_seconds": denoise_seconds,
            "coverage_px": int(mask.sum()),
            "linear_peak_percentiles": {"p50": round(p50, 4), "p99": round(p99, 4), "p99_9": round(p999, 4), "max": round(pmax, 4)},
            "clip_ratio_unscaled": round(clip_before, 5),
            "scale": round(scale, 5),
            "clip_ratio_after_scale": round(clip_after, 5),
            "three_lightMapIntensity": round(math.pi / scale, 5),
            "uv_usage": round(usage, 4),
            "world_area_m2": round(area, 1),
            "texel_cm": round(texel_cm, 2) if texel_cm else None,
            "webp": webp.name,
            "webp_bytes": webp.stat().st_size,
        }
        print(f"BAKE {atlas} {size}px bake {bake_seconds}s denoise {denoise_seconds}s p99.9={p999:.4f} clip>1 {clip_before:.3%} scale {scale:.3f} -> clip {clip_after:.3%} texel {texel_cm:.2f}cm webp {webp.stat().st_size / 1e6:.2f}MB")
    (BAKE / "bake_stats.json").write_text(json.dumps(stats, ensure_ascii=False, indent=2), encoding="utf-8")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as error:  # noqa: BLE001
        import traceback

        traceback.print_exc()
        print("BAKE_FAILED", error)
        sys.exit(1)
