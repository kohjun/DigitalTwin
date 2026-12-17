"""Cycles finishes for the project's original low-poly pigment meshes only."""

import math
from collections import defaultdict

import bpy
from mathutils import Vector


# Color signatures from build_studio_props. User-supplied GLBs keep their PBR maps.
_MODELS = {
    "banquet_round": ("hotel_linen_round", {
        "79624D": "bronze", "987752": "brass", "E9DBBE": "linen"}),
    "banquet_chair": ("hotel_upholstered_chair", {
        "987657": "walnut", "98A492": "velvet"}),
    "table_high_round": ("hotel_cocktail_pedestal", {
        "66766E": "bronze", "62716B": "bronze", "AC9370": "brass",
        "AA8B65": "brass", "967756": "walnut", "D4B48A": "oak"}),
    "chair_wood": ("cafe_chair_wood", {"94694B": "walnut", "DEB881": "cane"}),
    "table_party": ("cafe_party_table", {"C79969": "oak", "966D4E": "walnut"}),
    "sofa_3seat": ("lounge_sofa_linen", {
        "A6AC96": "linen", "8E9884": "linen", "806047": "walnut"}),
    "platform_bed": ("residential_platform_bed", {
        "8A6C54": "walnut", "AF8C69": "oak", "9B8067": "oak",
        "E9E1D2": "linen", "9DAF9E": "linen", "B98665": "velvet", "F2EDDF": "linen"}),
    "terrace_bench": ("terrace_slatted_bench", {"47564F": "steel", "BB875E": "oak"}),
    "bar_counter_oak": ("bar_counter_oak", {
        "614F42": "walnut", "936C50": "walnut", "C19567": "walnut",
        "E0CBA8": "oak", "AD8057": "oak", "846B45": "bronze", "B99E75": "brass"}),
    "table_poker": ("holdem_poker_table", {
        "645446": "walnut", "816148": "walnut", "8D7053": "oak", "987957": "oak",
        "534D42": "leather", "47745F": "felt", "B2AB95": "brass", "3D423A": "steel"}),
}
_MODELS["table"] = _MODELS["table_party"]


def _finish(kind, pigment, *, along_y=False):
    material = bpy.data.materials.new("Studio " + kind)
    material.use_nodes = True
    tree = material.node_tree
    new, link = tree.nodes.new, tree.links.new
    shader = tree.nodes["Principled BSDF"]
    bs = shader.inputs
    wood = kind in ("walnut", "oak")
    metal = kind in ("brass", "bronze", "steel")
    if metal:
        bs["Metallic"].default_value = .91
        bs["Anisotropic"].default_value = .32
    elif wood or kind == "leather":
        bs["Coat Weight"].default_value = .19
        bs["Coat Roughness"].default_value = .28
    else:
        bs["Sheen Weight"].default_value = .34 if kind in ("velvet", "felt") else .15
        bs["Sheen Roughness"].default_value = .62
    # Object coordinates in metres keep the texture attached to a moved or rotated prop.
    coord = new("ShaderNodeTexCoord")
    mapping = new("ShaderNodeMapping")
    link(coord.outputs["Object"], mapping.inputs["Vector"])
    if wood:
        mapping.inputs["Scale"].default_value = (1, 28, 11) if kind == "oak" else (13, 19, 1)
        if along_y:
            mapping.inputs["Scale"].default_value = (28, 1, 11)
    elif metal:
        mapping.inputs["Scale"].default_value = (1, 1, 14)
    grain = new("ShaderNodeTexNoise")
    link(mapping.outputs["Vector"], grain.inputs["Vector"])
    grain.inputs["Scale"].default_value = {"leather": 320, "felt": 165}.get(kind, 4.6 if wood else 24 if metal else 7)
    grain.inputs["Detail"].default_value = 5
    grain.inputs["Distortion"].default_value = .42 if wood else .1
    variation = new("ShaderNodeValToRGB")
    link(grain.outputs["Fac"], variation.inputs["Fac"])
    lightness = {"walnut": (.22, .89), "oak": (.51, 1.03), "velvet": (.55, .86),
                 "linen": (.90, 1.12), "cane": (.7, 1.08)}.get(kind, (.64, 1.02))
    for stop, factor, pos in zip(variation.color_ramp.elements, lightness, (.27, .73)):
        stop.position = pos
        stop.color = (*(v * factor for v in pigment), 1)
    link(variation.outputs["Color"], bs["Base Color"])
    roughness = new("ShaderNodeMapRange")
    link(grain.outputs["Fac"], roughness.inputs["Value"])
    low, high = (.21, .41) if metal else (.28, .51) if wood or kind == "leather" else (.65, .88)
    roughness.inputs["To Min"].default_value = low
    roughness.inputs["To Max"].default_value = high
    link(roughness.outputs["Result"], bs["Roughness"])
    bump = new("ShaderNodeBump")
    bump.inputs["Strength"].default_value = .25 if not metal else .1
    bump.inputs["Distance"].default_value = .00065 if wood else .00016
    if wood or metal or kind in ("leather", "felt"):
        link(grain.outputs["Fac"], bump.inputs["Height"])
    else:
        # A pair of orthogonal weaves, with irregular spacing to reduce moire.
        weave = new("ShaderNodeMath")
        weave.operation = "MULTIPLY"
        for i, axis in enumerate(("X", "Y")):
            thread = new("ShaderNodeTexWave")
            thread.bands_direction = axis
            thread.inputs["Scale"].default_value = 64 if kind == "cane" else 215
            thread.inputs["Distortion"].default_value = 1.7
            thread.inputs["Detail Scale"].default_value = .45
            link(coord.outputs["Object"], thread.inputs["Vector"])
            link(thread.outputs["Fac"], weave.inputs[i])
        link(weave.outputs[0], bump.inputs["Height"])
    link(bump.outputs[0], bs["Normal"])
    return material


def _drape(mesh, faces):
    # The round top and its measured diameter stay fixed. Gather the hanging
    # hem inwards only, keeping it inside the original footprint and above the base.
    indices = {i for face in faces for i in face.vertices}
    for i in indices:
        p = mesh.vertices[i].co
        fall = max(0., min(1., (.73 - p.z) / .24))
        a = math.atan2(p.y, p.x)
        pleat = (.5 + .5 * math.cos(24*a + .4*math.sin(7*a) + .2*fall)) ** 2
        gather = fall * (.005 + .023 * pleat + .004 * math.sin(9*a))
        p.x *= 1 - gather
        p.y *= 1 - gather
        p.z += .008 * fall * pleat
    mesh.update()


def _normals(mesh):
    # glTF splits the vertices at every facet. Angle-weight the coincident
    # corner normals without welding separate solids or rounding the flat tops.
    neighbours = defaultdict(list)
    keys = [tuple(round(v, 5) for v in vert.co) for vert in mesh.vertices]
    for face in mesh.polygons:
        face.use_smooth = True
        verts = list(face.vertices)
        for j, i in enumerate(verts):
            p = mesh.vertices[i].co
            a = mesh.vertices[verts[j-1]].co - p
            b = mesh.vertices[verts[(j+1) % len(verts)]].co - p
            neighbours[keys[i], face.material_index].append((face.normal.copy(), a.angle(b, 0.)))
    normals = [None] * len(mesh.loops)
    for face in mesh.polygons:
        for loop in face.loop_indices:
            key = keys[mesh.loops[loop].vertex_index], face.material_index
            n = sum((v*w for v, w in neighbours[key] if face.normal.dot(v) > .54), Vector())
            normals[loop] = n.normalized() if n.length_squared else face.normal.copy()
    mesh.normals_split_custom_set(normals)


def refine(mesh, preset):
    """Apply once to a copied, bottom-aligned catalogue mesh before instancing."""
    if preset not in _MODELS:
        return
    name, palette = _MODELS[preset]
    if mesh.name.split(".")[0] != name or len(mesh.materials) != 1:
        return
    source = mesh.materials[0]
    colors = mesh.color_attributes.active_color
    if not source or source.name.split(".")[0] != "Pigment" or not colors or colors.domain != "CORNER":
        return
    if source.use_nodes and any(node.type == "TEX_IMAGE" for node in source.node_tree.nodes):
        return
    swatches, groups = {}, defaultdict(list)
    for face in mesh.polygons:
        color = colors.data[face.loop_start]
        key = "%02X%02X%02X" % tuple(round(v*255) for v in color.color_srgb[:3])
        groups[key].append(face)
        swatches[key] = color.color[:3]
    if groups.keys() != palette.keys():
        return
    mesh.materials.clear()
    for index, (key, faces) in enumerate(groups.items()):
        kind = palette[key]
        # The bar top runs along local Y, unlike the table and bench slats.
        mesh.materials.append(_finish(kind, swatches[key], along_y=preset == "bar_counter_oak" and kind == "oak"))
        for face in faces:
            face.material_index = index
        if preset == "banquet_round" and kind == "linen":
            _drape(mesh, faces)
    _normals(mesh)
