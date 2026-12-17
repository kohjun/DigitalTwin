"""Validate and publish an independent pair of studio lightmaps after baking."""
import hashlib
import json
import math
from pathlib import Path
import tempfile

ROOT = Path(__file__).resolve().parents[1]
STAGING = ROOT / "var/joinus-walk"
BUNDLE = ROOT / "apps/web/public/walkthrough/joinus"


def publish():
    report = json.loads((STAGING / "bake_stats.json").read_text(encoding="utf-8"))
    source = json.loads((BUNDLE / "lightmap_manifest.json").read_text(encoding="utf-8"))
    if set(source["lightmaps"]) != set(report["atlases"]) or not report["props_hidden"]:
        raise ValueError("Incompatible lightmap set")
    output = BUNDLE / "walk-lighting"
    output.mkdir(exist_ok=True)
    maps = {}
    with tempfile.TemporaryDirectory(dir=output) as work:
        for key in ("A", "B"):
            spec = source["lightmaps"][key]
            tile = report["atlases"][key]
            intensity = tile["three_lightMapIntensity"]
            size = tile["size_px"]
            if (size != spec["size_px"] * 2 or tile["coverage_px"] <= 0
                    or not math.isclose(intensity * tile["scale"], math.pi, rel_tol=.0002)
                    or not 0 <= tile["clip_ratio_after_scale"] < .005):
                raise ValueError(f"Invalid lightmap statistics: {key}")
            filename = f"lightmap_{key}.webp"
            data = (STAGING / filename).read_bytes()
            if data[8:12] != b"WEBP" or len(data) != tile["webp_bytes"]:
                raise ValueError(f"Incomplete WebP: {key}")
            digest = hashlib.sha256(data).hexdigest()[:12]
            (Path(work) / filename).write_bytes(data)
            maps[key] = {"file": f"walk-lighting/{filename}?v={digest}", "size_px": size,
                         "scale": tile["scale"], "three": {**spec["three"], "lightMapIntensity": intensity}}
        manifest = {"lightmaps": maps}
        probe = STAGING / "reflection.hdr"
        if probe.is_file():
            data = probe.read_bytes()
            if b"FORMAT=32-bit_rle_rgbe" not in data[:512] or b"-Y 512 +X 1024" not in data[:512]:
                raise ValueError("Expected a 1024 x 512 Radiance environment")
            digest = hashlib.sha256(data).hexdigest()[:12]
            (Path(work) / probe.name).write_bytes(data)
            manifest["reflection"] = f"walk-lighting/{probe.name}?v={digest}"
            points = json.loads((ROOT / "apps/web/src/app/cases/joinus/studio/walkProbes.json").read_text(encoding="utf-8"))
            extras = {key: STAGING / f"reflection-{key}.hdr" for key in points if key != "bar"}
            if any(path.exists() for path in extras.values()):
                manifest["zones"] = {}
                for key, path in extras.items():
                    data = path.read_bytes()
                    if b"FORMAT=32-bit_rle_rgbe" not in data[:512] or b"-Y 256 +X 512" not in data[:512] or len(data)<10000:
                        raise ValueError(f"Invalid reflection probe: {key}")
                    (Path(work) / path.name).write_bytes(data)
                    digest = hashlib.sha256(data).hexdigest()[:12]
                    manifest["zones"][key] = f"walk-lighting/{path.name}?v={digest}"
        surfaces = STAGING / "surfaces"
        if (surfaces / "surfaces.json").exists():
            sets = json.loads((surfaces / "surfaces.json").read_text(encoding="utf-8"))
            for key in ("oak", "stone", "wall", "floor"):
                for channel in ("color", "compact", "normal", "rough"):
                    filename = f"{key}-{channel}.webp"
                    data = (surfaces / filename).read_bytes()
                    digest = hashlib.sha256(data).hexdigest()[:12]
                    if data[8:12] != b"WEBP" or digest != sets[key][channel]:
                        raise ValueError(f"Invalid material map: {filename}")
                    (Path(work) / filename).write_bytes(data)
                    sets[key][channel] = f"walk-lighting/{filename}?v={digest}"
            manifest["surfaces"] = sets
        meta = Path(work) / "maps.json"
        meta.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
        for path in Path(work).iterdir():
            if path == meta:
                continue
            path.replace(output / path.name)
        meta.replace(output / meta.name)
    print(json.dumps(manifest))


if __name__ == "__main__":
    publish()
