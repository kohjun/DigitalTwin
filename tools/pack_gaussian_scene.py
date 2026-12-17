"""Pack a degree-zero Brush export and its registered COLMAP view for the browser."""
import argparse
import json
import struct
from pathlib import Path

import numpy as np
import pycolmap


def vertices(path):
    with path.open("rb") as f:
        if f.readline().strip() != b"ply" or f.readline().strip() != b"format binary_little_endian 1.0":
            raise ValueError("Expected a binary little-endian PLY")
        fields = []
        count = None
        for line in f:
            parts = line.decode("ascii").split()
            if parts[:1] == ["element"]:
                if parts[1] != "vertex" or count is not None:
                    raise ValueError("Expected only Gaussian vertices")
                count = int(parts[2])
            if parts[:1] == ["property"]:
                if parts[1] not in ("float", "float32"):
                    raise ValueError("Expected float properties")
                fields.append((parts[2], "<f4"))
            if parts == ["end_header"]:
                break
        if not count or count > 2_000_000 or any(k.startswith("f_rest_") for k, _ in fields):
            raise ValueError("Export 1–2,000,000 splats with --sh-degree 0")
        rows = np.fromfile(f, dtype=fields, count=count)
        if len(rows) != count:
            raise ValueError("Truncated Gaussian data")
        return rows


def pack(rows, rotation, center, near):
    def columns(*names):
        return np.column_stack([rows[k] for k in names])

    xyz = (columns("x", "y", "z") - center) @ rotation.T
    opacity = 1 / (1 + np.exp(-np.clip(rows["opacity"], -50, 50)))
    keep = (xyz[:, 2] > near) & (opacity >= 1 / 255)
    order = np.argsort(-xyz[keep, 2])
    xyz, opacity, rows = xyz[keep][order], opacity[keep][order], rows[keep][order]
    q = columns(*[f"rot_{i}" for i in range(4)])
    w, x, y, z = (q / np.linalg.norm(q, axis=1, keepdims=True)).T
    axes = np.stack([
        1-2*(y*y+z*z), 2*(x*y-w*z), 2*(x*z+w*y),
        2*(x*y+w*z), 1-2*(x*x+z*z), 2*(y*z-w*x),
        2*(x*z-w*y), 2*(y*z+w*x), 1-2*(x*x+y*y)
    ], axis=1).reshape(-1, 3, 3)
    scale = np.exp(columns("scale_0", "scale_1", "scale_2"))
    basis = rotation @ (axes * scale[:, None, :])
    cov = basis @ basis.transpose(0, 2, 1)
    rgb = 0.5 + 0.28209479177387814 * columns("f_dc_0", "f_dc_1", "f_dc_2")
    data = np.empty(len(rows), dtype=[("position", "<f4", 3), ("cov", "<f4", 6), ("rgba", "u1", 4)])
    data["position"] = xyz
    data["cov"] = cov[:, *np.triu_indices(3)]
    if not len(data) or not all(np.isfinite(a).all() for a in (data["position"], data["cov"], rgb)):
        raise ValueError("Empty or non-finite Gaussian geometry")
    data["rgba"] = np.rint(np.clip(np.column_stack([rgb, opacity]), 0, 1) * 255)
    return data


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("dataset", type=Path)
    cli.add_argument("ply", type=Path)
    cli.add_argument("output", type=Path)
    cli.add_argument("--frame", help="Registered image filename")
    cli.add_argument("--preview", type=Path, help="Lighter SH0 checkpoint from the same training run")
    cli.add_argument("--span", type=int, default=3, help="Registered frames on each side")
    cli.add_argument("--travel", type=float, default=0.75, help="Fraction of local baseline")
    args = cli.parse_args()
    model = pycolmap.Reconstruction(args.dataset / "sparse" / "0")
    views = sorted(model.images.values(), key=lambda im: im.name)
    idx = [v.name for v in views].index(args.frame) if args.frame else len(views) // 2
    if not 1 <= args.span <= min(idx, len(views)-1-idx) or not 0 < args.travel <= 1:
        cli.error("Choose a reference with enough registered views on both sides and travel in (0,1]")
    view = views[idx]
    cam = model.cameras[view.camera_id]
    if cam.model_name != "PINHOLE":
        cli.error("Undistort images before training")
    rotation = view.cam_from_world().rotation.matrix()
    center = view.projection_center()
    offsets = [rotation @ (views[i].projection_center() - center) * args.travel
               for i in (idx-args.span, idx+args.span)]
    # Translation preserves depth ordering. Fix orientation to remove handheld roll and pitch changes.
    data = pack(vertices(args.ply), rotation, center, 0.00001)
    preview = pack(vertices(args.preview), rotation, center, 0.00001) if args.preview else None
    photo = (args.dataset / "images" / view.name).read_bytes()
    fx, fy, cx, cy = cam.params
    depth = np.array([rotation[2] @ (p.xyz - center) for p in model.points3D.values()])
    focus = float(np.median(depth[depth > 0]))
    header = dict(version=1, count=len(data), width=cam.width, height=cam.height,
                  focus=focus, previewCount=len(preview) if preview is not None else 0,
                  fx=fx, fy=fy, cx=cx, cy=cy, offsets=[x.tolist() for x in offsets],
                  frame=view.name, photoBytes=len(photo))
    print(json.dumps(header, allow_nan=False))
    meta = json.dumps(header, allow_nan=False).encode()
    with args.output.open("xb") as out:
        out.write(struct.pack("<4sI", b"GSC1", len(meta)))
        out.write(meta)
        data.tofile(out)
        if preview is not None:
            preview.tofile(out)
        out.write(photo)


if __name__ == "__main__":
    main()
