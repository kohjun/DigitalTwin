"""Phase 2-2 (Blender 4.3.2): room_source.blend → 웹 GLB(정적 뼈대, 가구) + lightmap_manifest.json

    C:\\tools\\blender-4.3.2\\blender.exe -b spikes/indoor_lookdev/output/blender/room_source.blend --python spikes/indoor_lookdev/blender/export_glb.py

.blend는 저장하지 않습니다(재질 교체·합치기는 내보내기용 세션에서만).

재질: glTF가 담을 수 있는 형태로 바꿉니다. 절차 재질은 bake_textures.py의 타일(basecolor/orm/normal)을 UV_Albedo(1 UV = 1m)에
Mapping(1/타일 크기) → KHR_texture_transform으로 붙이고, 나머지는 상수(색·거칠기·금속성·발광)로 둡니다.
라이트맵은 glTF 재질에 슬롯이 없어 GLB에 넣지 않고 manifest로 연결합니다(TEXCOORD_1 = UV_Lightmap).

정적 노드 묶음(드로우콜과 천장 토글·라이트맵 매핑을 같이 고려)
- 요소별 유지: floor_sp_*, wall_sp_*, ceiling_sp_*, col_*, floor_fz_* (공간·기둥·무대 단위 검증과 토글)
- 합침: floor_thresholds(A), ceiling_fixtures(B: 덕트·레일·에어컨), fix_bar(A), fix_counter(A), fix_trim(B: 걸레받이·문틀·선반·LED·
  무대 테두리·발걸이·스크린), lamp_fixtures(라이트맵 없음, 천장과 함께 숨김)
한 노드는 아틀라스 하나만 씁니다. 가구는 컬렉션별 빈 노드(prop_tables 등) 아래 개별 노드로 둡니다.

출력: output/web/room_static.glb, room_props.glb, lightmap_A.webp, lightmap_B.webp, collision.json, lightmap_manifest.json
"""

from __future__ import annotations

import json
import shutil
import sys
from pathlib import Path

import bpy

SPIKE = Path(__file__).resolve().parents[1]
OUTPUT = SPIKE / "output"
WEB = OUTPUT / "web"
BAKE = OUTPUT / "bake"
sys.path.insert(0, str(Path(__file__).resolve().parent))
import build_room  # noqa: E402

STATIC_PREFIXES = ("floor", "wall", "ceiling", "col", "fix")
GROUPS = [
    ("floor_thresholds", lambda n: n.startswith("floor_threshold_")),
    ("ceiling_fixtures", lambda n: n.startswith(("ceiling_duct", "ceiling_rail", "ceiling_ac"))),
    ("fix_bar", lambda n: n in ("fix_bar_base", "fix_bar_top")),
    ("fix_counter", lambda n: n in ("fix_counter_base", "fix_counter_top")),
    ("fix_trim", lambda n: n.startswith("fix_") and build_room.atlas_of(n) == "B"),
    ("lamp_fixtures", lambda n: n.startswith("lamp_")),
]
EXPOSURE_EV = 1.5


def export_material(name: str, spec: dict, textures: dict):
    mat = bpy.data.materials.new(name + "__gltf")
    mat.use_nodes = True
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    bsdf = next(n for n in nodes if n.type == "BSDF_PRINCIPLED")
    base = build_room.hex_rgba(spec.get("base", "#808080"))
    bsdf.inputs["Base Color"].default_value = base
    bsdf.inputs["Roughness"].default_value = spec.get("roughness", 0.5)
    bsdf.inputs["Metallic"].default_value = spec.get("metallic", 0.0)
    if spec.get("kind") == "emissive":
        color = build_room.hex_rgba(spec["emission_srgb"]) if spec.get("emission_srgb") else (*build_room.kelvin_rgb(spec.get("emission_cct_k", 6500)), 1.0)
        bsdf.inputs["Emission Color"].default_value = color
        bsdf.inputs["Emission Strength"].default_value = spec.get("strength", 1.0)
    tex = textures.get(name)
    if tex:
        uv = nodes.new("ShaderNodeUVMap")
        uv.uv_map = build_room.UV0
        mapping = nodes.new("ShaderNodeMapping")
        tu, tv = tex["tile_m"]
        mapping.inputs["Scale"].default_value = (1.0 / tu, 1.0 / tv, 1.0)
        links.new(uv.outputs["UV"], mapping.inputs["Vector"])

        def image(kind, colorspace):
            node = nodes.new("ShaderNodeTexImage")
            node.image = bpy.data.images.load(str(BAKE / "textures" / tex["files"][kind]), check_existing=True)
            node.image.colorspace_settings.name = colorspace
            links.new(mapping.outputs["Vector"], node.inputs["Vector"])
            return node

        links.new(image("basecolor", "sRGB").outputs["Color"], bsdf.inputs["Base Color"])
        orm = image("orm", "Non-Color")
        sep = nodes.new("ShaderNodeSeparateColor")
        links.new(orm.outputs["Color"], sep.inputs["Color"])
        links.new(sep.outputs["Green"], bsdf.inputs["Roughness"])
        links.new(sep.outputs["Blue"], bsdf.inputs["Metallic"])
        nmap = nodes.new("ShaderNodeNormalMap")
        nmap.uv_map = build_room.UV0
        links.new(image("normal", "Non-Color").outputs["Color"], nmap.inputs["Color"])
        links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])
    return mat


def join(name: str, objects) -> bpy.types.Object:
    for o in bpy.data.objects:
        o.select_set(False)
    for o in objects:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objects[0]
    if len(objects) > 1:
        bpy.ops.object.join()
    obj = bpy.context.view_layer.objects.active
    obj.name = name
    obj.data.name = name
    return obj


def export(path: Path, objects) -> None:
    for o in bpy.data.objects:
        o.select_set(False)
    for o in objects:
        o.select_set(True)
    kwargs = dict(
        filepath=str(path),
        export_format="GLB",
        use_selection=True,
        export_apply=False,
        export_texcoords=True,
        export_normals=True,
        export_tangents=False,
        export_materials="EXPORT",
        export_image_format="WEBP",
        export_cameras=False,
        export_lights=False,
        export_yup=True,
        export_extras=False,
    )
    try:
        bpy.ops.export_scene.gltf(**kwargs, export_image_quality=88)
    except TypeError:
        bpy.ops.export_scene.gltf(**kwargs)


def main() -> int:
    WEB.mkdir(parents=True, exist_ok=True)
    data = json.loads((OUTPUT / "room_parts.json").read_text(encoding="utf-8"))
    textures = json.loads((BAKE / "textures" / "textures.json").read_text(encoding="utf-8"))
    stats = json.loads((BAKE / "bake_stats.json").read_text(encoding="utf-8"))
    uv_check = json.loads((OUTPUT / "blender" / "uv1_check.json").read_text(encoding="utf-8"))
    specs = {**build_room.PROP_MATERIALS, **data["materials"]}

    # 조명·카메라 객체는 내보내지 않습니다(라이트맵에 구워짐)
    for obj in list(bpy.data.objects):
        if obj.type in ("LIGHT", "CAMERA"):
            bpy.data.objects.remove(obj, do_unlink=True)
    for col in bpy.data.collections:
        col.hide_render = False
        col.hide_viewport = False

    # 재질 교체
    replacements = {}
    for obj in bpy.data.objects:
        if obj.type != "MESH":
            continue
        for slot in obj.material_slots:
            mat = slot.material
            if mat is None:
                continue
            if mat.name not in replacements:
                replacements[mat.name] = export_material(mat.name, specs.get(mat.name, {}), textures)
            slot.material = replacements[mat.name]
    for original, new in replacements.items():
        bpy.data.materials.remove(bpy.data.materials[original])
        new.name = original

    # 정적 묶음
    static_names = [o.name for o in bpy.data.objects if o.type == "MESH" and (o.name.split("_")[0] in STATIC_PREFIXES or o.name.startswith("lamp_"))]
    atlas_of = {name: bpy.data.objects[name].get("lightmap_atlas") for name in static_names}
    used: set[str] = set()
    nodes_atlas: dict[str, str | None] = {}
    for group, pick in GROUPS:
        names = [n for n in static_names if n not in used and pick(n)]
        if not names:
            continue
        atlases = {atlas_of[n] for n in names}
        if len(atlases) > 1:
            raise RuntimeError(f"{group}에 아틀라스가 섞였습니다: {atlases}")
        used.update(names)
        joined = join(group, [bpy.data.objects[n] for n in names])  # 합친 뒤 나머지 객체는 사라집니다
        nodes_atlas[group] = atlases.pop()
        if nodes_atlas[group]:
            joined["lightmap_atlas"] = nodes_atlas[group]
    for name in static_names:
        if name not in used:
            nodes_atlas[name] = atlas_of[name]
    static_objs = [o for o in bpy.data.objects if o.type == "MESH" and o.name in nodes_atlas]

    # 가구: 컬렉션별 빈 노드 아래
    prop_roots = []
    for col in bpy.data.collections["props"].children:
        root = bpy.data.objects.new(col.name, None)
        col.objects.link(root)
        for obj in list(col.objects):
            if obj is root:
                continue
            world = obj.matrix_world.copy()
            obj.parent = root
            obj.matrix_world = world
        prop_roots.append(root)
    prop_objs = [o for col in bpy.data.collections["props"].children for o in col.objects]

    export(WEB / "room_static.glb", static_objs)
    export(WEB / "room_props.glb", prop_objs)
    for row in stats["atlases"].values():
        shutil.copy2(BAKE / row["webp"], WEB / row["webp"])
    shutil.copy2(OUTPUT / "collision.json", WEB / "collision.json")

    ceiling_nodes = sorted(n for n in nodes_atlas if "ceiling" in n.lower())
    manifest = {
        "version": 1,
        "units": "m",
        "coordinates": "glTF Y-up. venue (x, y, 높이 h) = glTF (x, h, -y)",
        "glb": {"static": "room_static.glb", "props": "room_props.glb"},
        "collision": "collision.json",
        "lightmaps": {
            atlas: {
                "file": row["webp"],
                "size_px": row["size_px"],
                "uv": "TEXCOORD_1",
                "three": {"channel": 1, "flipY": False, "colorSpace": "srgb", "lightMapIntensity": row["three_lightMapIntensity"]},
                "encoding": "sRGB 8bit, value = clamp(linear_diffuse_light × scale, 0, 1)",
                "scale": row["scale"],
                "clip_ratio_unscaled": row["clip_ratio_unscaled"],
                "clip_ratio_after_scale": row["clip_ratio_after_scale"],
                "uv_usage": uv_check.get(atlas, {}).get("usage"),
                "min_island_gap_px": uv_check.get(atlas, {}).get("min_gap_px"),
                "texel_cm": row["texel_cm"],
            }
            for atlas, row in stats["atlases"].items()
        },
        "meshes": {name: atlas for name, atlas in sorted(nodes_atlas.items()) if atlas},
        "unbaked": sorted(name for name, atlas in nodes_atlas.items() if not atlas),
        "hide_in_dollhouse": ceiling_nodes + sorted(name for name in nodes_atlas if name.startswith("lamp_")),
        "props_hidden_during_bake": [r.name for r in prop_roots],
        "three": {
            "note": "r155+: lightmap은 조도로 더해지고 확산 BRDF(색/π)를 거칩니다. Blender DIFFUSE(색 제외) 값을 그대로 재현하려면 lightMapIntensity = π / scale",
            "toneMapping": "AgXToneMapping",
            "toneMappingExposure": round(2 ** EXPOSURE_EV, 4),
            "outputColorSpace": "srgb",
            "props_lighting": "가구는 라이트맵이 없습니다. 환경광·반구광 등으로 따로 비춥니다",
        },
        "blender_lookdev": {"view_transform": "AgX", "look": "AgX - Medium High Contrast", "exposure_ev": EXPOSURE_EV},
        "textures": {name: {"tile_m": t["tile_m"], "size_px": t["size_px"]} for name, t in textures.items()},
    }
    (WEB / "lightmap_manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"EXPORT static nodes {len(static_objs)} (ceiling {len(ceiling_nodes)}), prop roots {len(prop_roots)}, prop objects {len(prop_objs) - len(prop_roots)}")
    for path in sorted(WEB.iterdir()):
        print(f"EXPORT FILE {path.name} {path.stat().st_size / 1e6:.2f} MB")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as error:  # noqa: BLE001
        import traceback

        traceback.print_exc()
        print("EXPORT_FAILED", error)
        sys.exit(1)
