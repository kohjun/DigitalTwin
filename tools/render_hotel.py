"""Render the hotel example using Blender 4.3 Cycles + OptiX.

Run with .venv/Scripts/python.exe tools/render_hotel.py [--preview].
Place Poly Haven CC0 sources in var/render-hotel first:
https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/4k/garden_nook_4k.hdr
https://dl.polyhaven.org/file/ph-assets/Textures/jpg/2k/wood_floor_deck/wood_floor_deck_diff_2k.jpg (wood.jpg)
Uses local hotel GLBs from build_studio_props.py. No live Blender session required.
"""
import json
import random
import subprocess
import sys
from math import cos, sin, tau, radians, pi
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
WORK = ROOT / "var/render-hotel"
PUBLIC = ROOT / "apps/web/public"
PREVIEW = "--preview" in sys.argv
VALUES = range(0, 61, 10)

if "--cycles-hotel" not in sys.argv:
    from edt_api.design_examples import public_trial

    layouts = {cm: public_trial("hotel-banquet", cm).model_dump(mode="json") for cm in VALUES}
    WORK.mkdir(parents=True, exist_ok=True)
    (WORK / "layouts.json").write_text(json.dumps(layouts), encoding="utf8")
    sys.exit(subprocess.call([r"C:\tools\blender-4.3.2\blender.exe", "-b", "--factory-startup",
                              "--python-exit-code", "1", "-P", __file__, "--", "--cycles-hotel", *sys.argv[1:]]))

import bpy
from mathutils import Vector

random.seed(81)
rand = random.uniform
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.preferences.addon_enable(module="cycles")
prefs = bpy.context.preferences.addons["cycles"].preferences
prefs.compute_device_type = "OPTIX"
prefs.get_devices()
for device in prefs.devices:
    device.use = device.type == "OPTIX"
if not any(d.use for d in prefs.devices):
    raise RuntimeError("An OptiX GPU is required")
scene = bpy.context.scene
scene.render.engine = "CYCLES"
scene.cycles.device = "GPU"
scene.cycles.samples = 12 if PREVIEW else 80
scene.cycles.adaptive_threshold = .02
scene.cycles.use_denoising = True
scene.cycles.max_bounces = 9
scene.cycles.sample_clamp_indirect = 5
scene.render.use_persistent_data = True
scene.render.resolution_x, scene.render.resolution_y = (960, 540) if PREVIEW else (1920, 1080)
scene.render.image_settings.file_format = "PNG" if PREVIEW else "WEBP"
scene.render.image_settings.quality = 94
scene.view_settings.look = "AgX - Medium High Contrast"
scene.world = bpy.data.worlds.new("Garden Nook")
scene.world.use_nodes = True
world = scene.world.node_tree
sky = world.nodes.new("ShaderNodeTexEnvironment")
sky.image = bpy.data.images.load(str(WORK / "garden_nook_4k.hdr"))
bg = world.nodes.get("Background")
world.links.new(sky.outputs[0], bg.inputs[0])
bg.inputs[1].default_value = .65


def material(name, color, rough=.5, metal=0, grain=0, glow=0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    tree = m.node_tree
    bs = tree.nodes.get("Principled BSDF")
    bs.inputs["Base Color"].default_value = (*color, 1)
    bs.inputs["Roughness"].default_value = rough
    bs.inputs["Metallic"].default_value = metal
    if glow:
        bs.inputs["Emission Color"].default_value = (*color, 1)
        bs.inputs["Emission Strength"].default_value = glow
    if grain:
        coord = tree.nodes.new("ShaderNodeTexCoord")
        if name == "Walnut":
            tex = tree.nodes.new("ShaderNodeTexImage")
            tex.image = bpy.data.images.load(str(WORK / "wood.jpg"))
            tex.projection = "BOX"
            scale = tree.nodes.new("ShaderNodeVectorMath")
            scale.operation = "SCALE"
            scale.inputs[3].default_value = .115
            tree.links.new(coord.outputs["Object"], scale.inputs[0])
            tree.links.new(scale.outputs[0], tex.inputs[0])
            mix = tree.nodes.new("ShaderNodeMixRGB")
            mix.blend_type = "MULTIPLY"
            mix.inputs[0].default_value = 1
            mix.inputs[1].default_value = (*color, 1)
            tree.links.new(tex.outputs[0], mix.inputs[2])
        else:
            tex = tree.nodes.new("ShaderNodeTexNoise")
            tex.inputs["Scale"].default_value = grain
            tex.inputs["Detail"].default_value = 6
            tree.links.new(coord.outputs["Object"], tex.inputs[0])
            mix = tree.nodes.new("ShaderNodeValToRGB")
            for stop, factor in zip(mix.color_ramp.elements, (.52, 1.22)):
                stop.color = (*(v * factor for v in color), 1)
            tree.links.new(tex.outputs[0], mix.inputs[0])
        tree.links.new(mix.outputs[0], bs.inputs["Base Color"])
        bump = tree.nodes.new("ShaderNodeBump")
        bump.inputs["Distance"].default_value = .004 if grain < 50 else .0007
        bump.inputs["Strength"].default_value = .24
        tree.links.new(tex.outputs[0], bump.inputs["Height"])
        tree.links.new(bump.outputs[0], bs.inputs["Normal"])
    return m


wood = material("Walnut", (.24, .205, .17), .39, grain=1)
plaster = material("Limewash", (.81, .73, .61), grain=4)
stone = material("Limestone", (.57, .51, .44), .31, grain=7)
linen = material("Linen", (.96, .87, .71), grain=340)
sage = material("Velvet", (.22, .30, .235), grain=270)
gold = material("Brass", (.72, .44, .19), .26, .87)
black = material("Bronze", (.07, .045, .024), .32, .68)
glow = material("Opal", (1, .68, .34), glow=6)
china = material("Porcelain", (.93, .92, .83), .17)
glass = material("Crystal", (.99, 1, 1), .04)
glass.node_tree.nodes["Principled BSDF"].inputs["Transmission Weight"].default_value = 1
leaf = material("Olive", (.088, .165, .05))
clay = material("Clay", (.55, .25, .12), grain=8)


def obj(name, data, pos, parent=None):
    o = bpy.data.objects.new(name, data)
    scene.collection.objects.link(o)
    o.location = pos
    o.parent = parent
    return o


def shape(mat, verts, faces, pos=(0, 0, 0), parent=None, smooth=False):
    mesh = bpy.data.meshes.new(mat.name)
    mesh.from_pydata(verts, [], faces)
    mesh.materials.append(mat)
    if smooth:
        mesh.polygons.foreach_set("use_smooth", [True] * len(faces))
    return obj(mat.name, mesh, pos, parent)


def box(mat, pos, dims, bevel=.003, parent=None, angle=0):
    x, y, z = (n / 2 for n in dims)
    verts = [(a, b, c) for c in (-z, z) for a, b in [(-x,-y), (x,-y), (x,y), (-x,y)]]
    o = shape(mat, verts, [(3,2,1,0), (4,5,6,7), (0,1,5,4), (1,2,6,5), (2,3,7,6), (3,0,4,7)], pos, parent)
    o.rotation_euler.z = angle
    if bevel:
        mod = o.modifiers.new("Rounded edge", "BEVEL")
        mod.width, mod.segments = bevel, 3
        mod.harden_normals = True
    return o


def lathe(mat, pos, profile, parent=None, n=32):
    verts = [(r*cos(tau*i/n), r*sin(tau*i/n), z) for r,z in profile for i in range(n)]
    faces = [(k+i, k+(i+1)%n, k+(i+1)%n+n, k+i+n)
             for k in range(0, len(verts)-n, n) for i in range(n)]
    return shape(mat, verts, faces, pos, parent, True)


def sphere(mat, pos, r, parent=None):
    return lathe(mat, pos, [(r*sin(pi*i/16), -r*cos(pi*i/16)) for i in range(17)], parent, 20)


def light(kind, pos, power, size, color=(1, .78, .54), target=None):
    data = bpy.data.lights.new(kind, kind)
    data.energy, data.color = power, color
    if kind == "AREA":
        data.shape, data.size = "DISK", size
    elif kind == "SUN":
        data.angle = size
    else:
        data.shadow_soft_size = size
    o = obj(kind, data, pos)
    if target:
        o.rotation_euler = (Vector(target)-Vector(pos)).to_track_quat("-Z", "Y").to_euler()
    return o


# Hall shell, door reveals, acoustic timber panels and fluted plaster backdrop.
box(stone, (7.58,4,-.067), (15.16,8,.1))
for i in range(15):
    for j in range(8):
        box(stone, (i+.5,j+.5,-.012), (.998,.998,.024), .001)
box(plaster, (4.5,4,3.67), (9,8,.14))
box(plaster, (-.08,4,1.8), (.16,8,3.6))
box(plaster, (4.5,8.08,1.8), (9,.16,3.6))
for x,w in [(1,2),(6.4,5.2)]:
    box(plaster, (x,-.08,1.8), (w,.16,3.6))
box(plaster, (2.9,-.08,2.9), (1.8,.16,1.4))
for y in (1.2,6.8):
    box(plaster, (9.08,y,1.8), (.16,2.4,3.6))
box(plaster, (9.08,4,3.05), (.16,3.2,1.1))
for y in (2.39,5.61):
    box(black, (9.07,y,1.25), (.22,.024,2.5))
    verts = [(8.84+.064*cos(i*pi/12), y+(-1 if y<4 else 1)*(.02+i*.007), z)
             for z in (.014,3.48) for i in range(145)]
    shape(linen, verts, [(i,i+1,i+146,i+145) for i in range(144)], smooth=True)
for x in (1.1,7.9):
    box(wood, (x,7.98,1.8), (2.2,.06,3.6))
    for i in range(34):
        box(wood, (x-1.065+i*.0645,7.928,1.8), (.046,.05,3.6))
    box(gold, (x,7.88,1.82), (.16,.05,1.56))
    box(glow, (x,7.84,1.82), (.066,.04,1.39), .018)
    light("POINT", (x,7.62,1.82), 42, .26)
for x in (.07,8.93):
    box(wood,(x,4,3.42), (.16,8,.14))
    box(glow,(x,4,3.5), (.15,8,.018))
for y in (.1,7.83):
    box(wood, (4.5,y,3.42), (9,.18,.14))
    box(glow, (4.5,y,3.5), (9,.16,.018))
for x in (0,9):
    for y in (.7,1.9,6.1,7.3):
        box(wood,(x,y,1.7), (.09,.09,3.4))
# Framed mineral-pigment landscape relief.
box(gold,(4.5,7.945,1.867),(4.08,.08,1.88))
box(linen,(4.5,7.89,1.867),(4.03,.035,1.83))
disc = lathe(clay,(5.16,7.855,2.22),[(0,0),(.302,0)],n=96)
disc.rotation_euler.x = pi/2
for k,mat in enumerate([stone, sage, wood]):
    edge = [(2.49+i*.0402,7.845-k*.008,1.91-.231*k+.20*sin(i*.066+k*2)+.055*sin(i*.16+k)) for i in range(101)]
    shape(mat, edge+[(6.51,edge[0][1],.956),(2.49,edge[0][1],.956)], [tuple(range(103))])

# Terrace deck and railing; the panorama provides real distant trees and sky.
for i in range(12):
    box(wood, (10.075+i*.15,7,.075), (.147,1.6,.15))
for y in range(9):
    box(black,(15,.1+y*.975,.525),(.08,.045,1.05))
for i in range(9):
    box(wood, (14.96,4,.118+i*.111), (.046,7.8,.086))
box(black, (15,4,1.031), (.12,7.81,.038))
for y in (-.17,8.17):
    box(stone,(12.1,y,.25),(6,.34,.5))
    for j in range(3):
        greens = material("Laurel", (.048+j*.025, .106+j*.044, .023+j*.009), .48)
        verts, faces = [], []
        for i in range(1900):
            x, a = rand(9.3,15.1), rand(0,tau)
            base = Vector((x,y+rand(-.14,.14),rand(.45,.75)+.1*cos(x*5)))
            axis = Vector((cos(a),sin(a),rand(.35,2.3))) * rand(.08,.23)
            width = Vector((-sin(a),cos(a),0)) * rand(.015,.042)
            k = len(verts)
            mid = base + axis*.55
            verts.extend([base,mid-width,mid+Vector((0,0,.014)),mid+width,base+axis])
            faces.extend([(k,k+1,k+2),(k,k+2,k+3),(k+1,k+4,k+2),(k+2,k+4,k+3)])
        shape(greens,verts,faces,smooth=True)


def bouquet(parent, z, scale):
    vase = obj("Arrangement", None, (0,0,z), parent)
    vase.scale = (scale,)*3
    lathe(china,(0,0,0),[(.075,0),(.11,.035),(.127,.12),(.105,.18),(.061,.21),(.06,.24),(.048,.24)],vase)
    for _ in range(28):
        angle, radius = rand(0,tau), rand(.02,.255)
        tip = Vector((radius*cos(angle),radius*sin(angle),rand(.45,.58)-radius*.68))
        stem = lathe(leaf,(0,0,.18),[(.002,0),(.002,(tip-Vector((0,0,.18))).length)],vase,6)
        stem.rotation_euler = (tip-Vector((0,0,.18))).to_track_quat("Z","Y").to_euler()
        for i in range(3):
            p = sphere(leaf,tip-Vector((0,0,.045*i)),.026,vase)
            p.scale = (.34,1,2.2)
            p.rotation_euler = (rand(-1,1),rand(-1,1),angle)
        if radius < .17:
            for j in range(7):
                sphere(linen,tip+Vector((rand(-.034,.034),rand(-.034,.034),rand(0,.064))),.028,vase)


def setting(group):
    bouquet(group,.75,1)
    for i in range(6):
        a = tau*(i+.5)/6
        place = obj("Setting",None,(.666*cos(a),.666*sin(a),.751),group)
        place.rotation_euler.z = a+pi/2
        lathe(china,(0,0,0),[(0,0),(.09,0),(.15,.018),(.15,.023),(.144,.023),(.094,.009),(0,.008)],place)
        lathe(gold,(0,0,0),[(.147,.0232),(.15,.0232)],place)
        box(sage,(0,0,.03),(.102,.215,.02),.008,place)
        box(gold,(0,0,.042),(.106,.024,.005),.002,place)
        for x in (-.18,.18):
            box(gold,(x,-.025,.004),(.011,.219,.008),.004,place)
            box(gold,(x,.065,.006),(.023,.058,.009),.004,place)
        lathe(glass,(.158,.163,0),[(0,0),(.037,0),(.037,.004),(.003,.009),(.003,.095),
              (.037,.115),(.045,.15),(.036,.205),(.034,.205),(.043,.15),(.034,.117),(0,.103)],place)


layouts = json.loads((WORK/"layouts.json").read_text(encoding="utf8"))
models = {}
for key, name, palette in [
    ("banquet_round","hotel_linen_round",{"E9DBBE":linen, "79624D":wood,"987752":wood}),
    ("banquet_chair","hotel_upholstered_chair",{"987657":wood,"98A492":sage}),
    ("table_high_round","hotel_cocktail_pedestal",{"66766E":black,"62716B":black,"AC9370":gold,
                                                  "AA8B65":gold,"D4B48A":wood,"967756":gold}),
]:
    bpy.ops.import_scene.gltf(filepath=str(PUBLIC/"assets/props"/(name+".glb")))
    source, = [o for o in bpy.context.selected_objects if o.type == "MESH"]
    mesh = source.data
    mesh.transform(source.matrix_world)
    mesh.materials.clear()
    colors = [tuple(bytes.fromhex(h)) for h in palette]
    for mat in palette.values():
        mesh.materials.append(mat)
    attr = mesh.color_attributes[0]
    for face in mesh.polygons:
        rgb = attr.data[face.loop_start if attr.domain=="CORNER" else face.vertices[0]].color_srgb[:3]
        face.material_index = min(range(len(colors)), key=lambda j: sum((a*255-b)**2 for a,b in zip(rgb,colors[j])))
    models[key] = mesh
    source.hide_render = True

groups = {}
for item in layouts["0"]["layout"]["objects"]:
    key = item["model_preset"]
    group = groups[item["id"]] = obj(item["id"],None,(0,0,0))
    obj(key,models[key],(0,0,0),group)
    if key == "banquet_round":
        setting(group)
    if key == "table_high_round":
        bouquet(group,1.08,.68)

for x,y in [(2.45,4.8),(6.55,5.3)]:
    for i in range(12):
        a = tau*i/12
        px,py = x+.72*cos(a),y+.72*sin(a)
        z = 2.66+.14*sin(a*3)
        lathe(black,(px,py,z),[(.005,0),(.005,3.6-z)],n=8)
        sphere(glow,(px,py,z),.097)
        lathe(gold,(px,py,z+.077),[(.04,0),(.04,.062),(.001,.062)])
    light("AREA",(x,y,2.55),125,1.65)
    light("POINT",(x,y,2.91),110,.58)
light("AREA",(4.5,6.83,3.28),160,3,target=(4.5,8,1.65))
light("AREA",(3,.65,3.2),290,4,(1,.9,.79),(4,5,1.25))
light("AREA",(8.96,4,1.76),340,2.46,(.87,.94,1),(4,4,1))
light("SUN",(14,5.65,3.54),7.8,.038,(1,.84,.64),(8,3.7,1.1))

cam = scene.camera = obj("Camera",bpy.data.cameras.new("Architectural"),(0,0,0))
out = WORK if PREVIEW else PUBLIC/"renders/hotel-banquet"
out.mkdir(exist_ok=True,parents=True)


def render(name, position, target, lens, shift, exposure):
    cam.location = position
    cam.rotation_euler = (Vector(target)-Vector(position)).to_track_quat("-Z","Y").to_euler()
    cam.data.lens,cam.data.shift_y = lens,shift
    scene.view_settings.exposure = exposure
    scene.render.filepath = str(out / (name + (".png" if PREVIEW else ".webp")))
    bpy.ops.render.render(write_still=True)


for cm in ([0] if PREVIEW else VALUES):
    for item in layouts[str(cm)]["layout"]["objects"]:
        group = groups[item["id"]]
        fp = item["footprint"]
        group.location = (*fp["center"],0)
        group.rotation_euler.z = radians(fp.get("rotation_deg",0))
    render(f"hall-{cm}",(4.32,.08,1.49),(4.49,5.3,1.49),19,-.014,-.65)
    if cm == 0:
        render("terrace",(9.04,4,1.49),(14,4,1.49),22,-.048,-.45)
