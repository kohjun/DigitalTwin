"""Small, entirely in-memory fixtures for issuing and checking archived 3D scenes."""

import json
import struct
from io import BytesIO

import pytest
from edt_api.edition_glb import validate_edition_glb
from fastapi import HTTPException
from PIL import Image


def _pack(scene: dict, binary: bytes) -> bytes:
    metadata = json.dumps(scene).encode()
    metadata += b" " * (-len(metadata) % 4)
    binary += b"\0" * (-len(binary) % 4)
    header = struct.pack("<4sIIII", b"glTF", 2, 28 + len(metadata) + len(binary), len(metadata), 0x4E4F534A)
    return header + metadata + struct.pack("<II", len(binary), 0x004E4942) + binary


def _triangle(floors: int = 1, tag: str = "") -> tuple[dict, bytes]:
    binary = struct.pack("<9f", 0, 0, 0, 1, 0, 0, 0, 1, 0)
    marker = {"version": 1, "floors": floors, "engine": "three-187"}
    return {
        "asset": {"version": "2.0", "generator": "THREE.GLTFExporter r187"},
        "scene": 0,
        "scenes": [{"nodes": list(range(floors)), "extras": {"dreyfuss": marker}}],
        "nodes": [{"mesh": 0, "name": f"{tag} {i+1}층", "extras": {"dlFloor": i}} for i in range(floors)],
        "meshes": [{"primitives": [{"attributes": {"POSITION": 0}, "material": 0}]}],
        "materials": [{"pbrMetallicRoughness": {"baseColorFactor": [1, 1, 1, 1]}}],
        "accessors": [{"bufferView": 0, "componentType": 5126, "type": "VEC3", "count": 3,
                       "min": [0, 0, 0], "max": [1, 1, 0]}],
        "bufferViews": [{"buffer": 0, "byteLength": len(binary)}],
        "buffers": [{"byteLength": len(binary)}],
    }, binary


def _image(document: dict, data: bytes, kind: str = "PNG", size: tuple[int, int] = (8, 8)) -> bytes:
    stream = BytesIO()
    Image.new("RGB", size, "white").save(stream, format=kind)
    content = stream.getvalue()
    view = len(document["bufferViews"])
    document["bufferViews"].append({"buffer": 0, "byteOffset": len(data), "byteLength": len(content)})
    document.setdefault("images", []).append({"bufferView": view, "mimeType": "image/" + kind.lower()})
    result = data + content + b"\x00" * (-len(content) % 4)
    document["buffers"][0]["byteLength"] = len(result)
    return result


def _archive(floors: int = 1, tag: str = "") -> tuple[dict, bytes]:
    doc, binary = _triangle(floors, tag)
    marker = doc["scenes"][0]["extras"]["dreyfuss"]
    pose = {"eye": [0, 1.55, 0], "target": [0, 1.55, -1]}
    marker["site"] = {"center": [1, 1], "size": [2, 2], "height": 3, "walkable": False, "walk": [pose, pose]}
    marker["paper"] = [{"lines": False, "color": "#fffbf5", "vertices": [0, 0, 0, 1, 0, 0, 0, 1, 0]}]
    marker["levels"] = []
    marker["views"] = []
    doc["materials"][0]["extras"] = {"dlSurface": {
        "side": 0, "depthWrite": True, "depthTest": True, "toneMapped": True,
        "polygonOffset": False, "factor": 0, "units": 0,
    }}
    for i, node in enumerate(doc["nodes"][:floors]):
        elevation = 3 * i
        light = {"x": 1, "z": -1, "h": 3, "dx": -0.79, "dz": 0.54, "elevation": elevation, "span": 6,
                 "inside": True, "fillGain": 1, "exposure": 1, "evening": False}
        marker["levels"].append({"light": light, "elevation": elevation, "offset": [0, 0], "bulbs": []})
        marker["views"].append(i)
        binary = _image(doc, binary, "JPEG", (24, 16))
        start = len(doc["nodes"])
        node["children"] = [start, start + 1, start + 2]
        for layer in range(3):
            doc["nodes"].append({"name": f"DL_LAYER_{i}_{layer}", "extras": {"dlLayer": layer}})
        # Preserve the other two named groups even for an empty test space.
        doc["nodes"][start]["mesh"] = node.pop("mesh")
    return doc, binary


def edition_glb(floors: int = 1, tag: str = "") -> bytes:
    return _pack(*_archive(floors, tag))


def _reject(data: bytes, floors: int = 1, *, archive: bool = False):
    with pytest.raises(HTTPException) as exc:
        validate_edition_glb(data, floors, archive=archive)
    assert exc.value.status_code == 422


def test_materials_instances_and_original_images_can_be_stored_together():
    scene, data = _triangle(2)
    data = _image(scene, data)
    data = _image(scene, data, "JPEG")
    data = _image(scene, data, "JPEG")
    scene["scenes"][0]["extras"]["dreyfuss"]["views"] = [1, 2]
    scene["textures"] = [{"source": 0}]
    scene["materials"][0]["pbrMetallicRoughness"]["baseColorTexture"] = {"index": 0}
    scene["nodes"][1]["extensions"] = {"EXT_mesh_gpu_instancing": {"attributes": {"TRANSLATION": 0}}}
    scene["extensionsUsed"] = scene["extensionsRequired"] = ["EXT_mesh_gpu_instancing"]
    scene["nodes"].append({"mesh": 0, "extras": {"dlLayer": "ink"}})
    scene["nodes"][0]["children"] = [2]
    validate_edition_glb(_pack(scene, data), 2)
    scene["scenes"][0]["extras"]["dreyfuss"]["views"] = [1, 3]
    _reject(_pack(scene, data), 2)


def test_only_a_single_full_binary_is_accepted():
    data = edition_glb(1)
    validate_edition_glb(data, 1)
    _reject(data, 2)
    for broken in (b"", data[:-1], data + b"junk", data.replace(b"BIN\x00", b"TEXT"),
                   data.replace(b"JSON", b"XSON"), data[:4] + b"\1" + data[5:]):
        _reject(broken)


def test_ink_lines_and_point_lights():
    scene, data = _triangle()
    scene["meshes"][0]["primitives"][0]["mode"] = 1
    scene["accessors"][0]["count"] = 2
    scene["extensions"] = {"KHR_lights_punctual": {"lights": [{"type": "point", "color": [1, 1, 1]}]}}
    scene["extensionsUsed"] = ["KHR_lights_punctual"]
    scene["nodes"].append({"extensions": {"KHR_lights_punctual": {"light": 0}}})
    scene["nodes"][0]["children"] = [1]
    validate_edition_glb(_pack(scene, data), 1)
    scene["nodes"][1]["extensions"]["KHR_lights_punctual"]["light"] = 1
    _reject(_pack(scene, data))


@pytest.mark.parametrize("bad", [
    lambda d: d["buffers"][0].update(uri="https://example.org/prop.bin"),
    lambda d: d.update(images=[{"uri": "data:image/png;base64,AA=="}]),
    lambda d: d.update(images=[{"uri": "/private/textures/carpet.png"}]),
    lambda d: d["nodes"][0]["extras"].update(script="alert(1)"),
    lambda d: d["nodes"][0]["extras"].update(image="blob:asset"),
    lambda d: d.update(extensionsUsed=["SCRIPT_extension"]),
    lambda d: d.update(extensionsRequired=["KHR_texture_transform"]),
    lambda d: d["scenes"][0]["extras"]["dreyfuss"].update(version=2),
    lambda d: d["nodes"][0].update(mesh=-1),
    lambda d: d["nodes"][0].update(mesh=True),
    lambda d: d["nodes"][0].pop("mesh"),
    lambda d: d["nodes"][0].update(children=[0]),
    lambda d: d["nodes"][0].update(extras={"dlFloor": 1}),
    lambda d: d["nodes"].append({"mesh": 0}),
    lambda d: d["accessors"][0].update(count=2**32),
    lambda d: d["accessors"][0].update(byteOffset=16),
    lambda d: d["accessors"][0].update(sparse={}),
    lambda d: d["bufferViews"][0].update(byteStride=4),
    lambda d: d["bufferViews"][0].update(byteOffset=-4),
    lambda d: d["bufferViews"][0].update(byteLength=2**32),
    lambda d: d["meshes"][0]["primitives"][0].update(material=2),
    lambda d: d["meshes"][0]["primitives"][0].update(mode=1),
    lambda d: d["nodes"][0].update(camera=-1),
    lambda d: d["materials"][0].update(normalTexture={"index": -1}),
    lambda d: d["materials"][0].update(emissiveFactor=[1.0, 0.0, float("inf")]),
    lambda d: d["nodes"][0].update(extensions={"EXT_mesh_gpu_instancing": {"attributes": {"SCALE": 1}}}),
])
def test_invalid_metadata_or_references_rejected(bad):
    scene, data = _triangle()
    bad(scene)
    _reject(_pack(scene, data))


def test_image_contents_must_be_bounded_and_match_their_type():
    scene, data = _triangle()
    data = _image(scene, data)
    _reject(_pack(scene, data[:37] + b"X" + data[38:]))
    scene["images"][0]["mimeType"] = "image/jpeg"
    _reject(_pack(scene, data))
    scene, data = _triangle()
    _reject(_pack(scene, _image(scene, data, size=(4097, 1))))


def test_indices_and_float_storage_checked_in_binary_chunk():
    scene, data = _triangle()
    _reject(_pack(scene, struct.pack("<f", float("nan")) + data[4:]))
    scene["meshes"][0]["primitives"][0]["indices"] = 1
    scene["accessors"].append({"type": "SCALAR", "bufferView": 1, "count": 3, "componentType": 5121})
    scene["bufferViews"].append({"buffer": 0, "byteOffset": len(data), "byteLength": 3})
    scene["buffers"][0]["byteLength"] += 3
    validate_edition_glb(_pack(scene, data + bytes([0, 1, 2])), 1)
    _reject(_pack(scene, data + bytes([0, 1, 3])))


def test_archive_requires_more_than_reusable_static_geometry():
    _reject(_pack(*_triangle()), archive=True)
    for count in (1, 2, 8):
        validate_edition_glb(edition_glb(count), count, archive=True)


def test_archive_preserves_multilayer_and_room_light_settings():
    doc, data = _archive(2)
    level = doc["scenes"][0]["extras"]["dreyfuss"]["levels"][1]
    level["bulbs"] = [{"position": [1, 2, 3], "intensity": 1.1, "color": "#ffdaaa", "distance": 2}]
    level["light"]["light"] = {"key": "#ffb374", "fill": "#a5b9e8", "energy": 0.62}
    doc["nodes"][0]["children"].append(len(doc["nodes"]))
    doc["nodes"].append({"name": "DL_LAYER_0_3", "extras": {"dlLayer": 3}})
    validate_edition_glb(_pack(doc, data), 2, archive=True)


@pytest.mark.parametrize("bad", [
    lambda d, r: r.pop("views"),
    lambda d, r: r.update(views=[0, 0]),
    lambda d, r: r.pop("site"),
    lambda d, r: r["site"].update(walk=[]),
    lambda d, r: r["site"]["walk"][0].update(eye=[1, 2]),
    lambda d, r: r["site"].update(size=[1, 0]),
    lambda d, r: r.update(levels=[r["levels"][0]]),
    lambda d, r: r["levels"][1].update(bulbs={"length": 2**32}),
    lambda d, r: r["levels"][0].pop("light"),
    lambda d, r: r["levels"][1]["light"].update(exposure=[]),
    lambda d, r: r["levels"][0].update(bulbs=[{}]),
    lambda d, r: r["paper"][0].update(vertices={"length": 2**32}),
    lambda d, r: r["paper"][0].update(vertices=[0, 1]),
    lambda d, r: d["nodes"][2].pop("name"),
    lambda d, r: d["nodes"][4].update(name="DL_LAYER_0_0"),
    lambda d, r: d["nodes"][5].update(name="DL_LAYER_1_7"),
    lambda d, r: d["materials"][0]["extras"].pop("dlSurface"),
])
def test_incomplete_archive_cannot_be_issued(bad):
    doc, data = _archive(2)
    bad(doc, doc["scenes"][0]["extras"]["dreyfuss"])
    _reject(_pack(doc, data), 2, archive=True)


def test_archive_requires_cube_panorama_in_three_by_two_grid():
    doc, data = _archive()
    data = _image(doc, data, "JPEG", (16, 16))
    doc["scenes"][0]["extras"]["dreyfuss"]["views"] = [1]
    _reject(_pack(doc, data), archive=True)
