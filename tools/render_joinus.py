"""Headless Cycles stills and equirectangular panoramas. Never save the source scene.

blender -b --factory-startup --disable-autoexec --python-exit-code 1 --python tools/render_joinus.py -- --output var/joinus-studio
"""
import argparse
import json
import math
import random
import re
from pathlib import Path
import sys

import bpy
import bmesh
from mathutils import Vector

sys.path.insert(0, str(Path(__file__).resolve().parent))
from render_layout import add, furniture_model, linear

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "spikes/indoor_lookdev/output/blender/room_source.blend"
PROPS = ROOT / "apps/web/public/assets/props"
STUDIO_CATEGORIES = {"tables", "seating", "decor", "bar", "stage", "game"}
FINISHES = {"oak": "C59560", "walnut": "72462F", "stone": "ABA9A3", "ivory": "E9DDC7",
            "sage": "789783", "clay": "B87359", "charcoal": "343A3D"}
NEW_ID = re.compile(r"new_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}")
TOUR_FILE = ROOT / "apps/web/src/app/cases/joinus/studio/tourStops.json"
PHOTO_LENSES = {"hall": (23, -.042), "lounge": (26, -.01)}
STOPS = json.loads(TOUR_FILE.read_text(encoding="utf-8"))
INTERMEDIATE = {stop["id"] for stop in STOPS if stop.get("intermediate")}
VIEWS = {
    stop["id"]: ((stop["x"], stop["y"], stop["z"]),
                 (stop["targetX"], stop["targetY"], stop["z"]),
                 *PHOTO_LENSES.get(stop["id"], (24, 0)))
    for stop in STOPS
}


def configure(scene, width, samples):
    scene.render.engine = "CYCLES"
    prefs = bpy.context.preferences.addons["cycles"].preferences
    scene.cycles.device = "CPU"
    for backend in ("OPTIX", "CUDA", "HIP", "METAL"):
        try:
            prefs.compute_device_type = backend
        except TypeError:
            continue
        devices = prefs.get_devices_for_type(backend)
        if any(d.type == backend for d in devices):
            for device in devices:
                device.use = device.type == backend
            scene.cycles.device = "GPU"
            # Keep the same denoiser; avoid moving a full 6K pass to the CPU
            # when an OptiX device is available on this workstation.
            scene.cycles.denoising_use_gpu = backend == "OPTIX"
            break
    scene.cycles.samples = samples
    scene.cycles.use_adaptive_sampling = True
    scene.cycles.adaptive_threshold = .012
    scene.cycles.use_denoising = True
    scene.cycles.max_bounces = 9
    scene.cycles.sample_clamp_indirect = 5
    scene.render.resolution_x, scene.render.resolution_y = width, round(width * 9 / 16)
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "JPEG"
    scene.render.image_settings.quality = 96
    scene.view_settings.view_transform = "AgX"
    scene.view_settings.look = "AgX - Medium High Contrast"
    scene.view_settings.exposure = 1.05


def finish(name, hex_color, rough=.4, metal=0, glow=0):
    mat = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    mat.use_nodes = True
    tree = mat.node_tree
    tree.nodes.clear()
    bs = tree.nodes.new("ShaderNodeBsdfPrincipled")
    color = (*linear(hex_color), 1)
    bs.inputs["Base Color"].default_value = color
    bs.inputs["Roughness"].default_value = rough
    bs.inputs["Metallic"].default_value = metal
    bs.inputs["Emission Color"].default_value = color
    bs.inputs["Emission Strength"].default_value = glow
    tree.links.new(bs.outputs[0], tree.nodes.new("ShaderNodeOutputMaterial").inputs[0])
    return mat


def texture(name, color, rough, scale, relief, wood=False):
    mat = finish(name, color, rough)
    tree = mat.node_tree
    node, link = tree.nodes.new, tree.links.new
    bs = tree.nodes.get("Principled BSDF")
    mapping = node("ShaderNodeMapping")
    link(node("ShaderNodeTexCoord").outputs["Object"], mapping.inputs[0])
    mapping.inputs["Scale"].default_value = scale
    grain = node("ShaderNodeTexNoise")
    grain.inputs["Scale"].default_value = 2.8
    grain.inputs["Detail"].default_value = 7
    grain.inputs["Roughness"].default_value = .72
    link(mapping.outputs[0], grain.inputs[0])
    ramp = node("ShaderNodeValToRGB")
    for stop, strength in zip(ramp.color_ramp.elements, (.48, 1.36)):
        stop.color = (*(v*strength for v in linear(color)), 1)
    link(grain.outputs[0], ramp.inputs[0])
    base = ramp.outputs[0]
    timber = ROOT / "var/render-hotel/wood.jpg"
    if wood and timber.is_file():
        # Same CC0 oak used in the hotel render, projected in object-local metres.
        photo = node("ShaderNodeTexImage")
        photo.image = bpy.data.images.load(str(timber), check_existing=True)
        photo.projection = "BOX"
        photo.projection_blend = .15
        coords = node("ShaderNodeMapping")
        coords.inputs["Scale"].default_value = (.46, .68, .52)
        if name == "column_wood":
            coords.inputs["Rotation"].default_value[1] = math.pi / 2
        link(node("ShaderNodeTexCoord").outputs["Object"], coords.inputs[0])
        link(coords.outputs[0], photo.inputs[0])
        grain_color = photo.outputs[0]
        if name == "floor_lvt" or name.startswith("Joinus "):
            # Extract only the oak grain. The photograph's orange cast would
            # otherwise darken the selected finish a second time.
            mono = node("ShaderNodeRGBToBW")
            link(grain_color, mono.inputs[0])
            contrast = node("ShaderNodeMapRange")
            contrast.inputs["From Max"].default_value = .55
            contrast.inputs["To Min"].default_value = .52
            contrast.inputs["To Max"].default_value = 1.45
            link(mono.outputs[0], contrast.inputs["Value"])
            grain_color = contrast.outputs["Result"]
        overlay = node("ShaderNodeMixRGB")
        overlay.blend_type = "MULTIPLY"
        overlay.inputs[0].default_value = .85
        link(base, overlay.inputs[1])
        link(grain_color, overlay.inputs[2])
        base = overlay.outputs[0]
    if name == "floor_lvt":
        tile = node("ShaderNodeTexBrick")
        tile.offset = .5 if wood else 0
        for key, value in {"Scale": 1, "Mortar Size": .001, "Mortar Smooth": .6,
                           "Brick Width": 1.65 if wood else .9, "Row Height": .185 if wood else .9}.items():
            tile.inputs[key].default_value = value
        tile.inputs["Mortar"].default_value = (*linear("42403C"), 1)
        link(node("ShaderNodeTexCoord").outputs["Object"], tile.inputs["Vector"])
        link(base, tile.inputs["Color1"])
        # Subtle per-board variation and a physical joint catch grazing light.
        shade = node("ShaderNodeMixRGB")
        shade.blend_type = "MULTIPLY"
        shade.inputs[0].default_value = 1
        shade.inputs[2].default_value = (.80, .78, .75, 1) if wood else (.87, .87, .87, 1)
        link(base, shade.inputs[1])
        link(shade.outputs[0], tile.inputs["Color2"])
        tile.inputs["Mortar Size"].default_value = .0015 if wood else .002
        base = tile.outputs[0]
    link(base, bs.inputs["Base Color"])
    variation = node("ShaderNodeMath")
    variation.operation = "MULTIPLY_ADD"
    spread = .13 if name == "floor_lvt" else .26
    variation.inputs[1].default_value = spread
    variation.inputs[2].default_value = rough-spread/2
    link(grain.outputs[0], variation.inputs[0])
    link(variation.outputs[0], bs.inputs["Roughness"])
    bump = node("ShaderNodeBump")
    bump.inputs["Strength"].default_value = .32
    bump.inputs["Distance"].default_value = relief
    # Albedo alone produces a flat dark material. Decouple relief from colour.
    link(grain.outputs[0], bump.inputs["Height"])
    if name == "floor_lvt":
        joint = node("ShaderNodeBump")
        joint.invert = True
        joint.inputs["Distance"].default_value = .0012
        joint.inputs["Strength"].default_value = .6
        link(tile.outputs["Fac"], joint.inputs["Height"])
        link(joint.outputs["Normal"], bump.inputs["Normal"])
    link(bump.outputs[0], bs.inputs["Normal"])
    return mat


def object_at(mesh, pos, parent=None):
    obj = bpy.data.objects.new(mesh.name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    obj.parent = parent
    obj.location = pos
    return obj


def turned(mat, profile, pos, parent=None, sides=24):
    # Cache identical profiles so each run shares the actual mesh data.
    key = (mat.name, tuple(profile), sides)
    if key not in PROFILES:
        mesh = bpy.data.meshes.new(mat.name)
        xyz = [(r*math.cos(i*math.tau/sides), r*math.sin(i*math.tau/sides), z)
               for z, r in profile for i in range(sides)]
        faces = [(j+i,j+(i+1)%sides,j+(i+1)%sides+sides,j+i+sides)
                 for j in range(0,len(xyz)-sides,sides) for i in range(sides)]
        faces.extend([tuple(reversed(range(sides))), tuple(range(len(xyz)-sides, len(xyz)))])
        mesh.from_pydata(xyz, [], faces)
        for poly in mesh.polygons:
            poly.use_smooth = len(poly.vertices) == 4
        mesh.materials.append(mat)
        PROFILES[key] = mesh
    return object_at(PROFILES[key], pos, parent)


PROFILES = {}


def soften(obj, radius):
    edge = obj.modifiers.new("Edge glints", "BEVEL")
    edge.width, edge.segments = radius, 3
    edge.harden_normals = True
    obj.modifiers.new("Plane normals", "WEIGHTED_NORMAL")


def bentwood_backs(scene):
    # The source's three disconnected tubes stop short of the seat. Join the
    # back in local coordinates while preserving each seat, legs and footprint.
    wood = bpy.data.materials["prop_bentwood"]
    rails = []
    for radius, width, height in ((.014, .187, .91), (.009, .118, .79)):
        path = bpy.data.curves.new("Bentwood back", "CURVE")
        path.dimensions, path.bevel_depth, path.bevel_resolution = "3D", radius, 4
        path.materials.append(wood)
        spline = path.splines.new("BEZIER")
        lower = [(-.12, -.126, .445), (-.17, -width, .659), (-.195, -.77*width, height-.062)]
        if radius < .01:
            lower[0] = (-.16, -.079, .45)
        points = lower + [(-.2, 0, height)] + [(x, -y, z) for x,y,z in reversed(lower)]
        spline.bezier_points.add(len(points)-1)
        for control, pos in zip(spline.bezier_points, points):
            control.co = pos
            control.handle_left_type = control.handle_right_type = "AUTO"
        rails.append(path)
    for obj in list(scene.objects):
        if not obj.name.startswith("prop_chair_") or obj.active_material != wood:
            continue
        bm = bmesh.new()
        bm.from_mesh(obj.data)
        upper = {v for v in bm.verts if v.co.z > .55}
        pending = list(upper)
        while pending:
            v = pending.pop()
            for edge in v.link_edges:
                other = edge.other_vert(v)
                if other not in upper:
                    upper.add(other)
                    pending.append(other)
        if not upper or min(v.co.z for v in upper) < .4:
            raise ValueError(f"Unexpected seat geometry for {obj.name}")
        bmesh.ops.delete(bm, geom=list(upper), context="VERTS")
        bm.to_mesh(obj.data)
        bm.free()
        for rail in rails:
            object_at(rail, (0,0,0), obj)


def fixtures(scene, metal, brass, bulb):
    for obj in list(scene.objects):
        name = obj.name
        if name.startswith(("prop_table_", "fix_bar_", "fix_counter_", "col_", "ceiling_ac_")):
            soften(obj, .005)
        if name.startswith("prop_chair_"):
            # Flat seat caps otherwise smear the sidewall normal across the seat.
            for polygon in obj.data.polygons:
                if len(polygon.vertices) > 12:
                    polygon.use_smooth = False
        if obj.type != "LIGHT":
            continue
        light = obj.data
        if name.startswith("light_fill"):
            light.color = (.95, .94, 1)
            light.energy *= 1.16
            # Keep the soft fill clear of the bar columns and above the
            # pendant line. Large square emitters cut the veneer in two.
            light.shape = "DISK"
            light.size = 2.45
            if name.startswith("light_fill_sp_1_"):
                obj.location.z = 3.22
                if abs(obj.location.x - 14.34) < .02:
                    obj.location.x -= .53
        elif name.startswith("light_wallwash"):
            light.color = (1, .82, .62)
            light.energy *= 1.26
            light.shadow_soft_size = .125
        elif name.startswith("light_track_t"):
            light.color = (1, .8, .61)
            light.energy *= .82
            light.shadow_soft_size = .11
            x, y, z = obj.location
            turned(metal, [(0,.047),(.124,.047),(.129,.041)], (x,y,z-.059))
            turned(bulb, [(0,.038),(.006,.038)], (x,y,z-.061))
            obj.location.z -= .08
        elif name.startswith("light_globe"):
            light.color = (1, .77, .51)
            light.shadow_soft_size = .12
            x, y, z = obj.location
            turned(bulb, [(0,.108),(.018,.116)], (x,y,z-.042))
            obj.location.z -= .07
        elif name.startswith("light_edison"):
            light.color = (1, .69, .39)
            x,y,z = obj.location
            turned(brass, [(0,.022),(.049,.022),(.055,.014)], (x,y,z+.056))
        elif name.startswith("light_blue"):
            light.energy *= .45
    for i in range(15):
        collar = turned(metal, [(0,.255),(.008,.262),(.032,.262),(.04,.255)],
                        (12.658, 1.57 + i*1.21, 3))
        collar.rotation_euler.x = math.pi / 2
    for y in (9.449, 15.249):
        for i in range(27):
            grille = turned(metal, [(0,.006),(.64,.006)], (11.337, y+.021*(i-13), 3.118), sides=8)
            grille.rotation_euler.y = math.pi/2


def barware(brass):
    rng = random.Random(125)
    bottles = [finish("Glazed " + c, c, .16, .21) for c in ("203630", "514027", "48291C", "1B2025", "69735A")]
    papers = [finish("Paper " + c, c, .7) for c in ("D3C3A4", "43382F", "F0E8D9", "8D4D34")]
    dark = finish("Shelf trim", "29231D", .29, .4)
    for z in (1.485, 1.835):
        for bay in range(8):
            for i in range(rng.randint(4, 8)):
                y = 7.32 + bay*.965 + i*.106 + rng.uniform(-.007,.007)
                location = (17.15+rng.uniform(-.012,.025), y, z)
                size = rng.choice((.8,.87,1,1.05))
                bottle = turned(rng.choice(bottles), [(0,.03),(.006,.04),(.156,.04),(.18,.038),
                                (.201,.019),(.21,.013),(.29,.013)], location)
                width = rng.choice((.84,.92,1,1.08))
                bottle.scale = (width,width,size)
                height = rng.choice((.056,.078,.094))
                paper = turned(rng.choice(papers), [(0,.0405),(height,.0405)], (0,0,.047), bottle)
                foil = rng.choice((brass,dark))
                for mark in (.005, height-.007):
                    turned(foil, [(0,.0408),(.0018,.0408)], (0,0,mark), paper)
                seal = turned(foil, [(0,.011),(.001,.011)], (-.0406,0,height*.57), paper)
                seal.rotation_euler.y = -math.pi/2
                bottle.rotation_euler.z = rng.uniform(-.65,.65)
                turned(rng.choice([dark,brass]), [(0,.014),(.026,.014)], (0,0,.268), bottle)
    for bay in range(9):
        turned(brass, [(0,.011),(1.22,.011)], (17.094, 7.21+.965*bay, .9))
    glass = finish("Crystal", "FBFFFA", .055)
    bs = glass.node_tree.nodes.get("Principled BSDF")
    bs.inputs["Transmission Weight"].default_value = 1
    bs.inputs["IOR"].default_value = 1.46
    for y in (8.47, 11.12, 13.12):
        turned(dark, [(0,.174),(.012,.18),(.022,.18),(.022,.175),(.012,.174)], (15.42,y,1.05))
        turned(brass, [(0,.18),(.003,.18)], (15.42,y,1.071))
        turned(glass, [(0,.048),(.01,.055),(.153,.055),(.207,.021),(.255,.024),
                       (.255,.02),(.207,.017),(.151,.05),(.012,.05)], (15.44,y,1.074))
        for dx,dy in ((-.091,-.064),(-.091,.055),(.043,.104),(.043,-.104))[:rng.choice((2,3,4))]:
            turned(glass, [(0,.029),(.006,.032),(.088,.039),(.088,.036),(.01,.029)],
                   (15.42+dx,y+dy,1.074))


def table_settings(scene, brass):
    # Decorative objects stay in local space so they follow furniture edits.
    rng = random.Random(915)
    ceramic = texture("Speckled clay", "BAAC95", .57, (45,45,38), .00018)
    leather = texture("Pressed coaster", "644231", .55, (58,58,48), .00012)
    crystal = bpy.data.materials["Crystal"]
    opal = finish("Wax shade", "FFE2AA", .29, glow=3.8)
    greens = [finish("Leaf " + c, c, .54) for c in ("546343", "455A40", "6D7956")]
    for i in range(1,5):
        table = scene.objects[f"prop_table_{i}"]
        x = [-.43,.22,-.31,.12][i-1]
        # Glassware stays on the individual tabletop when moved or replaced.
        for side in (-1,1):
            for dx in (-.73, .75):
                mat = turned(leather, [(0,.051),(.003,.053),(.004,.051)],
                             (dx+rng.uniform(-.018,.018), side*rng.uniform(.25,.31), .76), table)
                turned(crystal, [(0,.029),(.004,.033),(.009,.034),(.096,.037),(.098,.0365),
                                 (.098,.0345),(.095,.034),(.012,.031),(.009,.028)],
                       (0,0,.004), mat, 36)
        vase = turned(ceramic, [(0,.046),(.009,.056),(.063,.061),(.086,.058),(.123,.03),
                       (.137,.022),(.151,.022),(.152,.018),(.123,.016)], (x, 0, .76), table)
        for j in range(8):
            branch = turned(greens[0], [(0,.0015),(.24,.0008)], (0,0,.132), vase, 6)
            branch.rotation_euler = (rng.uniform(-.6,.6), rng.uniform(-.58,.58), j*2.4)
            branch.scale.z = rng.uniform(.62,1.13)
            for n in range(8):
                leaf = turned(rng.choice(greens), [(0,.001),(.015,.012),(.038,.014),
                              (.057,.007),(.065,.0004)], (0,0,.052+.025*n), branch, 8)
                leaf.scale.y = .08
                leaf.rotation_euler = (rng.uniform(.61,1.21), 0, n*2.4)
        lamp = turned(brass, [(0,.053),(.007,.054),(.013,.046),(.018,.009),
                      (.185,.006),(.193,.031)], (x+.239,.125,.76), table)
        turned(opal, [(0,.066),(.048,.049),(.067,.033),(.075,.014)], (0,0,.179), lamp)
        turned(brass, [(0,.068),(.005,.069),(.074,.034),(.078,.029)], (0,0,.19), lamp)
        light = bpy.data.lights.new("Table pool", "POINT")
        light.color = (1,.59,.26)
        light.energy = 1.35
        light.shadow_soft_size = .048
        obj = bpy.data.objects.new(light.name, light)
        scene.collection.objects.link(obj)
        obj.parent = lamp
        obj.location = (0,0,.15)


def projection(scene):
    ink = finish("Screen lettering", "292E2B", .9)
    for words, size, y in [("J O I N U S", .265, 1.79), ("P A R T Y    R O O M", .062, 1.54)]:
        text = bpy.data.curves.new("Projection", "FONT")
        text.body, text.size = words, size
        text.align_x = text.align_y = "CENTER"
        text.materials.append(ink)
        obj = bpy.data.objects.new("Projected title", text)
        scene.collection.objects.link(obj)
        obj.location = (11.459,.352,y)
        obj.rotation_euler = (math.pi/2,0,math.pi)


def style_room(scene):
    texture("floor_lvt", "706D66", .3, (3.8,3.8,3.8), .00065)
    texture("wall_charcoal", "595652", .74, (2,2,2), .0016)
    texture("prop_oak", "DEB27F", .33, (1,26,1), .00045, True)
    texture("prop_walnut", "976045", .36, (1,24,1), .00036, True)
    texture("prop_leather_black", "36302C", .48, (68,68,68), .0002)
    texture("bar_base", "34312E", .48, (1,1,32), .00045)
    texture("shelf_wood", "B48A63", .39, (19,1,1), .0004, True)
    texture("column_wood", "A27A5C", .5, (12,12,1), .006, True)
    texture("bar_top", "594E44", .24, (4,4,4), .0006)
    texture("prop_bentwood", "302720", .39, (12,12,2), .002)
    finish("prop_steel_black", "343434", .32, .56)
    finish("lamp_globe", "C7A67C", .26, .88)
    finish("led_warm", "FFE0AC", .45, glow=5)
    finish("lamp_edison", "FFCD83", .25, glow=20)
    finish("screen_emissive", "E7DED0", .83, glow=.26)
    metal = finish("Fixture metal", "383839", .34, .75)
    brass = finish("Satin brass", "B98A53", .31, .8)
    bulb = finish("Opal diffuser", "FFE3B1", .29, glow=4)
    bentwood_backs(scene)
    fixtures(scene, metal, brass, bulb)
    barware(brass)
    table_settings(scene, brass)
    projection(scene)


def catalog_meshes(entry):
    # A layout can only reference a local catalog ID, never a file or URL.
    filename = entry["glb"]
    path = (PROPS / filename).resolve()
    if not re.fullmatch(r"[a-zA-Z0-9_-]+\.glb", filename) or path.parent != PROPS.resolve():
        raise ValueError(f"Invalid catalog filename {filename!r}")
    size = entry["targetSizeM"]
    if len(size) != 3 or not all(math.isfinite(n) and n > 0 for n in size):
        raise ValueError(f"Invalid furniture dimensions for {filename}")
    preset = next(iter(entry.get("presets", [])), None)
    meshes, actual = furniture_model(path, entry.get("rotationDeg", 0), preset)
    return meshes, tuple(a/b for a,b in zip(size, actual))


def apply_lighting(scene, brightness, warmth, accent):
    # Relative black-body radiance at three visible wavelengths. Normalising
    # around 4000 K keeps the existing mix of warm pendants and cool fill.
    def ratio(nm):
        return math.expm1(1.4388e7 / (nm * 4000)) / math.expm1(1.4388e7 / (nm * warmth))

    rgb = [ratio(nm) for nm in (610, 550, 460)]
    luminance = sum(v * weight for v, weight in zip(rgb, (.2126, .7152, .0722)))
    tint = [v / luminance for v in rgb]
    for obj in scene.objects:
        if obj.type != "LIGHT":
            continue
        light = obj.data
        if not obj.name.startswith("light_blue"):
            light.color = tuple(c * t for c, t in zip(light.color, tint))
        light.energy *= brightness / 100
        if obj.name.startswith(("light_wallwash", "light_track", "light_globe", "light_edison",
                                "light_stage_accent", "light_backbar", "Table pool")):
            light.energy *= accent / 100
    for name in ("led_warm", "lamp_edison", "Opal diffuser", "Wax shade"):
        bs = bpy.data.materials[name].node_tree.nodes["Principled BSDF"]
        bs.inputs["Emission Strength"].default_value *= brightness * accent / 10000
        emission = bs.inputs["Emission Color"]
        emission.default_value = (*(c * t for c, t in zip(emission.default_value, tint)), 1)


def finish_piece(piece, mat, model):
    # These two GLBs use a single material with vertex pigments. Split the
    # pot or the console cabinet from foliage, soil and controls on a private copy.
    pigments = {"terrace_planter": {"BB785F", "D19273"}, "dj_console_booth": {"47575B", "657579"}}
    if model in pigments:
        mesh = piece.data = piece.data.copy()
        colors = mesh.color_attributes.active_color
        if not colors or colors.domain != "CORNER":
            raise ValueError(f"Missing pigment data for {model}")
        mesh.materials.append(mat)
        for face in mesh.polygons:
            key = "%02X%02X%02X" % tuple(round(c*255) for c in colors.data[face.loop_start].color_srgb[:3])
            if key in pigments[model]:
                face.material_index = len(mesh.materials) - 1
        return
    # Change only the object's finish, never the shared geometry or decorative children.
    for slot in piece.material_slots:
        if slot.name.startswith(("prop_steel", "prop_screen", "prop_neon", "prop_dart_face",
                                 "prop_billiard_cloth", "prop_felt", "Studio steel", "Studio bronze",
                                 "Studio brass", "Studio felt")):
            continue
        slot.link = "OBJECT"
        slot.material = mat


def apply_look(scene, look, instances):
    if not isinstance(look, dict) or look.keys() - {"floor", "wall", "furniture", "brightness", "warmth", "accent"}:
        raise ValueError("Invalid Joinus appearance")
    floor, wall = look.get("floor", "original"), look.get("wall", "original")
    if floor not in ("original", "oak", "walnut", "stone") or wall not in ("original", "ivory", "sage", "clay"):
        raise ValueError("Invalid Joinus finish")
    furniture = look.get("furniture", {})
    if not isinstance(furniture, dict) or furniture.keys() - instances.keys():
        raise ValueError("Unknown furniture finish target")
    brightness, warmth, accent = look.get("brightness", 100), look.get("warmth", 4000), look.get("accent", 100)
    for value, low, high in [(brightness, 50, 150), (warmth, 2700, 6500), (accent, 0, 150)]:
        if type(value) != int or not low <= value <= high:
            raise ValueError("Invalid Joinus lighting")
    if floor != "original":
        wood = floor != "stone"
        texture("floor_lvt", FINISHES[floor], .39 if wood else .28,
                (1, 22, 1) if wood else (1.7, 1.7, 1.7), .002, wood)
    if wall != "original":
        texture("wall_charcoal", FINISHES[wall], .8, (1, 1, 1), .006)
    materials = {}
    for name, key in furniture.items():
        if key not in ("oak", "walnut", "ivory", "sage", "charcoal"):
            raise ValueError(f"Invalid finish for {name}")
        if key not in materials:
            wood = key in ("oak", "walnut")
            materials[key] = texture("Joinus " + key, FINISHES[key], .38 if wood else .52,
                                     (1, 24, 1) if wood else (25, 25, 25), .001 if wood else .0002, wood)
        model, parts = instances[name]
        for piece in parts:
            finish_piece(piece, materials[key], model)
    if (brightness, warmth, accent) != (100, 4000, 100):
        apply_lighting(scene, brightness, warmth, accent)


def copy_furniture(scene, source, name, children):
    """Keep local decoration transforms and share mesh data, but not object overrides."""
    def duplicate(part, parent):
        obj = part.copy()
        obj.parent = parent
        scene.collection.objects.link(obj)
        for child in children.get(part, ()):
            duplicate(child, obj)
        return obj

    root = duplicate(source, source.parent)
    root.name = name
    return root


def apply_layout(scene, path):
    data = json.loads(path.read_text(encoding="utf-8-sig"))
    if data.get("version") != 1 or not isinstance(data.get("items"), list):
        raise ValueError("Expected Joinus layout version 1")
    catalog = {e["id"]: e for e in json.loads((PROPS / "catalog.json").read_text(encoding="utf-8"))["entries"]
               if e.get("enabled") and e["category"] in STUDIO_CATEGORIES and e["glb"] == e["id"] + ".glb"}
    cache = {}
    originals = {o.name: o for o in scene.objects if o.type == "MESH" and o.name.startswith("prop_")
                 and o.name != "prop_chandelier"}
    children = {}
    for part in scene.objects:
        if part.parent:
            children.setdefault(part.parent, []).append(part)
    instances = {key: (None, [o, *(c for c in children.get(o, ()) if c.type == "CURVE")])
                 for key, o in originals.items()}
    hidden = []
    seen = set()
    added = 0
    for item in data["items"]:
        if not isinstance(item, dict) or not isinstance(item.get("id"), str):
            raise ValueError("Invalid furniture ID")
        name = item["id"]
        obj = originals.get(name)
        new = NEW_ID.fullmatch(name)
        if new:
            added += 1
        elif not obj:
            raise ValueError(f"Unknown original furniture ID {name!r}")
        if name in seen or added > 60:
            raise ValueError(f"Unknown or duplicate furniture ID {name!r}")
        seen.add(name)
        model = item.get("catalogId")
        source = item.get("sourceId")
        deleted = item.get("deleted") is True
        if "sourceId" in item and (not new or "catalogId" in item or not isinstance(source, str)
                                 or source not in originals):
            raise ValueError(f"Invalid furniture source for {name!r}")
        if (new and not (model or source)) or ("catalogId" in item and
                (not isinstance(model, str) or model not in catalog)) or (
                deleted and (new or set(item) != {"id", "deleted"})):
            raise ValueError(f"Invalid catalog edit for {name!r}")
        if not new and (deleted or model):
            # A source may be deleted before its copy appears in the layout.
            hidden.append(obj)
        if deleted:
            del instances[name]
            continue
        x, y, angle = (item[k] for k in ("x", "y", "angle"))
        if not (all(type(n) in (int, float) and math.isfinite(n) for n in (x, y, angle))
                and .21 <= x <= 25.204 and .187 <= y <= 22.399):
            raise ValueError(f"Invalid transformation for {name}")
        if model:
            if model not in cache:
                cache[model] = catalog_meshes(catalog[model])
            meshes, scale = cache[model]
            parts = []
            instances[name] = (model, parts)
            for mesh in meshes:
                piece = add("Catalog_" + name, mesh, (x,y,0))
                parts.append(piece)
                piece.scale = scale
                piece.rotation_euler.z = math.radians(angle % 360)
        else:
            if source:
                obj = copy_furniture(scene, originals[source], name, children)
                instances[name] = (None, [obj, *(c for c in obj.children if c.type == "CURVE")])
            obj.location.x, obj.location.y = x, y
            obj.rotation_euler.z = math.radians(angle % 360)
    for obj in hidden:
        for part in [obj, *obj.children_recursive]:
            part.hide_render = True
    if "look" in data:
        apply_look(scene, data["look"], instances)


def photograph(scene, name, path, panorama_width=0):
    pos, target, lens, shift = VIEWS[name]
    cam = bpy.data.objects.new(name, bpy.data.cameras.new(name))
    scene.collection.objects.link(cam)
    scene.camera = cam
    cam.location = pos
    cam.rotation_euler = (Vector(target) - Vector(pos)).to_track_quat("-Z", "Y").to_euler()
    cam.data.lens = lens
    cam.data.shift_y = shift
    # Level optical axis and a slightly tighter reconstruction filter for fine rails.
    cam.data.sensor_fit = "HORIZONTAL"
    cam.data.sensor_width = 36
    scene.cycles.filter_width = 1.2
    scene.render.image_settings.quality = 98
    if panorama_width:
        # Preserve the photograph's optical axis. The viewer applies its own
        # perspective shift, so the full sphere must have a centred horizon.
        cam.data.type = "PANO"
        cam.data.panorama_type = "EQUIRECTANGULAR"
        cam.data.shift_y = 0
        scene.render.resolution_x = panorama_width
        scene.render.resolution_y = panorama_width // 2
        scene.cycles.samples = min(scene.cycles.samples, 64)
    # A viewer polling a running job must never see a half-written JPEG.
    pending = path.with_suffix(".pending.jpg")
    scene.render.filepath = str(pending)
    bpy.ops.render.render(write_still=True)
    if not pending.is_file() or pending.stat().st_size < 1024:
        raise RuntimeError(f"Missing rendered view {path}")
    pending.rename(path)


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--output", type=Path, required=True)
    cli.add_argument("--layout", type=Path)
    cli.add_argument("--width", type=int, default=3200)
    cli.add_argument("--samples", type=int, default=144)
    cli.add_argument("--view", choices=[*VIEWS, "both", "new", "intermediate"], default="both",
                     help="Select one stop, all views, the four extra destinations (new), or connecting stops (intermediate)")
    cli.add_argument("--format", choices=["photos", "panoramas", "all"], default="photos")
    cli.add_argument("--pano-width", type=int, default=6144)
    args = cli.parse_args(sys.argv[sys.argv.index("--")+1:])
    if not 320 <= args.width <= 4096 or not 1 <= args.samples <= 1024:
        cli.error("Use width 320–4096 and samples 1–1024")
    if not 1024 <= args.pano_width <= 8192 or args.pano_width % 2:
        cli.error("Use an even panorama width between 1024 and 8192")
    if args.view == "new":
        views = [v for v in VIEWS if v not in PHOTO_LENSES and v not in INTERMEDIATE]
    elif args.view == "intermediate":
        views = [v for v in VIEWS if v in INTERMEDIATE]
    else:
        views = list(VIEWS) if args.view == "both" else [args.view]
    if args.format == "photos" and not any(v in PHOTO_LENSES for v in views):
        cli.error("This stop is available with --format panoramas or --format all")
    folder = args.output.resolve()
    folder.mkdir(exist_ok=True, parents=True)
    paths = [(v, folder / f"{v}.jpg", 0) for v in PHOTO_LENSES
             if v in views and args.format != "panoramas"]
    if args.format != "photos":
        paths.extend((v, folder / f"{v}-360.jpg", args.pano_width) for v in views)
    if any(p.exists() or p.with_suffix(".pending.jpg").exists() for _, p, _ in paths):
        raise FileExistsError("Choose a new output folder to preserve previous renders")
    bpy.ops.wm.open_mainfile(filepath=str(SOURCE), use_scripts=False, load_ui=False)
    scene = bpy.context.scene
    configure(scene, args.width, args.samples)
    style_room(scene)
    if args.layout:
        apply_layout(scene, args.layout.resolve())
    for view, path, pano_width in paths:
        photograph(scene, view, path, pano_width)


if __name__ == "__main__":
    main()
