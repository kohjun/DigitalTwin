"""
Blender 헤드리스 CLI용 외부 3D 소품(.glb / .fbx / .obj / .blend) 정규화 스크립트.

기능:
1. 입력 모델 로드(.glb, .gltf, .fbx, .obj, .blend) 및 불필요한 카메라/조명 제거
2. 모든 부모-자식 변환을 확정(Apply Transform)한 뒤 전체 바운딩 박스 계산
3. 목표 높이(--height) 또는 목표 가로(--width) 기준으로 실측 미터(m) 스케일 정규화
4. 원점을 바닥 중앙 (0, 0, 0)으로 정확히 정렬 (min_z = 0, center_x = 0, center_y = 0)
5. 삼각형 수가 --max-tris(기본 3,000)를 초과하면 COLLAPSE Decimate로 경량화
6. apps/web/public/assets/props/<id>.glb 로 깔끔한 glTF 바이너리 내보내기
7. (--register-preset 지정 시) apps/web/public/assets/props/catalog.json 에 자동 등록

실행 예시:
  blender --background --python tools/normalize_prop_glb.py -- ^
    --input downloads/cafe_chair.fbx ^
    --id cafe_chair_wood ^
    --height 0.82 ^
    --max-tris 2500 ^
    --register-preset chair_wood ^
    --label "유럽 카페 우드 체어"
"""

from __future__ import annotations

import argparse
import json
import math
import os
import sys
from pathlib import Path

import bpy  # type: ignore[import-not-found]
from mathutils import Matrix, Vector  # type: ignore[import-not-found]


def parse_args() -> argparse.Namespace:
    argv = sys.argv
    if "--" in argv:
        argv = argv[argv.index("--") + 1 :]
    else:
        argv = []

    parser = argparse.ArgumentParser(
        description="TurboSquid/Blender 외부 소품을 바닥 원점(0,0,0)·실측(m)·경량 삼각형 수로 정규화해 GLB로 내보냅니다.",
    )
    parser.add_argument("--input", required=True, help="입력 3D 파일 경로 (.glb, .gltf, .fbx, .obj, .blend)")
    parser.add_argument("--id", required=True, help="출력 소품 ID (출력 파일명: <id>.glb)")
    parser.add_argument(
        "--out-dir",
        default="apps/web/public/assets/props",
        help="출력 GLB 폴더 경로 (기본: apps/web/public/assets/props)",
    )
    parser.add_argument("--height", type=float, default=None, help="목표 높이 (m, Blender Z축 / Three.js Y축)")
    parser.add_argument("--width", type=float, default=None, help="목표 가로 폭 (m, X축)")
    parser.add_argument("--depth", type=float, default=None, help="목표 깊이 (m, Y축)")
    parser.add_argument(
        "--stretch",
        action="store_true",
        help="height/width/depth 중 둘 이상을 지정했을 때 비율 유지 대신 비균등 맞춤 적용",
    )
    parser.add_argument("--rotate-z", type=float, default=0.0, help="정면 방향 보정 Z축 회전각(도)")
    parser.add_argument("--max-tris", type=int, default=3000, help="목표 최대 삼각형 수 (기본: 3000)")
    parser.add_argument("--label", default=None, help="catalog.json 표시 이름")
    parser.add_argument("--category", default="decor", help="catalog.json 카테고리 (seating/tables/bar/stage/game/decor)")
    parser.add_argument(
        "--register-preset",
        action="append",
        default=[],
        help="catalog.json에 자동 연결할 프리셋 ID (복수 지정 가능, 예: --register-preset chair_wood)",
    )
    parser.add_argument(
        "--register-object-id",
        action="append",
        default=[],
        help="catalog.json에 자동 연결할 특정 오브젝트 ID (예: --register-object-id food_bar)",
    )
    parser.add_argument("--wash-tint", default=None, help="수채화 셰이더 추가 안료 틴트 HEX (예: #C49565)")
    parser.add_argument("--source", default="Normalized External GLB", help="출처/라이선스 메모")
    return parser.parse_args(argv)


def clear_scene() -> None:
    bpy.ops.wm.read_factory_settings(use_empty=True)


def import_model(input_path: Path) -> None:
    ext = input_path.suffix.lower()
    if ext in (".glb", ".gltf"):
        bpy.ops.import_scene.gltf(filepath=str(input_path))
    elif ext == ".fbx":
        bpy.ops.import_scene.fbx(filepath=str(input_path))
    elif ext == ".obj":
        if hasattr(bpy.ops.wm, "obj_import"):
            bpy.ops.wm.obj_import(filepath=str(input_path))
        else:
            bpy.ops.import_scene.obj(filepath=str(input_path))
    elif ext == ".blend":
        with bpy.data.libraries.load(str(input_path), link=False) as (data_from, data_to):
            data_to.objects = list(data_from.objects)
        scene = bpy.context.scene
        for obj in data_to.objects:
            if obj is not None:
                scene.collection.objects.link(obj)
    else:
        raise ValueError(f"지원하지 않는 입력 형식입니다: {ext} (.glb, .gltf, .fbx, .obj, .blend 지원)")


def collect_meshes() -> list[bpy.types.Object]:
    return [obj for obj in bpy.context.scene.objects if obj.type == "MESH" and obj.data and len(obj.data.vertices) > 0]


def cleanup_non_mesh_objects() -> None:
    # 부모 변환을 월드 행렬로 고정한 뒤 카메라·조명·빈 오브젝트 정리
    bpy.context.view_layer.update()
    meshes = collect_meshes()
    for m in meshes:
        world = m.matrix_world.copy()
        m.parent = None
        m.matrix_world = world

    for obj in list(bpy.context.scene.objects):
        if obj.type != "MESH":
            bpy.data.objects.remove(obj, do_unlink=True)


def compute_world_bounds(meshes: list[bpy.types.Object]) -> tuple[Vector, Vector]:
    bpy.context.view_layer.update()
    min_v = Vector((math.inf, math.inf, math.inf))
    max_v = Vector((-math.inf, -math.inf, -math.inf))
    for obj in meshes:
        for corner in obj.bound_box:
            wc = obj.matrix_world @ Vector(corner)
            min_v.x = min(min_v.x, wc.x)
            min_v.y = min(min_v.y, wc.y)
            min_v.z = min(min_v.z, wc.z)
            max_v.x = max(max_v.x, wc.x)
            max_v.y = max(max_v.y, wc.y)
            max_v.z = max(max_v.z, wc.z)
    return min_v, max_v


def count_triangles(meshes: list[bpy.types.Object]) -> int:
    depsgraph = bpy.context.evaluated_depsgraph_get()
    total = 0
    for obj in meshes:
        ev = obj.evaluated_get(depsgraph)
        me = ev.to_mesh()
        me.calc_loop_triangles()
        total += len(me.loop_triangles)
        ev.to_mesh_clear()
    return total


def bake_transforms(meshes: list[bpy.types.Object]) -> None:
    bpy.ops.object.select_all(action="DESELECT")
    for obj in meshes:
        obj.select_set(True)
    if meshes:
        bpy.context.view_layer.objects.active = meshes[0]
        bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)


def normalize_geometry(
    meshes: list[bpy.types.Object],
    target_w: float | None,
    target_d: float | None,
    target_h: float | None,
    rotate_z_deg: float,
    stretch: bool,
) -> tuple[float, float, float]:
    # 1. 선택적 정면 방향 회전 적용
    if abs(rotate_z_deg) > 1e-4:
        rot_m = Matrix.Rotation(math.radians(rotate_z_deg), 4, "Z")
        for obj in meshes:
            obj.matrix_world = rot_m @ obj.matrix_world

    # 2. 현재 바운딩 박스 측정
    min_v, max_v = compute_world_bounds(meshes)
    size = max_v - min_v
    cx = (min_v.x + max_v.x) * 0.5
    cy = (min_v.y + max_v.y) * 0.5
    min_z = min_v.z

    # 3. 바닥 중앙을 임시 원점으로 이동
    shift_m = Matrix.Translation(Vector((-cx, -cy, -min_z)))
    for obj in meshes:
        obj.matrix_world = shift_m @ obj.matrix_world

    # 4. 목표 실측 스케일 계산
    sx = sy = sz = 1.0
    if stretch and sum(v is not None for v in (target_w, target_d, target_h)) >= 2:
        if target_w and size.x > 1e-5:
            sx = target_w / size.x
        if target_d and size.y > 1e-5:
            sy = target_d / size.y
        if target_h and size.z > 1e-5:
            sz = target_h / size.z
    else:
        if target_h and size.z > 1e-5:
            sx = sy = sz = target_h / size.z
        elif target_w and size.x > 1e-5:
            sx = sy = sz = target_w / size.x
        elif target_d and size.y > 1e-5:
            sx = sy = sz = target_d / size.y

    scale_m = Matrix.Diagonal((sx, sy, sz, 1.0))
    for obj in meshes:
        obj.matrix_world = scale_m @ obj.matrix_world

    # 5. 최종 미세 바닥 중앙 재정렬 및 트랜스폼 확정
    min2, max2 = compute_world_bounds(meshes)
    fix_m = Matrix.Translation(Vector((-(min2.x + max2.x) * 0.5, -(min2.y + max2.y) * 0.5, -min2.z)))
    for obj in meshes:
        obj.matrix_world = fix_m @ obj.matrix_world

    bake_transforms(meshes)
    min_f, max_f = compute_world_bounds(meshes)
    final_size = max_f - min_f
    return (round(final_size.x, 3), round(final_size.y, 3), round(final_size.z, 3))


def decimate_if_needed(meshes: list[bpy.types.Object], max_tris: int) -> tuple[int, int]:
    before = count_triangles(meshes)
    if max_tris <= 0 or before <= max_tris:
        return before, before

    ratio = max(0.05, min(0.98, max_tris / float(before)))
    bpy.ops.object.select_all(action="DESELECT")
    for obj in meshes:
        bpy.context.view_layer.objects.active = obj
        obj.select_set(True)
        mod = obj.modifiers.new(name="EDT_Decimate", type="DECIMATE")
        mod.decimate_type = "COLLAPSE"
        mod.ratio = ratio
        mod.use_collapse_triangulate = True
        bpy.ops.object.modifier_apply(modifier=mod.name)
        obj.select_set(False)

    after = count_triangles(meshes)
    return before, after


def update_catalog_json(
    out_dir: Path,
    prop_id: str,
    glb_filename: str,
    final_size: tuple[float, float, float],
    args: argparse.Namespace,
) -> None:
    catalog_path = out_dir / "catalog.json"
    if catalog_path.exists():
        doc = json.loads(catalog_path.read_text(encoding="utf-8"))
    else:
        doc = {"version": 1, "entries": []}

    entries: list[dict] = doc.setdefault("entries", [])
    new_entry = {
        "id": prop_id,
        "label": args.label or prop_id,
        "category": args.category,
        "presets": list(dict.fromkeys(args.register_preset)),
        "objectIds": list(dict.fromkeys(args.register_object_id)),
        "glb": glb_filename,
        "enabled": True,
        "targetSizeM": [final_size[0], final_size[1], final_size[2]],
        "rotationDeg": 0,
        "washTint": args.wash_tint,
        "edgeThresholdDeg": 30,
        "source": args.source,
    }
    if not new_entry["objectIds"]:
        del new_entry["objectIds"]

    replaced = False
    for idx, existing in enumerate(entries):
        if existing.get("id") == prop_id:
            entries[idx] = {**existing, **new_entry}
            replaced = True
            break
    if not replaced:
        entries.append(new_entry)

    catalog_path.write_text(json.dumps(doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"[normalize_prop_glb] catalog.json 업데이트 완료: {catalog_path}")


def export_normalized_scene(
    out_path: Path, *, width: float | None, depth: float | None, height: float | None,
    rotate_z: float = 0.0, stretch: bool = False, max_tris: int = 3000,
) -> tuple[tuple[float, float, float], int, int]:
    """Normalize the current Blender scene and export a Y-up GLB."""
    cleanup_non_mesh_objects()
    meshes = collect_meshes()
    if not meshes:
        raise RuntimeError("입력 파일에서 유효한 메시 오브젝트를 찾지 못했습니다.")

    final_size = normalize_geometry(
        meshes=meshes,
        target_w=width,
        target_d=depth,
        target_h=height,
        rotate_z_deg=rotate_z,
        stretch=stretch,
    )
    tris_before, tris_after = decimate_if_needed(meshes, max_tris)

    bpy.ops.export_scene.gltf(
        filepath=str(out_path),
        export_format="GLB",
        use_selection=False,
        export_apply=True,
        export_yup=True,
        export_normals=True,
        export_texcoords=True,
        export_materials="EXPORT",
        export_lights=False,
        export_cameras=False,
    )
    return final_size, tris_before, tris_after


def main() -> None:
    args = parse_args()
    input_path = Path(args.input).resolve()
    if not input_path.exists():
        raise FileNotFoundError(f"입력 파일을 찾을 수 없습니다: {input_path}")

    out_dir = Path(args.out_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    glb_filename = f"{args.id}.glb"
    out_path = out_dir / glb_filename

    clear_scene()
    import_model(input_path)
    final_size, tris_before, tris_after = export_normalized_scene(
        out_path, width=args.width, depth=args.depth, height=args.height,
        rotate_z=args.rotate_z, stretch=args.stretch, max_tris=args.max_tris,
    )

    size_kb = os.path.getsize(out_path) / 1024.0
    print(
        f"[normalize_prop_glb] 완료: {out_path}\n"
        f"  - 정규화 크기 (W×D×H): {final_size[0]:.3f}m × {final_size[1]:.3f}m × {final_size[2]:.3f}m (바닥 원점 0,0,0)\n"
        f"  - 삼각형 수: {tris_before:,} → {tris_after:,} (목표 ≤ {args.max_tris:,})\n"
        f"  - 파일 크기: {size_kb:.1f} KB"
    )

    if args.register_preset or args.register_object_id:
        update_catalog_json(out_dir, args.id, glb_filename, final_size, args)


if __name__ == "__main__":
    main()
