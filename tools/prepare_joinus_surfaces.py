"""Prepare CC0 Poly Haven materials for the Joinus walk bundle (Pillow)."""
import hashlib
import json
import urllib.request
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[1] / "var/joinus-walk"
# Asset id, photographed width in metres, and Poly Haven source checksums.
SOURCES = {
    "oak": ("oak_veneer_01", 1.83, "0ad13b8daf8dc00318a437f56e54c484", "d05406f5fdaf51f0d7b115b35d9af1b7", "a19b44176a078b9ae93314133848c9aa"),
    "stone": ("marble_01", 1.5, "f908003ccca4c746aa3e5564c6940a35", "f25efb0b61ec7ac183b3b0f4d032ed17", "c4cf0375d84277c6020bf230823efdcc"),
    "floor": ("smooth_concrete_floor", 2, "3b9f88588c6fec0110f7e112163a8986", "92b8f007ff471cecb2ef581615989a9d", "d69e03eafb7442684db178e26896a1ee"),
    "wall": ("plaster_grey_04", 1.5, "0cd020dc1e3bb4511d76176a7e2487ec", "d1ada132c3eea7bee3abe7624c592391", "ef0f4120c0b1085db4f6a08f7a0b197d"),
}


def source(asset, suffix, checksum):
    filename = f"{asset}_{suffix}.jpg"
    path = ROOT / "materials" / filename
    if not path.exists():
        url = f"https://dl.polyhaven.org/file/ph-assets/Textures/jpg/{suffix[-2:]}/{asset}/{filename}"
        with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "DreyfussLab-Joinus/1.0"}), timeout=90) as response:
            data = response.read()
    else:
        data = path.read_bytes()
    if hashlib.md5(data, usedforsecurity=False).hexdigest() != checksum:
        raise ValueError(f"Checksum mismatch for {filename}")
    if not path.exists():
        path.write_bytes(data)
    with Image.open(path) as img:
        size = int(suffix[-2]) * 1024
        if img.size != (size, size):
            raise ValueError(f"Unexpected size for {filename}: {img.size}")
        # Sample one slab between grout lines, mirror it on the counter.
        if asset == "marble_01":
            img = img.crop(tuple(round(v * size) for v in (.075, .225, .45, .43)))
        return img.convert("RGB")


def prepare():
    (ROOT / "materials").mkdir(exist_ok=True, parents=True)
    out = ROOT / "surfaces"
    out.mkdir(exist_ok=True)
    result = {}
    for key, (asset, metres, *hashes) in SOURCES.items():
        item = result[key] = {"metres": [metres, metres]}
        files = ("diff_4k", "nor_gl_2k", "rough_2k") if key == "stone" else ("diff_2k", "nor_gl_1k", "rough_1k")
        for suffix, md5, channel in zip(files, hashes, ("color", "normal", "rough")):
            img = source(asset, suffix, md5)
            if channel == "color":
                item["metres"] = [round(n * metres / (4096 if key == "stone" else 2048), 6) for n in img.size]
                if key == "oak":
                    # A clear satin finish softens the contrast of raw veneer.
                    img = img.point([round(.67 * i + .33 * mid) for mid in (162, 125, 87) for i in range(256)])
                # Mean in linear light keeps editor paint independent of scan tint.
                item["gain"] = [round(img.width * img.height / sum(count * ((i / 255 + .055) / 1.055) ** 2.4
                                for i, count in enumerate(band.histogram())), 5) for band in img.split()]
            if channel == "rough":
                img = img.convert("L")
                item["roughMean"] = round(sum(i * n for i, n in enumerate(img.histogram())) / (255 * img.width * img.height), 5)
            for variant in (["color", "compact"] if channel == "color" else [channel]):
                path = out / f"{key}-{variant}.webp"
                if variant == "compact":
                    img.thumbnail((1024, 1024), Image.Resampling.LANCZOS)
                img.save(path, quality=88 if channel == "normal" else 83, method=5)
                item[variant] = hashlib.sha256(path.read_bytes()).hexdigest()[:12]
        print(key, item)
    (out / "surfaces.json").write_text(json.dumps(result, indent=2), encoding="utf-8")


if __name__ == "__main__":
    prepare()
