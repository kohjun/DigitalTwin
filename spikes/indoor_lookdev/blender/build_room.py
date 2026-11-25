"""Phase 2-1 (Blender 4.3.2): room_parts.json → room_source.blend

    C:\\tools\\blender-4.3.2\\blender.exe -b --factory-startup --python spikes/indoor_lookdev/blender/build_room.py

입력: output/room_parts.json(p2_room_parts.py), config/style_spec.json은 room_parts의 materials로 이미 반영됨
출력: output/blender/room_source.blend, output/blender/build_report.json, output/blender/uv1_islands.json(UV1 겹침 교차 검사용)

컬렉션(단계별로 켜고 끄기 위해 나눔)
- static/{floor,wall,ceiling,col,fix}: 고정 뼈대. UV0(UV_Albedo, 1 UV = 1 m 박스 투영) + UV1(UV_Lightmap, 공용 아틀라스)
- props/prop_*: 가변 가구. 라이트맵 베이크 때 숨김(hide_render). UV0만
- lights/{lights_track,lights_pendant,lights_accent,lights_room,lamps}: Blender 조명과 조명 기구 메시(lamp_*)
- cameras: lookdev_renders.py가 채움

bpy·bmesh·mathutils와 표준 라이브러리만 씁니다(Blender 내장 Python 3.11).
"""

from __future__ import annotations

import json
import math
import sys
from pathlib import Path

import bmesh
import bpy
from mathutils import Matrix, Vector
from mathutils.geometry import tessellate_polygon

SPIKE = Path(__file__).resolve().parents[1]
OUTPUT = SPIKE / "output"
BLEND_DIR = OUTPUT / "blender"
UV0, UV1 = "UV_Albedo", "UV_Lightmap"
LIGHTMAP_MARGIN = {"A": 0.002, "B": 0.0035}  # 섬마다 붙는 비율 여백. 섬 사이 간격은 2배: A 2048px → 약 8px, B 1024px → 약 7px
# 라이트맵 아틀라스: A = 큰 면(2048px), B = 섬이 많은 작은 마감재(1024px).
TRIM_PREFIXES = ("fix_baseboard", "fix_doorframe", "fix_fz", "ceiling_duct", "ceiling_rail", "ceiling_ac", "fix_counter_shelf", "fix_bar_footrail", "fix_screen")
ATLASES = {"A": 2048, "B": 1024}


def atlas_of(name: str) -> str:
    return "B" if name.startswith(TRIM_PREFIXES) else "A"


# 색 ---------------------------------------------------------------------------------


def srgb_to_linear(value: float) -> float:
    return value / 12.92 if value <= 0.04045 else ((value + 0.055) / 1.055) ** 2.4


def hex_rgba(text: str, alpha: float = 1.0) -> tuple[float, float, float, float]:
    text = text.lstrip("#")
    r, g, b = (int(text[i : i + 2], 16) / 255 for i in (0, 2, 4))
    return (srgb_to_linear(r), srgb_to_linear(g), srgb_to_linear(b), alpha)


def kelvin_rgb(kelvin: float) -> tuple[float, float, float]:
    """흑체 색(Tanner Helland 근사) → 선형 RGB, 최대값 1로 정규화."""
    t = kelvin / 100.0
    r = 255.0 if t <= 66 else 329.698727446 * ((t - 60) ** -0.1332047592)
    g = 99.4708025861 * math.log(t) - 161.1195681661 if t <= 66 else 288.1221695283 * ((t - 60) ** -0.0755148492)
    b = 255.0 if t >= 66 else (0.0 if t <= 19 else 138.5177312231 * math.log(t - 10) - 305.0447927307)
    rgb = [srgb_to_linear(max(0.0, min(255.0, c)) / 255.0) for c in (r, g, b)]
    top = max(rgb)
    return tuple(c / top for c in rgb)


# 장면·컬렉션 ---------------------------------------------------------------------------


def reset_scene() -> None:
    for obj in list(bpy.data.objects):
        bpy.data.objects.remove(obj, do_unlink=True)
    for block in (bpy.data.meshes, bpy.data.materials, bpy.data.lights, bpy.data.cameras):
        for item in list(block):
            block.remove(item)


def collection(name: str, parent=None):
    col = bpy.data.collections.get(name) or bpy.data.collections.new(name)
    parent = parent or bpy.context.scene.collection
    if col.name not in [c.name for c in parent.children]:
        parent.children.link(col)
    return col


# 재질 ---------------------------------------------------------------------------------


class Materials:
    def __init__(self, specs: dict):
        self.specs = specs
        self.cache: dict[str, bpy.types.Material] = {}

    def get(self, key: str) -> bpy.types.Material:
        if key in self.cache:
            return self.cache[key]
        spec = self.specs.get(key) or PROP_MATERIALS.get(key) or {"kind": "plain", "base": "#808080", "roughness": 0.5}
        mat = bpy.data.materials.new(key)
        mat.use_nodes = True
        build_material(mat, spec)
        self.cache[key] = mat
        return mat


def _mix_rgba(nodes, blend="MULTIPLY"):
    node = nodes.new("ShaderNodeMix")
    node.data_type = "RGBA"
    node.blend_type = blend
    colors = [i for i in node.inputs if i.type == "RGBA"]
    out = [o for o in node.outputs if o.type == "RGBA"][0]
    return node, node.inputs["Factor"], colors[0], colors[1], out


def build_material(mat, spec: dict) -> None:
    nt = mat.node_tree
    nodes, links = nt.nodes, nt.links
    bsdf = next(n for n in nodes if n.type == "BSDF_PRINCIPLED")
    kind = spec.get("kind", "plain")
    base = hex_rgba(spec.get("base", "#808080"))
    bsdf.inputs["Base Color"].default_value = base
    bsdf.inputs["Roughness"].default_value = spec.get("roughness", 0.5)
    bsdf.inputs["Metallic"].default_value = spec.get("metallic", 0.0)

    def uv_vector(rotate_deg=0.0):
        uvnode = nodes.new("ShaderNodeUVMap")
        uvnode.uv_map = UV0
        if not rotate_deg:
            return uvnode.outputs["UV"]
        mapping = nodes.new("ShaderNodeMapping")
        mapping.inputs["Rotation"].default_value = (0.0, 0.0, math.radians(rotate_deg))
        links.new(uvnode.outputs["UV"], mapping.inputs["Vector"])
        return mapping.outputs["Vector"]

    if kind in ("wood_plank", "wood_vertical"):
        length, width = spec.get("plank", [1.2, 0.2])
        vec = uv_vector(90.0 if kind == "wood_vertical" or spec.get("rotate", True) else 0.0)
        brick = nodes.new("ShaderNodeTexBrick")
        brick.offset = 0.5
        brick.offset_frequency = 2
        links.new(vec, brick.inputs["Vector"])
        brick.inputs["Scale"].default_value = 1.0
        brick.inputs["Brick Width"].default_value = length
        brick.inputs["Row Height"].default_value = width
        brick.inputs["Mortar Size"].default_value = spec.get("groove", 0.003)
        brick.inputs["Mortar Smooth"].default_value = 0.3
        brick.inputs["Bias"].default_value = 0.0
        variation = spec.get("variation", 0.18)
        light = tuple(min(1.0, c * (1 + variation)) for c in base[:3]) + (1.0,)
        dark = tuple(c * (1 - variation) for c in base[:3]) + (1.0,)
        brick.inputs["Color1"].default_value = light
        brick.inputs["Color2"].default_value = dark
        brick.inputs["Mortar"].default_value = tuple(c * 0.4 for c in base[:3]) + (1.0,)
        # 나뭇결: 플랭크 길이 방향(벽돌 X)으로 길게 늘린 노이즈 줄무늬. 범프에는 넣지 않습니다(물결무늬 방지).
        stretch = nodes.new("ShaderNodeMapping")
        stretch.inputs["Scale"].default_value = (2.0, 60.0, 1.0)
        links.new(vec, stretch.inputs["Vector"])
        wave = nodes.new("ShaderNodeTexNoise")
        links.new(stretch.outputs["Vector"], wave.inputs["Vector"])
        wave.inputs["Scale"].default_value = 1.0
        wave.inputs["Detail"].default_value = 6.0
        wave.inputs["Roughness"].default_value = 0.55
        ramp = nodes.new("ShaderNodeValToRGB")
        g0, g1 = spec.get("grain", [0.82, 1.08])
        ramp.color_ramp.elements[0].color = (g0, g0, g0, 1)
        ramp.color_ramp.elements[1].color = (g1, g1, g1, 1)
        links.new(wave.outputs["Fac"], ramp.inputs["Fac"])
        mix, fac, a, b, out = _mix_rgba(nodes, "MULTIPLY")
        fac.default_value = 1.0
        links.new(brick.outputs["Color"], a)
        links.new(ramp.outputs["Color"], b)
        links.new(out, bsdf.inputs["Base Color"])
        rough = nodes.new("ShaderNodeMapRange")
        links.new(wave.outputs["Fac"], rough.inputs["Value"])
        r0 = spec.get("roughness", 0.5)
        rough.inputs["To Min"].default_value = max(0.05, r0 - 0.08)
        rough.inputs["To Max"].default_value = min(1.0, r0 + 0.1)
        links.new(rough.outputs["Result"], bsdf.inputs["Roughness"])
        bump = nodes.new("ShaderNodeBump")
        bump.inputs["Strength"].default_value = spec.get("bump", 0.35)
        bump.inputs["Distance"].default_value = 0.002
        height = nodes.new("ShaderNodeMath")
        height.operation = "MULTIPLY"
        links.new(brick.outputs["Fac"], height.inputs[0])
        height.inputs[1].default_value = -1.0
        links.new(height.outputs["Value"], bump.inputs["Height"])
        links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])
    elif kind in ("paint", "spiral_duct"):
        noise = nodes.new("ShaderNodeTexNoise")
        links.new(uv_vector(), noise.inputs["Vector"])
        noise.inputs["Scale"].default_value = 40.0 if kind == "paint" else 18.0
        noise.inputs["Detail"].default_value = 8.0
        bump = nodes.new("ShaderNodeBump")
        bump.inputs["Strength"].default_value = 0.08
        bump.inputs["Distance"].default_value = 0.001
        links.new(noise.outputs["Fac"], bump.inputs["Height"])
        links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])
        rough = nodes.new("ShaderNodeMapRange")
        links.new(noise.outputs["Fac"], rough.inputs["Value"])
        r0 = spec.get("roughness", 0.8)
        rough.inputs["To Min"].default_value = max(0.05, r0 - 0.06)
        rough.inputs["To Max"].default_value = min(1.0, r0 + 0.06)
        links.new(rough.outputs["Result"], bsdf.inputs["Roughness"])
    elif kind == "emissive":
        bb = nodes.new("ShaderNodeBlackbody")
        bb.inputs["Temperature"].default_value = spec.get("emission_cct_k", 6500)
        if spec.get("emission_srgb"):
            bsdf.inputs["Emission Color"].default_value = hex_rgba(spec["emission_srgb"])
        else:
            links.new(bb.outputs["Color"], bsdf.inputs["Emission Color"])
        bsdf.inputs["Emission Strength"].default_value = spec.get("strength", 1.0)
    elif kind == "glass":
        bsdf.inputs["Transmission Weight"].default_value = 1.0
        bsdf.inputs["Roughness"].default_value = spec.get("roughness", 0.05)
    mat.diffuse_color = base  # 뷰포트 색


PROP_MATERIALS = {
    "prop_oak": {"kind": "wood_plank", "base": "#8a5a32", "roughness": 0.5, "plank": [2.2, 0.25], "groove": 0.0, "rotate": False},
    "prop_steel_black": {"kind": "metal", "base": "#1a1a1a", "roughness": 0.45, "metallic": 0.7},
    "prop_bentwood": {"kind": "plain", "base": "#1e1712", "roughness": 0.5},
    "prop_felt": {"kind": "paint", "base": "#2c3e52", "roughness": 0.92},
    "prop_leather_black": {"kind": "plain", "base": "#141414", "roughness": 0.42},
    "prop_walnut": {"kind": "wood_plank", "base": "#4a2a18", "roughness": 0.45, "plank": [2.8, 0.3], "groove": 0.0, "rotate": False},
    "prop_billiard_cloth": {"kind": "paint", "base": "#1f5fd0", "roughness": 0.9},
    "prop_cabinet_black": {"kind": "plain", "base": "#111113", "roughness": 0.35},
    "prop_cabinet_white": {"kind": "plain", "base": "#e8e8ea", "roughness": 0.35},
    "prop_screen_blue": {"kind": "emissive", "base": "#101010", "emission_srgb": "#5aa0ff", "strength": 4.0},
    "prop_neon_blue": {"kind": "emissive", "base": "#101010", "emission_srgb": "#2f4dff", "strength": 25.0},
    "prop_neon_pink": {"kind": "emissive", "base": "#101010", "emission_srgb": "#ff3fd0", "strength": 25.0},
    "prop_dart_face": {"kind": "emissive", "base": "#101010", "emission_srgb": "#7a4dff", "strength": 8.0},
    "prop_candle": {"kind": "plain", "base": "#f2eee4", "roughness": 0.6},
    "prop_flame": {"kind": "emissive", "base": "#000000", "emission_cct_k": 2000, "strength": 40.0},
    "lamp_edison": {"kind": "emissive", "base": "#000000", "emission_cct_k": 2400, "strength": 30.0},
    "lamp_globe": {"kind": "metal", "base": "#b87333", "roughness": 0.18, "metallic": 1.0},
    "lamp_led_blue": {"kind": "emissive", "base": "#000000", "emission_srgb": "#2f4dff", "strength": 35.0},
    "lamp_cord": {"kind": "plain", "base": "#0c0c0c", "roughness": 0.6},
}


# 메시 ---------------------------------------------------------------------------------


def bm_extrusion(bm, rings, z0, z1) -> None:
    """구멍 있는 단면(외곽 반시계, 구멍 시계)을 z0–z1로 돌출. 노멀은 나중에 한꺼번에 정렬."""
    if z1 - z0 < 1e-5 or not rings or len(rings[0]) < 3:
        return
    bottom = [[bm.verts.new((x, y, z0)) for x, y in ring] for ring in rings]
    top = [[bm.verts.new((x, y, z1)) for x, y in ring] for ring in rings]
    flat_b = [v for ring in bottom for v in ring]
    flat_t = [v for ring in top for v in ring]
    tris = tessellate_polygon([[Vector((x, y, 0.0)) for x, y in ring] for ring in rings])
    for a, b, c in tris:
        for face in ((flat_t[a], flat_t[b], flat_t[c]), (flat_b[c], flat_b[b], flat_b[a])):
            try:
                bm.faces.new(face)
            except ValueError:
                pass
    for ring_b, ring_t in zip(bottom, top, strict=True):
        n = len(ring_b)
        for k in range(n):
            j = (k + 1) % n
            try:
                bm.faces.new((ring_b[k], ring_b[j], ring_t[j], ring_t[k]))
            except ValueError:
                pass


def bm_profile(bm, profile: dict) -> None:
    """세로 단면(문틀 등)을 수평 법선 방향으로 돌출. 점 (t, z): t는 origin에서 u 방향 거리, z는 높이."""
    ox, oy = profile["origin"]
    ux, uy = profile["u"]
    nx, ny = profile["n"]
    pts = profile["points"]
    sides = []
    for d in (profile["d0"], profile["d1"]):
        sides.append([bm.verts.new((ox + ux * t + nx * d, oy + uy * t + ny * d, z)) for t, z in pts])
    tris = tessellate_polygon([[Vector((t, z, 0.0)) for t, z in pts]])
    for a, b, c in tris:
        for face in ((sides[1][a], sides[1][b], sides[1][c]), (sides[0][c], sides[0][b], sides[0][a])):
            try:
                bm.faces.new(face)
            except ValueError:
                pass
    n = len(pts)
    for k in range(n):
        j = (k + 1) % n
        try:
            bm.faces.new((sides[0][k], sides[0][j], sides[1][j], sides[1][k]))
        except ValueError:
            pass


def bm_primitive(bm, prim: dict) -> None:
    kind = prim["type"]
    if kind == "box":
        cx, cy, cz = prim["center"]
        sx, sy, sz = prim["size"]
        result = bmesh.ops.create_cube(bm, size=1.0)
        bmesh.ops.scale(bm, vec=(sx, sy, sz), verts=result["verts"])
        bmesh.ops.translate(bm, vec=(cx, cy, cz), verts=result["verts"])
    elif kind in ("cylinder", "bar"):
        a, b = Vector(prim["a"]), Vector(prim["b"])
        axis = b - a
        length = axis.length
        if kind == "cylinder":
            result = bmesh.ops.create_cone(bm, cap_ends=True, segments=24, radius1=prim["radius"], radius2=prim["radius"], depth=length)
        else:
            result = bmesh.ops.create_cube(bm, size=1.0)
            bmesh.ops.scale(bm, vec=(prim["width"], prim["height"], length), verts=result["verts"])
        rot = axis.to_track_quat("Z", "Y").to_matrix().to_4x4()
        bmesh.ops.transform(bm, matrix=Matrix.Translation((a + b) / 2) @ rot, verts=result["verts"])


def orient_outward(bm) -> int:
    """연결 성분마다 부호 있는 부피를 재서 음수(안팎 뒤집힘)면 면을 뒤집습니다. 뒤집은 성분 수를 돌려줍니다.

    recalc_face_normals는 성분마다 휴리스틱으로 바깥을 고르는데, 벽 단면이 겹쳐 비다양체가 된 곳에서
    성분 전체를 안쪽으로 뒤집는 일이 있습니다(홀–사무실 칸막이). 렌더는 양면이라 티가 안 나지만 라이트맵 베이크는
    법선 쪽 빛만 구우므로 그 면이 검게 구워집니다.
    """
    bm.faces.ensure_lookup_table()
    seen: set[int] = set()
    flipped = 0
    for start in bm.faces:
        if start.index in seen:
            continue
        stack, comp = [start], []
        seen.add(start.index)
        while stack:
            face = stack.pop()
            comp.append(face)
            for edge in face.edges:
                for other in edge.link_faces:
                    if other.index not in seen:
                        seen.add(other.index)
                        stack.append(other)
        volume = sum(f.calc_center_median().dot(f.normal) * f.calc_area() for f in comp) / 3.0
        if volume < -1e-6:
            bmesh.ops.reverse_faces(bm, faces=comp)
            flipped += 1
    return flipped


FLIPPED_COMPONENTS: dict[str, int] = {}


def finish_bmesh(bm, merge=True, name: str = "") -> None:
    if merge:
        bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
        bmesh.ops.dissolve_degenerate(bm, dist=1e-5, edges=bm.edges)
        bmesh.ops.delete(bm, geom=[f for f in bm.faces if f.calc_area() < 1e-8], context="FACES")
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    flipped = orient_outward(bm)
    if flipped:
        FLIPPED_COMPONENTS[name] = FLIPPED_COMPONENTS.get(name, 0) + flipped
    if merge:
        bmesh.ops.dissolve_limit(bm, angle_limit=math.radians(0.5), use_dissolve_boundaries=False, verts=bm.verts, edges=bm.edges, delimit={"NORMAL"})
        bmesh.ops.delete(bm, geom=[f for f in bm.faces if f.calc_area() < 1e-8], context="FACES")


def cull_hidden(bm, category: str, name: str) -> None:
    """어느 시점에서도 안 보이는 면을 지웁니다(라이트맵 낭비 방지).

    바닥판: 윗면만 남김(무대 단 제외). 천장판: 아랫면만 남김(돌하우스에서는 천장을 숨김).
    벽·기둥·고정 시설: 바닥(z≈0)에 닿은 아랫면.
    """
    if not bm.faces:
        return
    zmin = min(v.co.z for v in bm.verts)
    if category == "floor" and (name.startswith("floor_sp") or name.startswith("floor_threshold")):
        doomed = [f for f in bm.faces if f.normal.z < 0.9]
    elif category == "ceiling" and name.startswith("ceiling_sp"):
        doomed = [f for f in bm.faces if f.normal.z > -0.9]
    elif category in ("wall", "col", "fix") and abs(zmin) < 1e-4:
        doomed = [f for f in bm.faces if f.normal.z < -0.9 and all(abs(v.co.z) < 1e-4 for v in f.verts)]
    else:
        doomed = []
    if doomed:
        bmesh.ops.delete(bm, geom=doomed, context="FACES")


def box_project(bm) -> None:
    """UV0: 면 법선의 주축으로 투영. 1 UV = 1 m(월드 좌표 그대로)."""
    uv = bm.loops.layers.uv.get(UV0) or bm.loops.layers.uv.new(UV0)
    for face in bm.faces:
        n = face.normal
        axis = max(range(3), key=lambda i: abs(n[i]))
        for loop in face.loops:
            co = loop.vert.co
            loop[uv].uv = (co.x, co.y) if axis == 2 else ((co.y, co.z) if axis == 0 else (co.x, co.z))


def new_object(name: str, bm, material, col, smooth=False):
    mesh = bpy.data.meshes.new(name)
    box_project(bm)
    bm.to_mesh(mesh)
    bm.free()
    mesh.materials.append(material)
    for poly in mesh.polygons:
        poly.use_smooth = smooth
    obj = bpy.data.objects.new(name, mesh)
    col.objects.link(obj)
    return obj


# 가구 모델(매개변수) ------------------------------------------------------------------------


class Builder:
    """여러 재질 슬롯을 가진 가구 하나를 bmesh로 조립합니다(로컬 좌표, 앞 = +x)."""

    def __init__(self):
        self.bm = bmesh.new()
        self.slots: list[str] = []

    def _slot(self, mat: str) -> int:
        if mat not in self.slots:
            self.slots.append(mat)
        return self.slots.index(mat)

    def _tag(self, geom, mat):
        index = self._slot(mat)
        for f in {f for v in geom["verts"] for f in v.link_faces}:
            f.material_index = index

    def box(self, mat, center, size, rot_z=0.0):
        r = bmesh.ops.create_cube(self.bm, size=1.0)
        bmesh.ops.scale(self.bm, vec=size, verts=r["verts"])
        bmesh.ops.rotate(self.bm, cent=(0, 0, 0), matrix=Matrix.Rotation(rot_z, 3, "Z"), verts=r["verts"])
        bmesh.ops.translate(self.bm, vec=center, verts=r["verts"])
        self._tag(r, mat)

    def cyl(self, mat, center, radius, height, segments=20, scale=(1, 1), radius2=None):
        r = bmesh.ops.create_cone(self.bm, cap_ends=True, segments=segments, radius1=radius, radius2=radius if radius2 is None else radius2, depth=height)
        bmesh.ops.scale(self.bm, vec=(scale[0], scale[1], 1.0), verts=r["verts"])
        bmesh.ops.translate(self.bm, vec=center, verts=r["verts"])
        self._tag(r, mat)

    def rod(self, mat, a, b, radius, segments=8):
        a, b = Vector(a), Vector(b)
        r = bmesh.ops.create_cone(self.bm, cap_ends=True, segments=segments, radius1=radius, radius2=radius, depth=(b - a).length)
        bmesh.ops.transform(self.bm, matrix=Matrix.Translation((a + b) / 2) @ (b - a).to_track_quat("Z", "Y").to_matrix().to_4x4(), verts=r["verts"])
        self._tag(r, mat)

    def torus(self, mat, center, major, minor, rot=(0, 0, 0), arc=360, segments=24):
        verts = []
        rings = []
        steps = max(4, int(segments * arc / 360))
        for i in range(steps + 1 if arc < 360 else steps):
            t = math.radians(arc) * i / steps
            ring = []
            for j in range(8):
                p = math.tau * j / 8
                ring.append(self.bm.verts.new(((major + minor * math.cos(p)) * math.cos(t), (major + minor * math.cos(p)) * math.sin(t), minor * math.sin(p))))
            rings.append(ring)
            verts += ring
        pairs = list(zip(rings, rings[1:], strict=False)) + ([(rings[-1], rings[0])] if arc >= 360 else [])
        faces = []
        for r0, r1 in pairs:
            for j in range(8):
                faces.append(self.bm.faces.new((r0[j], r0[(j + 1) % 8], r1[(j + 1) % 8], r1[j])))
        m = Matrix.Translation(center) @ (Matrix.Rotation(rot[2], 4, "Z") @ Matrix.Rotation(rot[1], 4, "Y") @ Matrix.Rotation(rot[0], 4, "X"))
        bmesh.ops.transform(self.bm, matrix=m, verts=verts)
        index = self._slot(mat)
        for f in faces:
            f.material_index = index

    def finish(self, name, mats: Materials, col, location, rot_deg=0.0, smooth=True):
        bmesh.ops.recalc_face_normals(self.bm, faces=self.bm.faces)
        mesh = bpy.data.meshes.new(name)
        box_project(self.bm)
        self.bm.to_mesh(mesh)
        self.bm.free()
        for slot in self.slots:
            mesh.materials.append(mats.get(slot))
        for poly in mesh.polygons:
            poly.use_smooth = smooth
        obj = bpy.data.objects.new(name, mesh)
        obj.location = (location[0], location[1], 0.0)
        obj.rotation_euler = (0.0, 0.0, math.radians(rot_deg))
        col.objects.link(obj)
        return obj


def model(item: dict, mats: Materials, col):
    b = Builder()
    m = item["model"]
    rot = item.get("rotation_deg", item.get("facing_deg", 0.0))
    if m == "long_table":
        length, width = item["size"]
        h = item.get("height", 0.76)
        b.box("prop_oak", (0, 0, h - 0.02), (length, width, 0.04))
        for sx in (-1, 1):
            for sy in (-1, 1):
                b.box("prop_steel_black", (sx * (length / 2 - 0.08), sy * (width / 2 - 0.08), (h - 0.04) / 2), (0.045, 0.045, h - 0.04))
            b.box("prop_steel_black", (sx * (length / 2 - 0.08), 0, 0.12), (0.03, width - 0.16, 0.03))
        b.box("prop_steel_black", (0, 0, h - 0.07), (length - 0.16, width - 0.16, 0.03))
    elif m == "bentwood_chair":
        b.cyl("prop_bentwood", (0, 0, 0.45), 0.2, 0.03)
        for i in range(4):
            a = math.tau * (i + 0.5) / 4
            b.rod("prop_bentwood", (0.15 * math.cos(a), 0.15 * math.sin(a), 0.44), (0.19 * math.cos(a), 0.19 * math.sin(a), 0.0), 0.012)
        b.torus("prop_bentwood", (-0.2, 0, 0.72), 0.19, 0.012, rot=(math.pi / 2, 0, math.pi / 2), arc=200)
        b.rod("prop_bentwood", (-0.19, -0.17, 0.45), (-0.2, -0.17, 0.72), 0.012)
        b.rod("prop_bentwood", (-0.19, 0.17, 0.45), (-0.2, 0.17, 0.72), 0.012)
        b.torus("prop_bentwood", (0, 0, 0.22), 0.16, 0.008)
    elif m in ("bar_stool", "arcade_stool"):
        seat = 0.75 if m == "bar_stool" else 0.5
        b.cyl("prop_oak" if m == "bar_stool" else "prop_leather_black", (0, 0, seat), 0.17, 0.05)
        for i in range(4):
            a = math.tau * (i + 0.5) / 4
            b.rod("prop_steel_black", (0.1 * math.cos(a), 0.1 * math.sin(a), seat - 0.03), (0.17 * math.cos(a), 0.17 * math.sin(a), 0.0), 0.012)
        b.torus("prop_steel_black", (0, 0, seat * 0.4), 0.14, 0.01)
    elif m == "armchair":
        b.box("prop_leather_black", (0, 0, 0.42), (0.52, 0.52, 0.1))
        # 등받이: 뒤쪽(-x)으로 감싸는 곡면 패널(조각 7개), 높이 0.47–0.85
        for i in range(7):
            a = math.pi / 2 + math.pi * i / 6
            b.box("prop_leather_black", (0.26 * math.cos(a), 0.26 * math.sin(a), 0.66), (0.05, 0.14, 0.38), rot_z=a)
        for sx in (-1, 1):
            for sy in (-1, 1):
                b.rod("prop_steel_black", (sx * 0.2, sy * 0.2, 0.38), (sx * 0.24, sy * 0.24, 0.0), 0.012)
    elif m == "round_high_table":
        d = item.get("diameter", 0.6)
        h = item.get("height", 1.05)
        b.cyl("prop_cabinet_black", (0, 0, h - 0.015), d / 2 + 0.05, 0.03, segments=32)
        b.cyl("prop_steel_black", (0, 0, (h - 0.03) / 2), 0.035, h - 0.03)
        b.cyl("prop_steel_black", (0, 0, 0.01), 0.25, 0.02, segments=32)
    elif m == "poker_table":
        length, width = item["size"]
        a_, b_ = max(length, 2.2) / 2, max(width, 1.1) / 2
        b.cyl("prop_felt", (0, 0, 0.76), 1.0, 0.03, segments=48, scale=(a_ - 0.12, b_ - 0.12))
        b.cyl("prop_leather_black", (0, 0, 0.79), 1.0, 0.07, segments=48, scale=(a_, b_))
        b.cyl("prop_felt", (0, 0, 0.83), 1.0, 0.0005, segments=48, scale=(a_ - 0.13, b_ - 0.13))
        for sx in (-1, 1):
            b.box("prop_cabinet_black", (sx * a_ * 0.45, 0, 0.37), (0.25, b_ * 1.2, 0.74))
    elif m == "chandelier":
        h = item.get("height", 2.3)
        top = item.get("cord_top", 3.4)
        b.rod("lamp_cord", (0, 0, top), (0, 0, h + 0.5), 0.01)
        b.torus("prop_steel_black", (0, 0, h + 0.1), 0.42, 0.012, segments=32)
        b.torus("prop_steel_black", (0, 0, h + 0.5), 0.12, 0.012)
        for i in range(8):
            a = math.tau * i / 8
            x, y = 0.42 * math.cos(a), 0.42 * math.sin(a)
            b.rod("prop_steel_black", (0.12 * math.cos(a), 0.12 * math.sin(a), h + 0.5), (x, y, h + 0.1), 0.008)
            b.cyl("prop_candle", (x, y, h + 0.17), 0.012, 0.12, segments=8)
            b.cyl("prop_flame", (x, y, h + 0.25), 0.008, 0.035, segments=8, radius2=0.001)
    elif m == "billiard_table":
        length, width = item["size"]
        b.box("prop_walnut", (0, 0, 0.67), (length, width, 0.22))
        b.box("prop_billiard_cloth", (0, 0, 0.785), (length - 0.24, width - 0.24, 0.01))
        for sx, sy, sl in ((0, 1, (length, 0.12)), (0, -1, (length, 0.12)), (1, 0, (0.12, width)), (-1, 0, (0.12, width))):
            b.box("prop_walnut", (sx * (length / 2 - 0.06), sy * (width / 2 - 0.06), 0.81), (sl[0], sl[1], 0.06))
        for sx in (-1, 0, 1):
            for sy in (-1, 1):
                b.box("prop_walnut", (sx * (length / 2 - 0.2), sy * (width / 2 - 0.2), 0.28), (0.14, 0.14, 0.56))
    elif m == "dart_machine":
        b.box("prop_cabinet_black", (0, 0, 1.0), (0.5, 0.6, 2.0))
        b.rod("prop_dart_face", (0.25, 0, 1.6), (0.27, 0, 1.6), 0.22, segments=32)  # 앞(+x)을 보는 세운 원판
        b.box("prop_screen_blue", (0.255, 0, 1.92), (0.01, 0.4, 0.12))
        b.box("prop_neon_blue", (0.255, 0, 0.9), (0.01, 0.5, 0.02))
    elif m == "arcade_cabinet":
        length, width = item["size"]
        depth = min(width, 0.8)
        b.box("prop_cabinet_white", (0, 0, 0.7), (depth, length, 1.4))
        for sy in (-length / 4, length / 4):
            b.box("prop_screen_blue", (depth / 2 + 0.005, sy, 1.05), (0.01, length / 2 - 0.08, 0.32))
            b.box("prop_cabinet_black", (depth / 2 + 0.12, sy, 0.75), (0.25, length / 2 - 0.08, 0.05))
        b.box("prop_neon_blue", (depth / 2 + 0.01, 0, 0.08), (0.01, length, 0.03))
        b.box("prop_neon_pink", (depth / 2 + 0.01, 0, 1.38), (0.01, length, 0.03))
        rot = item.get("facing_deg", 180.0)
    else:
        b.box("prop_cabinet_black", (0, 0, 0.4), (0.5, 0.5, 0.8))
    smooth = m in ("bentwood_chair", "chandelier", "round_high_table", "poker_table", "armchair", "bar_stool", "arcade_stool")
    return b.finish(item["name"], mats, col, item["center"], rot, smooth=smooth)


# 조명 ---------------------------------------------------------------------------------


def make_light(spec: dict, cols: dict, mats: Materials):
    data = bpy.data.lights.new(spec["name"], spec["type"])
    data.energy = spec["power_w"]
    if spec.get("color_srgb"):
        data.color = hex_rgba(spec["color_srgb"])[:3]
    else:
        data.color = kelvin_rgb(spec.get("cct_k", 3000))
    if spec["type"] == "SPOT":
        data.spot_size = math.radians(spec.get("spot_deg", 40))
        data.spot_blend = spec.get("blend", 0.5)
        data.shadow_soft_size = 0.03
    elif spec["type"] == "POINT":
        data.shadow_soft_size = spec.get("radius", 0.05)
    elif spec["type"] == "AREA":
        data.size = spec.get("size", 0.6)
        if spec.get("shape") == "RECTANGLE":
            data.shape = "RECTANGLE"
            data.size_y = spec.get("size_y", data.size)
    obj = bpy.data.objects.new(spec["name"], data)
    obj.location = spec["pos"]
    if spec.get("aim"):
        direction = Vector(spec["aim"]) - Vector(spec["pos"])
        if spec.get("align_x"):
            # 직사각 면광원: 긴 변(로컬 X)을 align_x 방향으로, 빛(-Z)을 aim 쪽으로
            x_axis = Vector((spec["align_x"][0], spec["align_x"][1], 0.0)).normalized()
            z_axis = -direction.normalized()
            y_axis = z_axis.cross(x_axis).normalized()
            x_axis = y_axis.cross(z_axis).normalized()
            obj.rotation_euler = Matrix((x_axis, y_axis, z_axis)).transposed().to_euler()
        else:
            obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    cols[spec["collection"]].objects.link(obj)
    lamp = spec.get("lamp")
    if lamp:
        b = Builder()
        x, y, z = spec["pos"]
        top = lamp.get("cord_top", 3.2)
        if lamp["type"] == "globe":
            r = lamp.get("radius", 0.17)
            b.rod("lamp_cord", (0, 0, top - z), (0, 0, r), 0.006)
            b.cyl("lamp_globe", (0, 0, r * 0.4), r, r * 1.2, segments=24, radius2=r * 0.3)
        elif lamp["type"] == "edison":
            b.rod("lamp_cord", (0, 0, top - z), (0, 0, 0.06), 0.004)
            b.cyl("lamp_edison", (0, 0, 0.0), 0.03, 0.12, segments=12, radius2=0.018)
        elif lamp["type"] == "led_blue":
            b.rod("lamp_cord", (0, 0, top - z), (0, 0, 0.09), 0.004)
            b.cyl("lamp_led_blue", (0, 0, 0.0), 0.035, 0.18, segments=12)
        lamp_obj = b.finish("lamp_" + spec["name"].removeprefix("light_"), mats, cols["lamps"], (x, y), 0.0)
        lamp_obj.location.z = z
    return obj


# UV1 ---------------------------------------------------------------------------------


def lightmap_uvs(objects, margin: float) -> dict:
    """정적 메시 전체를 한 아틀라스(UV_Lightmap)에 펼치고 겹침을 검사합니다."""
    view_layer = bpy.context.view_layer
    for obj in bpy.data.objects:
        obj.select_set(False)
    for obj in objects:
        mesh = obj.data
        layer = mesh.uv_layers.get(UV1) or mesh.uv_layers.new(name=UV1)
        mesh.uv_layers.active = layer
        mesh.uv_layers[UV0].active_render = True
        obj.select_set(True)
    view_layer.objects.active = objects[0]
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    # 섬 나누기는 Smart UV Project(여백 0), 배치는 pack_islands를 아틀라스 대비 비율 여백(FRACTION)으로.
    # Island Margin 0.02(SCALED)는 섬 크기에 비례해 벌어져 사용률이 19%/6%에 그쳤습니다(2026-11-25 완화 승인).
    bpy.ops.uv.smart_project(angle_limit=math.radians(66), island_margin=0.0, area_weight=0.0, correct_aspect=True, scale_to_bounds=False)
    bpy.context.scene.tool_settings.use_uv_select_sync = True  # 배경 모드에서 pack_islands가 섬을 선택하려면 동기화가 필요
    bpy.ops.uv.select_all(action="SELECT")
    bpy.ops.uv.pack_islands(rotate=True, rotate_method="ANY", scale=True, margin_method="FRACTION", margin=margin, shape_method="CONCAVE")
    bpy.context.scene.tool_settings.use_uv_select_sync = False
    bpy.ops.uv.select_all(action="DESELECT")
    bpy.ops.uv.select_overlap(extend=False)
    overlap_faces = 0
    islands = {}
    for obj in objects:
        bm = bmesh.from_edit_mesh(obj.data)
        uv = bm.loops.layers.uv[UV1]
        overlap_faces += sum(1 for f in bm.faces if f.loops and all(l[uv].select for l in f.loops))
        islands[obj.name] = [[[round(l[uv].uv.x, 6), round(l[uv].uv.y, 6)] for l in f.loops] for f in bm.faces]
    bpy.ops.object.mode_set(mode="OBJECT")
    return {"overlap_faces_select_overlap": overlap_faces, "islands": islands}


# 실행 ---------------------------------------------------------------------------------


def main() -> int:
    data = json.loads((OUTPUT / "room_parts.json").read_text(encoding="utf-8"))
    BLEND_DIR.mkdir(parents=True, exist_ok=True)
    reset_scene()
    scene = bpy.context.scene
    root_static = collection("static")
    static_cols = {cat: collection(f"static_{cat}", root_static) for cat in data["static_categories"]}
    root_props = collection("props")
    root_lights = collection("lights")
    light_cols = {name: collection(name, root_lights) for name in ("lights_track", "lights_pendant", "lights_accent", "lights_room", "lights_fill", "lamps")}
    collection("cameras")
    mats = Materials(data["materials"])

    static_objects = []
    for part in data["parts"]:
        bm = bmesh.new()
        for solid in part.get("solids", []):
            bm_extrusion(bm, solid["rings"], solid["z0"], solid["z1"])
        if part.get("primitive"):
            bm_primitive(bm, part["primitive"])
        if part.get("profile"):
            bm_profile(bm, part["profile"])
        finish_bmesh(bm, merge=part.get("primitive", {}).get("type") != "cylinder", name=part["name"])
        cull_hidden(bm, part["category"], part["name"])
        smooth = part.get("primitive", {}).get("type") == "cylinder"
        obj = new_object(part["name"], bm, mats.get(part["material"]), static_cols[part["category"]], smooth=smooth)
        static_objects.append(obj)

    prop_cols = {}
    for item in data["props"]:
        col = prop_cols.get(item["collection"]) or collection(item["collection"], root_props)
        prop_cols[item["collection"]] = col
        model(item, mats, col)

    for spec in data["lights"]:
        make_light(spec, light_cols, mats)

    world = bpy.data.worlds.get("World") or bpy.data.worlds.new("World")
    scene.world = world
    world.use_nodes = True
    bg = next(n for n in world.node_tree.nodes if n.type == "BACKGROUND")
    bg.inputs["Color"].default_value = (0.003, 0.003, 0.004, 1.0)
    bg.inputs["Strength"].default_value = 1.0

    uv_report = {"overlap_faces_select_overlap": 0, "islands": {}}
    for atlas in ATLASES:
        group = [o for o in static_objects if atlas_of(o.name) == atlas]
        part = lightmap_uvs(group, LIGHTMAP_MARGIN[atlas])
        uv_report["overlap_faces_select_overlap"] += part["overlap_faces_select_overlap"]
        uv_report["islands"].update({name: {"atlas": atlas, "faces": faces} for name, faces in part["islands"].items()})
        for obj in group:
            obj["lightmap_atlas"] = atlas
    names = [o.name for o in bpy.data.objects]
    report = {
        "blend": str((BLEND_DIR / "room_source.blend").relative_to(SPIKE.parents[1])),
        "static_objects": len(static_objects),
        "static_by_category": {cat: len(col.objects) for cat, col in static_cols.items()},
        "props": {name: len(col.objects) for name, col in prop_cols.items()},
        "lights": len(data["lights"]),
        "lamps": len(light_cols["lamps"].objects),
        "ceiling_nodes": [n for n in names if "ceiling" in n.lower()],
        "uv_layers_ok": all([l.name for l in o.data.uv_layers][:2] == [UV0, UV1] for o in static_objects),
        "lightmap_margin": LIGHTMAP_MARGIN,
        "lightmap_atlases": {atlas: {"size_px": size, "objects": sum(1 for o in static_objects if atlas_of(o.name) == atlas)} for atlas, size in ATLASES.items()},
        "overlap_faces_select_overlap": uv_report["overlap_faces_select_overlap"],
        "duplicate_suffix_names": [n for n in names if "." in n],
        "normals_flipped_outward": FLIPPED_COMPONENTS,
        "triangles_static": sum(sum(len(p.vertices) - 2 for p in o.data.polygons) for o in static_objects),
    }
    (BLEND_DIR / "uv1_islands.json").write_text(json.dumps(uv_report["islands"]), encoding="utf-8")
    (BLEND_DIR / "build_report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    bpy.ops.wm.save_as_mainfile(filepath=str(BLEND_DIR / "room_source.blend"), compress=True)
    print("BUILD_REPORT " + json.dumps({k: v for k, v in report.items() if k != "ceiling_nodes"}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as error:  # noqa: BLE001
        import traceback

        traceback.print_exc()
        print("BUILD_FAILED", error)
        sys.exit(1)
