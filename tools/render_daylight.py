"""Photographic lighting rig for measured spaces, in Blender metres."""
import math
from pathlib import Path

import bpy
from mathutils import Vector
from mathutils.geometry import tessellate_polygon

ENVIRONMENT = Path(__file__).resolve().parents[1] / "var/render-hotel/garden_nook_4k.hdr"


def area(pos, target, watts, size, color, height=None):
    light = bpy.data.lights.new("Soft reflection", "AREA")
    light.energy, light.color, light.size = watts, color, size
    if height:
        light.shape = "RECTANGLE"
        light.size_y = height
    lamp = bpy.data.objects.new(light.name, light)
    bpy.context.scene.collection.objects.link(lamp)
    lamp.location = pos
    lamp.rotation_euler = (Vector(target)-Vector(pos)).to_track_quat("-Z", "Y").to_euler()


def world(scene, mood, overview):
    scene.world = bpy.data.worlds.new("Ambient daylight")
    scene.world.use_nodes = True
    tree = scene.world.node_tree
    bg = tree.nodes["Background"]
    bg.inputs["Strength"].default_value = {"day": .58, "warm": .36, "evening": .09}[mood]
    if not overview and ENVIRONMENT.is_file():
        env = tree.nodes.new("ShaderNodeTexEnvironment")
        env.image = bpy.data.images.load(str(ENVIRONMENT), check_existing=True)
        tree.links.new(env.outputs[0], bg.inputs[0])
    else:
        bg.inputs[0].default_value = (.44,.55,.79,1) if mood == "evening" else (.82,.89,1,1)
    if overview:
        # A neutral studio backdrop without changing diffuse illumination.
        paths = tree.nodes.new("ShaderNodeLightPath")
        mix = tree.nodes.new("ShaderNodeMixRGB")
        mix.inputs[1].default_value = bg.inputs[0].default_value
        mix.inputs[2].default_value = (1.8,1.68,1.5,1)
        tree.links.new(paths.outputs["Is Camera Ray"],mix.inputs[0])
        tree.links.new(mix.outputs[0],bg.inputs[0])


def room_centre(ring):
    # Use the area centroid unless it falls outside an irregular room.
    triangles = tessellate_polygon([ring])
    weighted = Vector((0,0))
    largest = None
    total = 0
    for i,j,k in triangles:
        a,b,c = ring[i],ring[j],ring[k]
        area_m2 = abs((b-a).cross(c-a))*.5
        centre = (a+b+c)/3
        weighted += centre*area_m2
        total += area_m2
        if not largest or area_m2 > largest[0]:
            largest = (area_m2,centre)
    if not total:
        return None
    center = weighted/total
    inside = False
    for a,b in zip(ring,ring[1:]+ring[:1]):
        if (a.y > center.y) != (b.y > center.y) and center.x < a.x+(b.x-a.x)*(center.y-a.y)/(b.y-a.y):
            inside = not inside
    return (center if inside else largest[1]), total


def illuminate(scene, data, style, center, extent, overview):
    mood = style.get("light","day")
    world(scene, mood, overview)
    tint = {"day":(1,.90,.76), "warm":(1,.72,.44), "evening":(1,.61,.3)}[mood]
    floor = data.get("geometry",{}).get("floors",[{}])[0]
    rooms = {s["id"]:s for s in floor.get("spaces",[])}
    outdoor = {k for k,s in rooms.items() if s["kind"]=="outdoor" or not s.get("ceiling_m")}
    apertures = []
    for opening in floor.get("openings",[]):
        room = rooms.get(opening["space_id"])
        if not room or room["id"] in outdoor:
            continue
        if opening.get("connects_to") in rooms.keys()-outdoor:
            continue
        ring = [Vector(p) for p in room["boundary"]]
        i = opening["edge_index"]
        side = (ring[(i+1)%len(ring)]-ring[i]).normalized()
        direction = 1 if sum(a.cross(b) for a,b in zip(ring,ring[1:]+ring[:1]))>0 else -1
        inward = Vector((-side.y,side.x))*direction
        w,h = opening["width_m"],opening["height_m"]
        middle = ring[i]+side*(opening["offset_m"]+.5*w)
        z = (opening.get("sill_m") or 0)+h*.5
        apertures.append((w*h, inward, side, middle, w,h,z))
    direction = Vector((-.82,-.41,-1))
    if apertures and not overview:
        _,normal,tangent,*_ = max(apertures,key=lambda o:o[0])
        direction = Vector((*(normal+.19*tangent),-.32))
    sun = bpy.data.lights.new("Late morning","SUN")
    sun.energy = {"day":8.2, "warm":5.2, "evening":.42}[mood] * (.53 if overview else 1)
    sun.color, sun.angle = tint,.055 if not overview else .16
    obj = bpy.data.objects.new("Sun",sun)
    scene.collection.objects.link(obj)
    obj.rotation_euler=direction.to_track_quat("-Z","Y").to_euler()
    if overview or not rooms:
        area((*center,extent*.9),(*center,0),extent**2*7,extent*.76,(1,.97,.91))
        return
    for size,normal,_,mid,w,h,z in sorted(apertures,key=lambda a:-a[0])[:16]:
        # Outside the reveal: closed doors still block the source.
        area((*(mid-normal*.25),z),(*(mid+normal*2),z-.32),
             min(1500,size*{"day":32,"warm":23,"evening":6}[mood]),w*.92,(.82,.91,1),h*.92)
    for key,room in rooms.items():
        if key in outdoor:
            continue
        ring = [Vector(p) for p in room["boundary"]]
        metrics = room_centre(ring)
        if not metrics:
            continue
        mid, sqm = metrics
        z = room["ceiling_m"]
        scale = min(1.5,max(.45,z/3.3))
        # Broad diffuse ceiling bounce, independent of the camera position.
        area((*mid,z-.12),(*mid,0),min(3200,sqm*2.35)*scale,min(6,math.sqrt(sqm)*.57),tint)
        # Soft grazing light reveals the surface without adding objects to the plan.
        for a,b in sorted(zip(ring,ring[1:]+ring[:1]),key=lambda pair:-(pair[1]-pair[0]).length)[:6]:
            span = (b-a).length
            if span < 2.2:
                continue
            count = min(5,max(1,round(span/3.3)))
            for i in range(count):
                p = a.lerp(b,(i+.5)/count)
                off = (mid-p).normalized()*min(.72,(mid-p).length*.42)
                area((*(p+off),z-.12),(*p,z*.45),17*scale,.68,tint)
