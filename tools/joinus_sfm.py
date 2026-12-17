"""Prepare a local COLMAP dataset for Gaussian training from a single continuous shot.

Requires ffmpeg on PATH, pycolmap 4.2.1 and numpy. No source media leaves the machine.
"""

import argparse
import json
import shutil
import subprocess
import tempfile
from pathlib import Path

import numpy as np
import pycolmap as colmap


def register(images, work, threads):
    database = work / "database.db"
    models = work / "models"
    models.mkdir()
    reader = colmap.ImageReaderOptions(default_focal_length_factor=0.72)
    extraction = colmap.FeatureExtractionOptions(num_threads=threads)
    extraction.sift.max_num_features = 4096
    colmap.extract_features(database, images, camera_mode=colmap.CameraMode.SINGLE,
                            reader_options=reader, extraction_options=extraction,
                            device=colmap.Device.cpu)
    colmap.match_sequential(database, device=colmap.Device.cpu,
                            matching_options=colmap.FeatureMatchingOptions(num_threads=threads),
                            pairing_options=colmap.SequentialPairingOptions(overlap=6))
    options = colmap.IncrementalPipelineOptions(num_threads=threads, min_model_size=6,
                                                random_seed=11, min_focal_length_ratio=0.4,
                                                max_focal_length_ratio=1.6)
    options.mapper.init_min_tri_angle = 3
    options.mapper.init_min_num_inliers = 50
    options.mapper.init_max_forward_motion = 1.0
    results = colmap.incremental_mapping(database, images, models, options)
    if not results:
        raise RuntimeError("No registered camera trajectory. Choose a continuous translating shot.")
    key = max(results, key=lambda i: (results[i].num_reg_images(), results[i].num_points3D()))
    return models / str(key)


def assess(model):
    views = sorted(model.images.values(), key=lambda im: im.name)
    centers = np.stack([im.projection_center() for im in views])
    distances = np.linalg.norm(centers[:, None] - centers[None, :], axis=-1)
    points = np.stack([pt.xyz for pt in model.points3D.values()])
    depth = np.median(np.linalg.norm(points - np.median(centers, axis=0), axis=1))
    camera = next(iter(model.cameras.values()))
    if camera.model_name != "PINHOLE":
        raise ValueError(f"Expected undistorted PINHOLE, got {camera.model_name}")
    return dict(registered=len(views), points=len(points), first=views[0].name,
                last=views[-1].name, mean_error_px=model.compute_mean_reprojection_error(),
                mean_track_length=model.compute_mean_track_length(),
                baseline_over_scene_distance=float(distances.max() / depth),
                max_step_over_scene_distance=float(np.linalg.norm(np.diff(centers, axis=0), axis=1).max() / depth),
                width=camera.width, height=camera.height, intrinsics=camera.params.tolist())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("video", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--start", type=float, default=6.6)
    parser.add_argument("--duration", type=float, default=2.8)
    parser.add_argument("--fps", type=int, default=10)
    parser.add_argument("--threads", type=int, default=6)
    args = parser.parse_args()
    if args.output.exists():
        parser.error("Output already exists. Choose a new directory.")
    if not args.video.is_file() or args.start < 0 or min(args.duration, args.fps, args.threads) <= 0:
        parser.error("Expected a video file, nonnegative start, positive duration, fps and threads.")
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=args.output.parent, prefix="sfm-") as tmp:
        work = Path(tmp)
        images = work / "frames"
        images.mkdir()
        subprocess.run(["ffmpeg", "-v", "error", "-ss", str(args.start), "-i", str(args.video),
                        "-t", str(args.duration), "-vf",
                        f"fps={args.fps},scale=1024:1024:force_original_aspect_ratio=decrease:force_divisible_by=2",
                        "-q:v", "2", str(images / "%05d.jpg")], check=True)
        model_dir = register(images, work, args.threads)
        dense = work / "undistorted"
        colmap.undistort_images(dense, model_dir, images, jpeg_quality=97, num_threads=args.threads)
        model = colmap.Reconstruction(dense / "sparse")
        report = dict(start=args.start, duration=args.duration, fps=args.fps,
                      extracted=len(list(images.glob("*.jpg"))), **assess(model))
        result = work / "dataset"
        (result / "sparse").mkdir(parents=True)
        shutil.move(dense / "sparse", result / "sparse" / "0")
        shutil.move(dense / "images", result / "images")
        summary = json.dumps(report, indent=2, allow_nan=False)
        print(summary)
        result.rename(args.output)


if __name__ == "__main__":
    main()
