"""Compare a single-video C2W trajectory with registered COLMAP views.

Usage: python tools/check_capture_poses.py var/gs13/dataset var/lingbot-v1/full/poses.json
Requires NumPy and pycolmap. Differences measure agreement, not metric accuracy.
"""

import argparse
import json
from pathlib import Path

import numpy as np
import pycolmap


def reference_views(dataset, source_fps):
    report = json.loads((dataset / "report.json").read_text(encoding="utf-8"))
    clips = [c for c in report["clips"] if c["connected"]]
    if len({c["file"] for c in clips}) != 1:
        raise ValueError("Comparison requires connected clips from one source video")
    model = pycolmap.Reconstruction(dataset / "sparse" / "0")
    images = {im.name: im for im in model.images.values()}
    views = []
    for clip in clips:
        for name in clip["images"]:
            # multi_capture_sfm preserves FFmpeg's one-based index after deduplication.
            index = int(Path(name).stem.rsplit("_", 1)[1])
            t = clip["start"] + (index - 0.5) / clip["fps"]
            if source_fps is not None:
                # fps (round=near) keeps the last input before the sample midpoint.
                t = (np.ceil(t * source_fps - 1e-8) - 1) / source_fps
            im = images[name]
            c2w = np.column_stack((im.cam_from_world().rotation.matrix().T,
                                   im.projection_center()))
            views.append((t, clip["id"], c2w))
    return sorted(views, key=lambda view: view[0])


def interpolate(frames, times):
    seconds = np.array([f["seconds"] for f in frames], dtype=float)
    poses = np.array([f["c2w"] for f in frames], dtype=float)
    if (len(seconds) < 2 or not np.isfinite(seconds).all() or
            np.any(np.diff(seconds) <= 0) or poses.shape != (len(seconds), 3, 4)
            or not np.isfinite(poses).all()):
        raise ValueError("Expected increasing timestamps and finite 3x4 C2W matrices")
    rotations = poses[:, :, :3]
    if (np.any(np.linalg.det(rotations) <= 0) or
            not np.allclose(rotations.transpose(0, 2, 1) @ rotations, np.eye(3), atol=0.01)):
        raise ValueError("C2W must contain proper rotations")
    if times[0] < seconds[0] - 1e-6 or times[-1] > seconds[-1] + 1e-6:
        raise ValueError("Predictions must cover all connected reference views")
    j = np.searchsorted(seconds, times).clip(1, len(seconds) - 1)
    gaps = seconds[j] - seconds[j-1]
    w = ((times - seconds[j-1]) / gaps).clip(0, 1)
    result = poses[j-1] + w[:, None, None] * (poses[j] - poses[j-1])
    # Project the interpolated basis back onto SO(3) for short frame intervals.
    u, s, vt = np.linalg.svd(result[:, :, :3])
    if np.min(s) < 1e-6:
        raise ValueError("Ambiguous half-turn between consecutive camera poses")
    result[:, :, :3] = u @ vt
    return result, np.minimum(w, 1-w) * gaps


def position_errors(pred, ref):
    """Fit one proper similarity transform to all camera centers, never per clip."""
    x = pred - pred.mean(axis=0)
    y = ref - ref.mean(axis=0)
    extent = np.linalg.norm(y[:, None] - y[None, :], axis=2).max()
    if extent <= 1e-10 or np.sum(x*x) <= 1e-16:
        raise ValueError("Camera motion is too small to estimate a relative scale")
    u, s, vt = np.linalg.svd(x.T @ y)
    sign = np.array([1, 1, np.sign(np.linalg.det(u @ vt))])
    scale = (s @ sign) / np.sum(x*x)
    residual = scale * (x @ (u * sign) @ vt) - y
    return np.linalg.norm(residual, axis=1) / extent


def compare(views, frames):
    times, ids, ref = map(np.asarray, zip(*views))
    pred, offset = interpolate(frames, times)
    errors = position_errors(pred[:, :, 3], ref[:, :, 3])

    def steps(poses):
        r = poses[:, :, :3]
        return r[:-1].transpose(0, 2, 1) @ r[1:]

    cos = (np.sum(steps(pred) * steps(ref), axis=(1, 2)) - 1) / 2
    degrees = np.degrees(np.arccos(cos.clip(-1, 1)))

    def stats(mask):
        pairs = mask[:-1] & mask[1:] & (ids[:-1] == ids[1:])
        if not pairs.any():
            raise ValueError("At least two registered views per clip are required")
        return dict(views=int(mask.sum()), pairs=int(pairs.sum()),
                    rotation_median_deg=float(np.median(degrees[pairs])),
                    rotation_p95_deg=float(np.percentile(degrees[pairs], 95)),
                    position_rmse_pct_extent=float(100 * np.sqrt(np.mean(errors[mask] ** 2))))

    return dict(overall=stats(np.ones(len(ids), dtype=bool)),
                clips={str(i): stats(ids == i) for i in np.unique(ids)},
                max_nearest_sample_ms=float(offset.max() * 1000),
                note="Relative to COLMAP, not ground truth. Interpolated C2W, within-clip rotations, "
                     "one Sim(3) fit normalized by the largest reference camera separation.")


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("dataset", type=Path)
    cli.add_argument("poses", type=Path)
    args = cli.parse_args()
    data = json.loads(args.poses.read_text(encoding="utf-8"))
    fps = data.get("source_fps")
    if fps is not None and (not np.isfinite(fps) or fps <= 0):
        raise ValueError("source_fps must be positive")
    result = compare(reference_views(args.dataset, fps), data["frames"])
    result["timing"] = "constant frame rate" if fps else "estimated sample midpoints"
    print(json.dumps(result, indent=2, allow_nan=False))


if __name__ == "__main__":
    main()
