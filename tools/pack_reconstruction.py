"""Publish one joint COLMAP model, camera path and optional SH0 Brush splats as a local .gmap."""
import argparse
import json
import struct
from pathlib import Path

import numpy as np
import pycolmap

from pack_gaussian_scene import pack, vertices


def read_photo(dataset, name):
    if Path(name).name != name:
        raise ValueError("Expected a local frame name")
    photo = (dataset / "images" / name).read_bytes()
    if not (4 <= len(photo) <= 8_000_000 and photo.startswith(b"\xff\xd8") and photo.endswith(b"\xff\xd9")):
        raise ValueError(f"Expected a complete JPEG up to 8 MB: {name}")
    return photo


def make_bundle(dataset, ply=None, preview=None, *, reference_only=False):
    report = json.loads((dataset / "report.json").read_text(encoding="utf-8"))
    model = pycolmap.Reconstruction(dataset / "sparse" / "0")
    images = {im.name: im for im in model.images.values()}
    points = sorted(model.points3D.values(), key=lambda p: p.track.length(), reverse=True)
    xyz = np.array([p.xyz for p in points])
    stations, photos, sequence, missing = [], [], [], []
    for clip in report["clips"]:
        names = sorted(n for n in clip["images"] if n in images)
        if not clip["connected"] or len(names) < 3:
            missing.append(clip["id"])
            continue
        views = [images[n] for n in names]
        mid = len(views) // 2
        view = views[mid]
        camera = model.cameras[view.camera_id]
        if camera.model_name != "PINHOLE" or any(im.camera_id != view.camera_id for im in views):
            raise ValueError("Expected one undistorted camera per clip")
        fx, fy, cx, cy = camera.params
        center = view.projection_center()
        rotation = view.cam_from_world().rotation.matrix()
        depths = (xyz - center) @ rotation[2]
        focus = float(np.median(depths[depths > 0]))
        # Stay close to the observed poses to limit disocclusion at thin edges.
        offsets = []
        for i in (max(mid-2, 0), min(mid+2, len(views)-1)):
            delta = rotation @ (views[i].projection_center() - center)
            offsets.append((delta * min(0.6, 0.055 * focus / max(1e-8, np.linalg.norm(delta)))).tolist())
        photo = read_photo(dataset, view.name)
        photos.append(photo)
        stations.append(dict(id=clip["id"], start=clip["start"], end=clip["end"],
                             extracted=clip["extracted"], width=camera.width, height=camera.height,
                             fx=fx, fy=fy, cx=cx, cy=cy, focus=focus, offsets=offsets,
                             rotation=rotation.ravel().tolist(), center=center.tolist(),
                             path=[im.projection_center().tolist() for im in views],
                             photoBytes=len(photo)))
        if not reference_only:
            frames = []
            for i, im in enumerate(views):
                jpeg = photo if i == mid else read_photo(dataset, im.name)
                frames.append(dict(rotation=im.cam_from_world().rotation.matrix().ravel().tolist(),
                                   photoBytes=len(jpeg)))
                sequence.append(jpeg)
            stations[-1]["frames"] = frames
    if len(stations) < 2:
        raise ValueError("At least two linked clips with three registered views each are required")
    ids = {s["id"] for s in stations}
    links = [dict(a=l["a"], b=l["b"], tracks=l["tracks"]) for l in report["links"]
             if l["a"] in ids and l["b"] in ids and l["tracks"] > 0]
    seen = {stations[0]["id"]}
    for _ in stations:
        for link in links:
            if link["a"] in seen or link["b"] in seen:
                seen.update((link["a"], link["b"]))
    if seen != ids:
        raise ValueError("The registered clips do not form a connected graph")
    # Retain the most reliable landmarks for the interactive, unscaled survey view.
    cloud = [[*np.round(p.xyz, 5).tolist(), *p.color.tolist()] for p in points[:8000]]
    buffers = [pack(vertices(path), np.eye(3), np.zeros(3), -np.inf) for path in (ply, preview) if path]
    header = dict(version=1, stations=stations, links=links, missing=missing, points=len(points),
                  error=report["mean_error_px"], cloud=cloud,
                  count=len(buffers[0]) if buffers else 0,
                  previewCount=len(buffers[1]) if len(buffers) == 2 else 0)
    meta = json.dumps(header, separators=(",", ":"), allow_nan=False).encode()
    meta += b" " * (-len(meta) % 4)
    if len(meta) > 2**20:
        raise ValueError("Camera metadata too large. Reduce the number of frames.")
    data = b"".join([struct.pack("<4sI", b"GMR1", len(meta)), meta,
                     *(buf.tobytes() for buf in buffers), *photos, *sequence])
    if len(data) > 96 * 1024 ** 2:
        raise ValueError("Model exceeds 96 MiB. Reduce the number of splats or views.")
    return data


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("dataset", type=Path)
    cli.add_argument("output", type=Path)
    cli.add_argument("--ply", type=Path)
    cli.add_argument("--preview", type=Path)
    cli.add_argument("--reference-only", action="store_true",
                     help="Omit frame sequences for older viewers or smaller survey files.")
    args = cli.parse_args()
    if args.preview and not args.ply:
        cli.error("--preview requires --ply")
    data = make_bundle(args.dataset, args.ply, args.preview, reference_only=args.reference_only)
    with args.output.open("xb") as out:
        out.write(data)
    print(args.output, len(data), "bytes")


if __name__ == "__main__":
    main()
