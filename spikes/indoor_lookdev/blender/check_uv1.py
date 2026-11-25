"""room_source.blend의 UV_Lightmap 겹침을 객체별로 셉니다(진단용).

    blender.exe -b output/blender/room_source.blend --python spikes/indoor_lookdev/blender/check_uv1.py
"""

import json

import bmesh
import bpy

UV1 = "UV_Lightmap"
statics = [o for o in bpy.data.objects if o.type == "MESH" and o.name.split("_")[0] in ("floor", "wall", "ceiling", "col", "fix")]
bpy.context.scene.tool_settings.use_uv_select_sync = False
result = {}
for obj in statics:
    for o in bpy.data.objects:
        o.select_set(False)
    obj.select_set(True)
    obj.data.uv_layers.active = obj.data.uv_layers[UV1]
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.select_all(action="DESELECT")
    bpy.ops.uv.select_overlap(extend=False)
    bm = bmesh.from_edit_mesh(obj.data)
    uv = bm.loops.layers.uv[UV1]
    bad = [f for f in bm.faces if all(l[uv].select for l in f.loops)]
    if bad:
        result[obj.name] = {"faces": len(bad), "areas_m2": sorted(round(f.calc_area(), 4) for f in bad)[:6], "normals": sorted({tuple(round(c, 2) for c in f.normal) for f in bad})[:6]}
    bpy.ops.object.mode_set(mode="OBJECT")
print("UV1_CHECK " + json.dumps(result))
