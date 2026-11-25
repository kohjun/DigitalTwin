"""Phase 2-1 LookDev (Blender 4.3.2): room_source.blend → 참고 사진 시점 테스트 렌더

    C:\\tools\\blender-4.3.2\\blender.exe -b spikes/indoor_lookdev/output/blender/room_source.blend --python spikes/indoor_lookdev/blender/lookdev_renders.py [-- --samples 192 --exposure 0.0 --only cam_photo1]

카메라는 room_parts.json의 cameras(사진 맞춤 추정 시점 4 + 돌하우스 1). 사진은 3:4 세로라 576×768, 돌하우스는 1024×768.
대표 컷(cam_photo1)은 AgX와 Khronos PBR Neutral 두 장을 뽑습니다. 결과: output/lookdev/*.png, output/lookdev/render_log.json
돌하우스는 이름에 'ceiling'이 든 객체(천장판·덕트·레일·에어컨)를 숨깁니다. .blend는 저장하지 않습니다(카메라는 렌더 때만 생성).
"""

from __future__ import annotations

import json
import sys
import time
from pathlib import Path

import bpy
from mathutils import Vector

SPIKE = Path(__file__).resolve().parents[1]
OUTPUT = SPIKE / "output"
OUT = OUTPUT / "lookdev"
COMPARE_CAMERA = "cam_photo1_hall_south"


def args() -> dict:
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    opts = {"samples": 192, "exposure": 0.0, "only": None, "look": "AgX - Medium High Contrast"}
    for i in range(0, len(argv) - 1, 2):
        key = argv[i].lstrip("-")
        opts[key] = type(opts.get(key, "")) (argv[i + 1]) if opts.get(key) is not None else argv[i + 1]
    return opts


def use_gpu() -> str:
    prefs = bpy.context.preferences.addons["cycles"].preferences
    for kind in ("OPTIX", "CUDA"):
        try:
            prefs.compute_device_type = kind
            devices = prefs.get_devices_for_type(kind)
            gpus = [d for d in devices if d.type == kind]
            if gpus:
                for d in devices:
                    d.use = d.type == kind
                bpy.context.scene.cycles.device = "GPU"
                return kind
        except (TypeError, ValueError):
            continue
    bpy.context.scene.cycles.device = "CPU"
    return "CPU"


def set_view(scene, transform: str, look: str, exposure: float) -> str:
    scene.view_settings.view_transform = transform
    applied = "None"
    for candidate in (look, "None"):
        try:
            scene.view_settings.look = candidate
            applied = candidate
            break
        except TypeError:
            continue
    scene.view_settings.exposure = exposure
    scene.view_settings.gamma = 1.0
    return applied


def make_camera(spec: dict):
    data = bpy.data.cameras.get(spec["name"]) or bpy.data.cameras.new(spec["name"])
    data.lens = spec["lens_mm"]
    data.sensor_width = 36.0
    data.sensor_fit = "AUTO"
    data.clip_start = 0.05
    data.clip_end = 200.0
    obj = bpy.data.objects.get(spec["name"]) or bpy.data.objects.new(spec["name"], data)
    if obj.name not in bpy.data.collections["cameras"].objects:
        bpy.data.collections["cameras"].objects.link(obj)
    obj.location = spec["pos"]
    obj.rotation_euler = (Vector(spec["target"]) - Vector(spec["pos"])).to_track_quat("-Z", "Y").to_euler()
    return obj


def main() -> int:
    opts = args()
    OUT.mkdir(parents=True, exist_ok=True)
    data = json.loads((OUTPUT / "room_parts.json").read_text(encoding="utf-8"))
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    device = use_gpu()
    scene.cycles.samples = int(opts["samples"])
    scene.cycles.use_adaptive_sampling = True
    scene.cycles.adaptive_threshold = 0.02
    scene.cycles.use_denoising = True
    scene.cycles.denoiser = "OPENIMAGEDENOISE"
    scene.cycles.max_bounces = 8
    scene.cycles.light_sampling_threshold = 0.01
    scene.render.image_settings.file_format = "PNG"
    scene.render.film_transparent = False
    ceiling_objs = [o for o in bpy.data.objects if "ceiling" in o.name.lower()]
    log = {"device": device, "samples": scene.cycles.samples, "exposure": float(opts["exposure"]), "renders": []}
    for spec in data["cameras"]:
        if opts["only"] and not any(key in spec["name"] for key in opts["only"].split(",")):
            continue
        cam = make_camera(spec)
        scene.camera = cam
        portrait = spec.get("ref_photo") is not None
        scene.render.resolution_x, scene.render.resolution_y = (576, 768) if portrait else (1024, 768)
        scene.render.resolution_percentage = 100
        for obj in ceiling_objs:
            obj.hide_render = bool(spec.get("hide_ceiling"))
        variants = [("AgX", "agx")]
        if spec["name"] == COMPARE_CAMERA:
            variants.append(("Khronos PBR Neutral", "pbrneutral"))
        for transform, tag in variants:
            look = set_view(scene, transform, opts["look"] if transform == "AgX" else "None", float(opts["exposure"]))
            path = OUT / f"{spec['name']}_{tag}.png"
            scene.render.filepath = str(path)
            started = time.time()
            bpy.ops.render.render(write_still=True)
            seconds = round(time.time() - started, 1)
            log["renders"].append({"camera": spec["name"], "view_transform": transform, "look": look, "file": path.name, "seconds": seconds, "ref_photo": spec.get("ref_photo")})
            print(f"LOOKDEV {spec['name']} {transform} {seconds}s -> {path.name}")
    for obj in ceiling_objs:
        obj.hide_render = False
    (OUT / "render_log.json").write_text(json.dumps(log, ensure_ascii=False, indent=2), encoding="utf-8")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as error:  # noqa: BLE001
        import traceback

        traceback.print_exc()
        print("LOOKDEV_FAILED", error)
        sys.exit(1)
