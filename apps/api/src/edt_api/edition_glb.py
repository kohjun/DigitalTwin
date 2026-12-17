"""Validate the static GLB profile used by archived design editions.

Only the Three exporter subset that the viewer can replay from one byte stream is
accepted. No remote lookups, sidecar files or application code in the archive.
"""

import json
import math
import struct
from io import BytesIO

from fastapi import HTTPException
from PIL import Image

MAX_MODEL_BYTES = 60 * 1024 * 1024
_EXTENSIONS = {
    "KHR_lights_punctual", "KHR_texture_transform", "KHR_mesh_quantization", "EXT_mesh_gpu_instancing",
    "EXT_texture_webp", "EXT_materials_bump",
} | {"KHR_materials_" + name for name in (
    "unlit", "clearcoat", "dispersion", "emissive_strength", "ior", "iridescence", "specular", "sheen",
    "transmission", "volume", "anisotropy",
)}
_FORMATS = {"image/png": "PNG", "image/jpeg": "JPEG", "image/webp": "WEBP"}


def _require(ok: object) -> None:
    if not ok:
        raise ValueError("Invalid archived scene")


def _integer(n: int, minimum: int = 0) -> int:
    _require(type(n) is int and n >= minimum)
    return n


def _items(values: list, limit: int = 32768) -> list:
    _require(isinstance(values, list) and len(values) <= limit)
    return values


def _at(values: list, index: int):
    return values[_integer(index)]


def _vector(values: list, length: int) -> None:
    _require(len(_items(values)) == length and all(type(v) in (int, float) for v in values))


def _object(pairs: list) -> dict:
    data = dict(pairs)
    # Reject duplicate keys: the in-browser reader must see exactly the fields we checked.
    _require(len(data) == len(pairs))
    _require(not {"__proto__", "constructor", "prototype", "uri", "url", "script", "scripts",
                  "vertexShader", "fragmentShader"}.intersection(data))
    if "extensions" in data:
        _require(isinstance(data["extensions"], dict) and data["extensions"].keys() <= _EXTENSIONS)
        _require(all(isinstance(ext, dict) for ext in data["extensions"].values()))
    return data


def _metadata(value, depth: int = 0) -> None:
    _require(depth <= 36)
    if isinstance(value, (list, dict)):
        for child in value if isinstance(value, list) else value.values():
            _metadata(child, depth + 1)
    elif isinstance(value, str):
        _require(not value.strip().lower().startswith(("data:", "blob:", "javascript:", "file:", "//")))
        _require("://" not in value)
    elif type(value) in (int, float):
        _require(math.isfinite(value) and abs(value) < 3.41e38)


def _parse(data: bytes) -> tuple[dict, memoryview]:
    magic, version, total, size, kind = struct.unpack_from("<4sIII4s", data)
    _require((magic, version, total, kind) == (b"glTF", 2, len(data), b"JSON"))
    _require(0 < size <= 8 * 1024 * 1024 and size % 4 == 0)
    length, binary = struct.unpack_from("<I4s", data, 20 + size)
    _require(binary == b"BIN\x00" and length % 4 == 0 and 28 + size + length == total)
    doc = json.loads(data[20:20 + size].decode("utf8"), object_pairs_hook=_object)
    _metadata(doc)
    _require(doc["asset"]["version"] == "2.0")
    used = set(_items(doc.get("extensionsUsed", []), 32))
    _require(set(_items(doc.get("extensionsRequired", []), 32)) <= used <= _EXTENSIONS)
    _require(not doc.get("animations") and not doc.get("skins"))
    buffer, = _items(doc["buffers"], 1)
    count = _integer(buffer["byteLength"], 1)
    _require(0 <= length - count <= 3)
    return doc, memoryview(data)[28 + size:28 + size + count]


def _views(doc: dict, blob: memoryview) -> list[memoryview]:
    views = []
    total = 0
    for view in _items(doc["bufferViews"]):
        _require(_integer(view["buffer"]) == 0)
        start = _integer(view.get("byteOffset", 0))
        length = _integer(view["byteLength"], 1)
        total += length
        # The exporter packs its views sequentially. Limit amplification even if data is aliased.
        _require(start + length <= len(blob) and total <= MAX_MODEL_BYTES)
        if "byteStride" in view:
            stride = _integer(view["byteStride"], 4)
            _require(stride <= 252 and stride % 4 == 0)
        views.append(blob[start:start + length])
    return views


def _texture_refs(obj, textures: list) -> None:
    if isinstance(obj, dict):
        for key, value in obj.items():
            if key.endswith("Texture"):
                _at(textures, value["index"])
            elif key != "extras":
                _texture_refs(value, textures)


def _surfaces(doc: dict, views: list[memoryview], panoramas: set[int]) -> None:
    images = _items(doc.get("images", []), 512)
    total_pixels = total_bytes = 0
    pixels = []
    for index, image in enumerate(images):
        raw = _at(views, image["bufferView"])
        total_bytes += len(raw)
        _require(total_bytes <= MAX_MODEL_BYTES)
        fmt = _FORMATS[image["mimeType"]]
        if fmt == "JPEG":
            _require(raw[-5:].tobytes().rstrip(b"\x00").endswith(b"\xff\xd9"))
        if fmt == "PNG":
            _require(raw[-11:].tobytes().rstrip(b"\x00").endswith(b"IEND\xaeB\x60\x82"))
        with Image.open(BytesIO(raw), formats=(fmt,)) as frame:
            if index in panoramas:
                _require(frame.width * 2 == frame.height * 3)
            pixels.append(frame.width * frame.height)
            total_pixels += pixels[-1]
            _require(max(frame.size) <= 4096 and total_pixels <= 64 * 1024 * 1024)
            _require(not getattr(frame, "is_animated", False))
            frame.load()
    samplers = _items(doc.get("samplers", []))
    textures = _items(doc.get("textures", []), 1024)
    mapped = 0
    for tex in textures:
        if "sampler" in tex:
            _at(samplers, tex["sampler"])
        webp = tex.get("extensions", {}).get("EXT_texture_webp")
        if webp:
            _require(_at(images, webp["source"])["mimeType"] == "image/webp")
        if "source" in tex:
            _at(images, tex["source"])
        mapped += _at(pixels, webp["source"] if webp else tex["source"])
        _require(mapped <= 128 * 1024 * 1024)
    for material in _items(doc.get("materials", [])):
        _require(isinstance(material, dict))
        _texture_refs(material, textures)


def _accessors(doc: dict, views: list[memoryview]) -> list:
    sizes = {5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4}
    lengths = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}
    accessors = _items(doc["accessors"])
    total = 0
    for entry in accessors:
        _require("sparse" not in entry)
        data = _at(views, entry["bufferView"])
        view = doc["bufferViews"][entry["bufferView"]]
        start = _integer(entry.get("byteOffset", 0))
        n = _integer(entry["count"], 1)
        component = sizes[_integer(entry["componentType"])]
        width = lengths[entry["type"]]
        step = view.get("byteStride", component * width)
        _require((start + view.get("byteOffset", 0)) % component == 0 and step >= component * width)
        end = start + (n - 1) * step + component * width
        total += end - start
        _require(end <= len(data) and total <= MAX_MODEL_BYTES)
        if entry["componentType"] == 5126:
            floats = struct.iter_unpack("<f", data[start:end])
            _require(all(math.isfinite(x) for x, in floats))
        for bound in ("min", "max"):
            if bound in entry:
                _vector(entry[bound], width)
    return accessors


def _meshes(doc: dict, views: list[memoryview], accessors: list) -> list[int]:
    sizes = []
    maxima = {}
    materials = doc.get("materials", [])
    for mesh in _items(doc["meshes"]):
        size = 0
        for primitive in _items(mesh["primitives"], 4096):
            mode = _integer(primitive.get("mode", 4))
            _require("targets" not in primitive and mode <= 6)
            if "material" in primitive:
                _at(materials, primitive["material"])
            attrs = primitive["attributes"]
            pos = _at(accessors, attrs["POSITION"])
            _require(pos["type"] == "VEC3" and len(attrs) <= 32)
            count = pos["count"]
            for ref in attrs.values():
                _require(_at(accessors, ref)["count"] == count)
            if "indices" in primitive:
                index = primitive["indices"]
                acc = _at(accessors, index)
                if index not in maxima:
                    _require(acc["type"] == "SCALAR")
                    _require("byteStride" not in doc["bufferViews"][acc["bufferView"]])
                    fmt = {5121: "B", 5123: "H", 5125: "I"}[acc["componentType"]]
                    raw = views[acc["bufferView"]]
                    offset = acc.get("byteOffset", 0)
                    data = raw[offset:offset + acc["count"] * struct.calcsize("<" + fmt)]
                    maxima[index] = max(struct.iter_unpack("<" + fmt, data))[0]
                _require(maxima[index] < count)
                count = acc["count"]
            if mode == 1:
                _require(count % 2 == 0)
            if mode == 4:
                _require(count % 3 == 0)
            size += count
        _require(size)
        sizes.append(size)
    return sizes


def _instances(node: dict, accessors: list) -> int:
    extension = node.get("extensions", {}).get("EXT_mesh_gpu_instancing")
    if extension is None:
        return 1
    kinds = {"TRANSLATION": "VEC3", "ROTATION": "VEC4", "SCALE": "VEC3", "_COLOR_0": "VEC3"}
    counts = set()
    for name, index in extension["attributes"].items():
        entry = _at(accessors, index)
        _require(entry["type"] == kinds[name])
        counts.add(entry["count"])
    _require(len(counts) == 1 and "mesh" in node)
    return _integer(counts.pop(), 1)


def _scene(doc: dict, floors: int, sizes: list[int], accessors: list) -> None:
    scene, = _items(doc["scenes"], 1)
    _require(_integer(doc.get("scene", 0)) == 0 and 1 <= floors <= 8)
    marker = scene["extras"]["dreyfuss"]
    _require(_integer(marker["version"]) == 1 and _integer(marker["floors"]) == floors)
    _require(marker["engine"] == "three-187")
    if "views" in marker:
        _require(len(_items(marker["views"])) == floors)
        for image in marker["views"]:
            _require(_at(doc["images"], image)["mimeType"] == "image/jpeg")
    nodes = _items(doc["nodes"])
    lights = _items(doc.get("extensions", {}).get("KHR_lights_punctual", {}).get("lights", []), 256)
    for light in lights:
        _require(light["type"] in ("directional", "point", "spot"))
        if "color" in light:
            _vector(light["color"], 3)
    cameras = _items(doc.get("cameras", []), 64)
    visited = set()
    marked = set()
    populated = set()
    draws = 0
    stack = [(index, 0, None) for index in _items(scene["nodes"])]
    while stack:
        index, depth, story = stack.pop()
        node = _at(nodes, index)
        _require(index not in visited and depth <= 64 and "skin" not in node)
        visited.add(index)
        for key, length in (("matrix", 16), ("translation", 3), ("rotation", 4), ("scale", 3)):
            if key in node:
                _vector(node[key], length)
        if "dlFloor" in node.get("extras", {}):
            _require(story is None)
            story = _integer(node["extras"]["dlFloor"])
            _require(story < floors and story not in marked)
            marked.add(story)
        if "KHR_lights_punctual" in node.get("extensions", {}):
            _at(lights, node["extensions"]["KHR_lights_punctual"]["light"])
        if "camera" in node:
            _at(cameras, node["camera"])
        instances = _instances(node, accessors)
        if "mesh" in node:
            draws += _at(sizes, node["mesh"]) * instances
            _require(instances <= 100_000 and draws <= 60_000_000)
            if story is not None:
                populated.add(story)
        for child in _items(node.get("children", [])):
            stack.append((child, depth + 1, story))
        _require(len(visited) + len(stack) <= len(nodes))
    _require(len(visited) == len(nodes) and len(populated) == floors)


def _color(value: str) -> None:
    _require(isinstance(value, str) and len(value) == 7 and value[0] == "#")
    _require(all(c in "0123456789abcdefABCDEF" for c in value[1:]))


def _numbers(record: dict, keys: str) -> None:
    # _metadata already rejected non-finite numbers anywhere in the document.
    _require(all(type(record[key]) in (float, int) for key in keys.split()))


def _lighting(level: dict) -> None:
    _vector(level["offset"], 2)
    _numbers(level, "elevation")
    rig = level["light"]
    _numbers(rig, "x z h dx dz elevation span fillGain exposure")
    _require(rig["span"] > 0 and rig["h"] > 0 and rig["elevation"] == level["elevation"])
    _require(type(rig["evening"]) is bool and type(rig["inside"]) is bool)
    if "light" in rig:
        _numbers(rig["light"], "energy")
        for key in ("key", "fill"):
            _color(rig["light"][key])
    if "fillColor" in rig:
        _color(rig["fillColor"])
    # fixtureLights uses a shared four-light pool. Never allow array-like
    # objects with a forged length to size the in-browser pool.
    for bulb in _items(level["bulbs"], 4):
        _vector(bulb["position"], 3)
        _numbers(bulb, "distance intensity")
        _color(bulb["color"])


def _recipe(doc: dict, floors: int) -> None:
    """Check the extra data consumed directly by restoreEditionV1 and the film."""
    marker = doc["scenes"][0]["extras"]["dreyfuss"]
    _require(len(set(marker["views"])) == floors)
    for level in _items(marker["levels"], floors):
        _lighting(level)
    _require(len(marker["levels"]) == floors)
    site = marker["site"]
    _vector(site["center"], 2)
    _vector(site["size"], 2)
    _numbers(site, "height")
    _require(min(site["size"]) > 0 and site["height"] > 0 and type(site["walkable"]) is bool)
    _require(len(_items(site["walk"], 1024)) >= 2)
    for pose in site["walk"]:
        _vector(pose["eye"], 3)
        _vector(pose["target"], 3)
    # Paper is drawn from raw numeric coordinates, not a glTF accessor.
    _require(_items(marker["paper"], 256))
    components = 0
    for item in marker["paper"]:
        _color(item["color"])
        _require(type(item["lines"]) is bool)
        vertices = _items(item["vertices"], 1_000_000)
        components += len(vertices)
        _require(components <= 1_000_000 and len(vertices) % (6 if item["lines"] else 9) == 0)
        _require(all(type(n) in (float, int) for n in vertices))
    _require(components)
    for material in doc.get("materials", []):
        surface = material["extras"]["dlSurface"]
        _require(_integer(surface["side"]) <= 2)
        _numbers(surface, "factor units")
        for field in ("depthWrite", "depthTest", "toneMapped", "polygonOffset"):
            _require(type(surface[field]) is bool)
        if "normal" in surface:
            _vector(surface["normal"], 2)
        if "paint" in surface:
            paint = surface["paint"]
            _numbers(paint, "poolStrength inkRim washNoise shadowTintMix")
            for field in ("walk", "preserveEmissive", "architectural"):
                _require(type(paint[field]) is bool)


def _story_layers(doc: dict, floors: int) -> None:
    # _scene already established an acyclic, single-parent graph. The viewer
    # finds stories directly below the scene and clones named layer groups.
    roots, nodes = doc["scenes"][0]["nodes"], doc["nodes"]
    _require(len(roots) == floors)
    for index in roots:
        root = nodes[index]
        floor = root["extras"]["dlFloor"]
        layers = set()
        populated = False
        stack = [(index, False)]
        while stack:
            node_index, in_layer = stack.pop()
            node = nodes[node_index]
            extras = node.get("extras", {})
            name = node.get("name", "")
            _require(isinstance(name, str))
            if "dlLayer" in extras or name.startswith("DL_LAYER_"):
                layer = _integer(extras["dlLayer"])
                _require(not in_layer and node_index != index and layer not in layers)
                _require(name == f"DL_LAYER_{floor}_{layer}")
                layers.add(layer)
                in_layer = True
            if "dlLift" in extras:
                _vector(extras["dlLift"], 2)
            if "dlOrder" in extras:
                _numbers(extras, "dlOrder")
            if in_layer and "mesh" in node:
                populated = True
            stack.extend((child, in_layer) for child in node.get("children", []))
        _require(layers.issuperset((0, 1, 2)) and populated)


def validate_edition_glb(data: bytes, floor_count: int, *, archive: bool = False) -> None:
    """Reject malformed or incomplete GLBs before creating an immutable edition."""
    if len(data) > MAX_MODEL_BYTES:
        raise HTTPException(413, "발행할 3D 모델이 60 MiB를 초과했어요.")
    try:
        doc, binary = _parse(data)
        views = _views(doc, binary)
        accessors = _accessors(doc, views)
        _scene(doc, floor_count, _meshes(doc, views, accessors), accessors)
        panoramas: set[int] = set()
        if archive:
            _recipe(doc, floor_count)
            _story_layers(doc, floor_count)
            panoramas = set(doc["scenes"][0]["extras"]["dreyfuss"]["views"])
        _surfaces(doc, views, panoramas)
    except (ValueError, TypeError, LookupError, AttributeError, struct.error, RecursionError,
            OverflowError, OSError, EOFError, SyntaxError, Image.DecompressionBombError) as exc:
        raise HTTPException(422, "발행용 3D 파일의 층, 모델과 내장 텍스처를 확인하세요.") from exc
