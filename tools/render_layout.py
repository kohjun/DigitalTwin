"""Render one trusted, server-prepared revision with Blender 4.3 in background mode.

The job folder contains scene.json and self-contained GLBs. Coordinates are metres;
Blender's glTF importer reverses the domain compiler's Z-up to Y-up transform.
"""
import json
import math
import re
import sys
from pathlib import Path

import bpy
from mathutils import Matrix, Vector

sys.path.insert(0, str(Path(__file__).resolve().parent))
from render_daylight import illuminate
from render_furniture import refine


def setup():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    bpy.ops.preferences.addon_enable(module="cycles")
    prefs = bpy.context.preferences.addons["cycles"].preferences
    for backend in ("OPTIX", "CUDA", "HIP", "METAL"):
        try:
            prefs.compute_device_type = backend
        except TypeError:
            continue
        prefs.get_devices()
        if any(device.type == backend for device in prefs.devices):
            for device in prefs.devices:
                device.use = device.type == backend
            scene.cycles.device = "GPU"
            break
    gpu = scene.cycles.device == "GPU"
    scene.cycles.samples = 96 if gpu else 40
    scene.cycles.use_adaptive_sampling = True
    scene.cycles.adaptive_threshold = .018
    scene.cycles.adaptive_min_samples = 12
    scene.cycles.use_denoising = True
    scene.cycles.max_bounces = 9
    scene.cycles.sample_clamp_indirect = 4
    scene.render.resolution_x, scene.render.resolution_y = (2560, 1440) if gpu else (1920, 1080)
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "JPEG"
    scene.render.image_settings.quality = 97
    scene.view_settings.look = "AgX - Medium High Contrast"
    return scene


def linear(color):
    def channel(v):
        c = v / 255
        return c / 12.92 if c <= .04045 else ((c + .055) / 1.055) ** 2.4
    return tuple(channel(v) for v in bytes.fromhex(color.removeprefix("#")))


def surface(name, color, finish="plaster"):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    tree = mat.node_tree
    bs = tree.nodes["Principled BSDF"]
    bs.inputs["Roughness"].default_value = {"oak": .4, "stone": .28, "grass": .94}.get(finish, .77)
    nodes, link = tree.nodes, tree.links.new
    coord = nodes.new("ShaderNodeTexCoord")
    mapping = nodes.new("ShaderNodeMapping")
    link(coord.outputs["Object"], mapping.inputs[0])
    mapping.inputs["Scale"].default_value = (1, 19, 1) if finish == "oak" else (1, 1, 1)
    tex = nodes.new("ShaderNodeTexNoise")
    link(mapping.outputs[0], tex.inputs[0])
    tex.inputs["Scale"].default_value = {"oak": 3, "stone": 2.5, "grass": 145, "plaster": 3.5}.get(finish, 8)
    tex.inputs["Detail"].default_value = 5
    ramp = nodes.new("ShaderNodeValToRGB")
    tones = {"plaster": (.90,1.03), "stone": (.79,1.08), "concrete": (.72,1.14)}
    for stop, factor in zip(ramp.color_ramp.elements, tones.get(finish, (.55, 1.15))):
        stop.color = (*(v * factor for v in linear(color)), 1)
    link(tex.outputs[0], ramp.inputs[0])
    base = ramp.outputs[0]
    timber = Path(__file__).resolve().parents[1] / "var/render-hotel/wood.jpg"
    if finish == "oak" and timber.is_file():
        image = nodes.new("ShaderNodeTexImage")
        image.image = bpy.data.images.load(str(timber), check_existing=True)
        image.projection = "BOX"
        mapping.inputs["Scale"].default_value = (.35,.35,.35)
        link(mapping.outputs[0], image.inputs[0])
        grain = nodes.new("ShaderNodeMixRGB")
        grain.blend_type = "MULTIPLY"
        grain.inputs[0].default_value = .62
        grain.inputs[1].default_value = (*(v*1.9 for v in linear(color)),1)
        link(image.outputs[0],grain.inputs[2])
        base = grain.outputs[0]
    if finish in ("oak", "stone"):
        brick = nodes.new("ShaderNodeTexBrick")
        link(coord.outputs["Object"], brick.inputs[0])
        brick.offset = .5 if finish == "oak" else 0
        for key, val in {"Scale": 1, "Mortar Size": .0016, "Mortar Smooth": .4,
                         "Brick Width": 1.6 if finish == "oak" else .6,
                         "Row Height": .15 if finish == "oak" else .6}.items():
            brick.inputs[key].default_value = val
        link(base, brick.inputs["Color1"])
        link(base, brick.inputs["Color2"])
        brick.inputs["Mortar"].default_value = (*(v*.48 for v in linear(color)),1)
        base = brick.outputs[0]
    if name == "Paint":
        # A narrow, tone-on-tone skirting line follows the actual wall faces.
        position = nodes.new("ShaderNodeNewGeometry")
        xyz = nodes.new("ShaderNodeSeparateXYZ")
        link(position.outputs["Position"], xyz.inputs[0])
        band = nodes.new("ShaderNodeValToRGB")
        band.color_ramp.interpolation = "CONSTANT"
        band.color_ramp.elements[0].color = (.53,.48,.43,1)
        band.color_ramp.elements[1].position = .092
        band.color_ramp.elements.new(.086).color = (.17,.14,.12,1)
        link(xyz.outputs["Z"],band.inputs[0])
        trim = nodes.new("ShaderNodeMixRGB")
        trim.blend_type = "MULTIPLY"
        trim.inputs[0].default_value = 1
        link(base,trim.inputs[1])
        link(band.outputs[0],trim.inputs[2])
        base = trim.outputs[0]
    link(base, bs.inputs["Base Color"])
    bump = nodes.new("ShaderNodeBump")
    bump.inputs["Strength"].default_value = .36 if finish=="grass" else .17
    bump.inputs["Distance"].default_value = .035 if finish == "grass" else .002
    link(base, bump.inputs["Height"])
    link(bump.outputs[0], bs.inputs["Normal"])
    return mat


def add(name, data, position=(0, 0, 0)):
    o = bpy.data.objects.new(name, data)
    bpy.context.scene.collection.objects.link(o)
    o.location = position
    return o


def import_meshes(path):
    # Flatten only evaluated world transforms, keeping vertex colours, UVs and PBR maps.
    bpy.ops.import_scene.gltf(filepath=str(path), import_shading="NORMALS")
    meshes = [o for o in bpy.context.selected_objects if o.type == "MESH"]
    if not meshes:
        raise ValueError(f"No mesh in {path.name}")
    return meshes


def furniture_model(path, correction, preset):
    turn = Matrix.Rotation(math.radians(correction), 4, "Z")
    meshes = import_meshes(path)
    for o in bpy.context.selected_objects:
        o.hide_render = True
    models = []
    for o in meshes:
        mesh = o.data.copy()
        mesh.transform(turn @ o.matrix_world)
        models.append(mesh)
    low = [min(v.co[i] for mesh in models for v in mesh.vertices) for i in range(3)]
    high = [max(v.co[i] for mesh in models for v in mesh.vertices) for i in range(3)]
    size = [b-a for a,b in zip(low, high)]
    if min(size) <= .00001:
        raise ValueError(f"Degenerate furniture in {path.name}")
    for mesh in models:
        mesh.transform(Matrix.Translation((-low[0]-size[0]/2, -low[1]-size[1]/2, -low[2])))
        if preset:
            refine(mesh, preset)
    return models, size


def prism(points, z, height, mat):
    n = len(points)
    if sum(x*points[(i+1)%n][1]-y*points[(i+1)%n][0] for i,(x,y) in enumerate(points)) < 0:
        points = list(reversed(points))
    vertices = [(x,y,h) for h in (z,z+height) for x,y in points]
    faces = [tuple(reversed(range(n))), tuple(range(n,n*2))]
    faces.extend((i,(i+1)%n,(i+1)%n+n,i+n) for i in range(n))
    mesh = bpy.data.meshes.new("Measured geometry")
    mesh.from_pydata(vertices, [], faces)
    mesh.materials.append(mat)
    o = add(mat.name, mesh)
    bevel = o.modifiers.new("Rounded edges", "BEVEL")
    bevel.width, bevel.segments = .008, 3
    return o


def event_furniture(item, base, w, d, height, angle, color, materials, parts):
    """Model only explicitly recognised built-ins. Customer assets always take priority."""
    kind = item.get("model_preset") or item["type"]
    if (kind not in ("chair_row", "screen", "booth") or kind != item["type"] or
            item.get("model_asset_id") or item["footprint"]["shape"] != "rect"):
        return False

    def finish(name, tint):
        key = (name, tint)
        if key not in materials:
            mat = surface(name, tint)
            shader = mat.node_tree.nodes["Principled BSDF"]
            if name == "Powder-coated steel":
                shader.inputs["Metallic"].default_value = .55
                shader.inputs["Roughness"].default_value = .34
            elif name == "Upholstery":
                shader.inputs["Sheen Weight"].default_value = .24
            materials[key] = mat
        return materials[key]

    cx, cy = item["footprint"]["center"]
    c, s = math.cos(angle), math.sin(angle)

    def part(name, x, y, z, width, depth, h, mat, radius=.005):
        key = (name, width, depth, h, mat, radius)
        template = parts.get(key)
        if template is None:
            a, b = width / 2, depth / 2
            obj = prism([(-a,-b), (a,-b), (a,b), (-a,b)], 0, h, mat)
            obj.modifiers["Rounded edges"].width = min(radius, .45 * min(width, depth, h))
            parts[key] = obj
        else:
            obj = template.copy()
            bpy.context.scene.collection.objects.link(obj)
        obj.name = item["id"] + " " + name
        obj.location = (cx + x*c - y*s, cy + x*s + y*c, base + z)
        obj.rotation_euler.z = angle

    steel = finish("Powder-coated steel", "#41454b")
    if kind == "booth":
        if item.get("model_preset") != "booth":
            return False
        trim = finish("Booth finish", color or "#b57c47")
        board = finish("Exhibition panel", "#edece8")
        post = min(.065, w*.035, d*.05)
        rail = min(.08, height*.06)
        header = min(.22, height*.12)
        # Domain +Y is the back wall. Leave the front and sides open.
        part("back panel", 0, (d-post)/2, 0, w-2*post, post, height-rail, board)
        part("back trim", 0, (d-post)/2, height-rail, w-2*post, post, rail, trim)
        for side in (-1, 1):
            x = side*(w-post)/2
            for y in (-(d-post)/2, (d-post)/2):
                part("upright", x, y, 0, post, post, height, steel)
            part("side rail", x, 0, height-rail, post, d-2*post, rail, steel)
        part("fascia", 0, -(d-post)/2, height-header, w-2*post, post, header, trim)
        # An offset counter leaves the right-hand end free for access.
        top = min(.95, height*.42)
        slab = min(.045, top*.07)
        depth = min(.55, d*.30)
        x, y = -w*.09, -d*.23
        part("countertop", x, y, top-slab, w*.62, depth, slab, trim, .012)
        part("counter face", x, y-depth*.37, 0, w*.54, depth*.08, top-slab, board)
        for side in (-1, 1):
            part("counter end", x+side*w*.28, y, 0, w*.02, depth*.83, top-slab, trim)
        return True
    if kind == "screen":
        frame = finish("Screen frame", color or "#222936")
        canvas = finish("Projection cloth", "#fafaf7")
        stand = min(.65, height * .28)
        panel = height - stand
        foot = min(.04, stand * .25)
        part("base", 0, 0, 0, w*.46, d, foot, steel)
        part("post", 0, 0, foot, min(.08, w*.12), d*.18, stand-foot, steel)
        part("frame", 0, 0, stand, w, d*.16, panel, frame)
        # A freestanding projection sheet is white on both sides.
        for side in (-1, 1):
            part("cloth", 0, side*d*.09, stand+panel*.035, w*.956, d*.02, panel*.93, canvas)
        return True

    # Keep the same pitch as PropModels. Bound malformed customer counts so
    # a tiny footprint with a huge declared capacity cannot exhaust Blender.
    count = item.get("seat_count") or max(1, min(12, round(w/.56)))
    if count > 256 or count > max(1, int(w/.18)):
        return False
    fabric = finish("Upholstery", color or "#5c4a3e")
    gap = min(.04, w/count*.12)
    width = (w-gap*(count-1))/count
    seat = min(.46, height*.52)
    thickness = min(.075, seat*.24)
    leg = min(.032, width*.08, d*.08)
    for index in range(count):
        x = (index-(count-1)/2)*(width+gap)
        part("seat", x, -d*.055, seat-thickness, width*.92, d*.82, thickness, fabric, .027)
        part("back", x, d*.41, seat+(height-seat)*.12, width*.88, d*.16,
             (height-seat)*.88, fabric, .032)
        for side in (-1, 1):
            xx = x + side*width*.38
            part("front leg", xx, -d*.35, 0, leg, leg, seat-thickness, steel)
            part("rear leg", xx, d*.35, 0, leg, leg, seat+(height-seat)*.28, steel)
    return True


def furnish(folder, data):
    catalog = {key: row for row in data["catalog"] for key in row["objectIds"]}
    cache, materials, parts = {}, {}, {}
    walk = data["walk"]
    for item in data["layout"]["objects"]:
        fp = item["footprint"]
        base = walk.get("object_bases_m", {}).get(item["id"], 0)
        height = max(.001, item["height_m"])
        color = item.get("color")
        if not re.fullmatch(r"#[0-9A-Fa-f]{6}", color or ""):
            color = None
        model = catalog.get(item["id"])
        if fp["shape"] == "polygon":
            prism(fp["points"], base, height, surface(item["id"], color or "#ae9370"))
            continue
        w,d = fp["size"] if fp["shape"] == "rect" else (2*fp["radius_m"],)*2
        angle = math.radians(fp.get("rotation_deg", 0))
        if model:
            preset = None if item.get("model_asset_id") or color else item.get("model_preset")
            key = (model["glb"], model.get("rotationDeg") or 0, preset)
            if key not in cache:
                cache[key] = furniture_model(folder/key[0], key[1], key[2])
            meshes, size = cache[key]
            for mesh in meshes:
                o = add(item["id"], mesh, (*fp["center"], base))
                o.rotation_euler.z = angle
                o.scale = (w/size[0], d/size[1], height/size[2])
                if color:
                    paint = surface("Custom finish", color)
                    for slot in o.material_slots:
                        slot.link = "OBJECT"
                        slot.material = paint
        else:
            if event_furniture(item, base, w, d, height, angle, color, materials, parts):
                continue
            if fp["shape"] == "circle":
                points = [(w/2*math.cos(i*math.tau/64),d/2*math.sin(i*math.tau/64)) for i in range(64)]
            else:
                points = [(-w/2,-d/2),(w/2,-d/2),(w/2,d/2),(-w/2,d/2)]
            o = prism(points, base, height, surface(item["id"], color or "#ae9370"))
            o.location = (*fp["center"], 0)
            o.rotation_euler.z = angle
    for door in walk.get("closed_doors", []):
        a, b = Vector(door["start"]), Vector(door["end"])
        normal = (b-a).orthogonal().normalized() * .025
        prism([a+normal,b+normal,b-normal,a-normal],door["base_m"],door["height_m"],surface("Door","#916b4b","oak"))


def shell(folder, style, overview):
    wall = surface("Paint", style.get("wall_color", "#F2E9DC"))
    floor = surface("Floor", style.get("floor_color", "#D6C9B7"), style.get("floor_finish", "stone"))
    ceiling = surface("Ceiling", "#F9F6EE")
    outside = floor if style else surface("Deck", "#bfa37d", "oak")
    for o in import_meshes(folder/"room.glb"):
        name = o.name.split(".")[0]
        if name == "ceiling" and overview:
            o.hide_render = True
        if name in ("ceiling","walls","columns","floor","floor_survey","terrace","steps"):
            o.data.materials.clear()
            o.data.materials.append({"ceiling":ceiling,"floor":floor,"floor_survey":outside,"terrace":outside,"steps":floor}.get(name,wall))
        if name == "walls" and overview:
            # Cap each wall section for the dollhouse view, keeping the floor plan unscaled.
            for vertex in o.data.vertices:
                vertex.co.z = min(.48, vertex.co.z)
        if name in ("walls", "columns"):
            bevel = o.modifiers.new("Soft edge", "BEVEL")
            bevel.width, bevel.segments = .008, 2


def lighting(scene, data, style, center, extent, overview):
    illuminate(scene, data, style, center, extent, overview)
    # Meter the virtual interior separately from the open-air/overhead shot.
    ev = -.48 if overview else -1.15
    if not overview and any(s["kind"] == "outdoor" for s in data.get("geometry",{}).get("floors",[{}])[0].get("spaces",[])):
        from mathutils.geometry import intersect_point_tri_2d, tessellate_polygon
        pos = scene.camera.location.xy
        for room in data["geometry"]["floors"][0]["spaces"]:
            if room["kind"] != "outdoor":
                continue
            ring = [Vector(p) for p in room["boundary"]]
            if any(intersect_point_tri_2d(pos,ring[i],ring[j],ring[k]) for i,j,k in tessellate_polygon([ring])):
                ev = -.32
                break
    scene.view_settings.exposure = math.log2(style.get("exposure",1)) + ev
    if style.get("contrast",1) != 1 or style.get("saturation",1) != 1:
        scene.use_nodes = True
        tree = scene.node_tree
        saturation = tree.nodes.new("CompositorNodeHueSat")
        saturation.inputs["Saturation"].default_value = style["saturation"]
        contrast = tree.nodes.new("CompositorNodeBrightContrast")
        contrast.inputs["Contrast"].default_value = (style["contrast"]-1)*40
        tree.links.new(tree.nodes["Render Layers"].outputs["Image"], saturation.inputs["Image"])
        tree.links.new(saturation.outputs[0], contrast.inputs[0])
        tree.links.new(contrast.outputs[0], tree.nodes["Composite"].inputs[0])


def compose(scene, bounds, stop, panorama=False):
    a,b = Vector(bounds["min"]), Vector(bounds["max"])
    mid = (a+b)*.5
    span = max(b-a)
    cam = add("Camera", bpy.data.cameras.new("Preview"))
    scene.camera = cam
    cam.data.clip_end = max(300,span*5)
    if stop:
        heading, pitch = math.radians(stop["heading_deg"]), math.radians(stop["pitch_deg"])
        level = stop.get("level_m", 0)
        cam.location = (*stop["pos"],level+1.65)
        aim = Vector((math.cos(heading)*math.cos(pitch), math.sin(heading)*math.cos(pitch),math.sin(pitch)))
        cam.rotation_euler = aim.to_track_quat("-Z","Y").to_euler()
        cam.data.lens = 20
        # Keep verticals straight for ordinary architectural views, while
        # retaining intentional steep upward/downward tour views.
        if not panorama and abs(pitch) < math.radians(25):
            cam.rotation_euler = Vector((math.cos(heading),math.sin(heading),0)).to_track_quat("-Z","Y").to_euler()
            cam.data.shift_y = math.tan(pitch) * cam.data.lens / cam.data.sensor_width
        if panorama:
            cam.data.type = "PANO"
            cam.data.panorama_type = "EQUIRECTANGULAR"
            width = 4096 if scene.cycles.device == "GPU" else 3072
            scene.render.resolution_x, scene.render.resolution_y = width, width // 2
    else:
        cam.data.type = "ORTHO"
        center = Vector((*mid,0))
        direction = Vector((.42,-1,1.14) if b.x-a.x >= b.y-a.y else (1,-.42,1.14))
        cam.location = center + direction * max(6,span)
        cam.rotation_euler = (-direction).to_track_quat("-Z","Y").to_euler()
        bpy.context.view_layer.update()
        local = cam.matrix_world.inverted()
        corners = [local @ obj.matrix_world @ Vector(p) for obj in scene.objects
                   if obj.type == "MESH" and not obj.hide_render for p in obj.bound_box]
        lo = Vector([min(p[i] for p in corners) for i in range(3)])
        hi = Vector([max(p[i] for p in corners) for i in range(3)])
        cam.data.ortho_scale = max(hi.x-lo.x,(hi.y-lo.y)*16/9)*1.13
        cam.location += cam.rotation_euler.to_matrix() @ Vector(((lo.x+hi.x)/2,(lo.y+hi.y)/2,0))
    return mid, span


def run(folder):
    data = json.loads((folder/"scene.json").read_text(encoding="utf8"))
    scene = setup()
    style = data["layout"].get("appearance") or {}
    tour = data["layout"].get("tour") or []
    panorama = data.get("panorama")
    stop = panorama or (tour[0] if tour else None)
    shell(folder, style, not stop)
    furnish(folder, data)
    center, span = compose(scene, data["walk"]["bounds"], stop, panorama=bool(panorama))
    lighting(scene, data, style, center, span, not stop)
    scene.render.filepath = str(folder/"result.jpg")
    bpy.ops.render.render(write_still=True)


if __name__ == "__main__":
    run(Path(sys.argv[sys.argv.index("--")+1]).resolve())
