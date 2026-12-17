"""Joint COLMAP reconstruction from locally selected overlapping views.

Usage: python tools/multi_capture_sfm.py manifest.json media-folder output-folder
Requires FFmpeg, NumPy and pycolmap 4.2.1. Input videos stay on disk.
"""

import argparse
from collections import Counter, defaultdict
from hashlib import sha256
from itertools import combinations
import json
import math
from pathlib import Path
import shutil
import subprocess
import tempfile

import pycolmap as colmap


def read_clips(manifest, folder):
    root = folder.resolve(strict=True)
    plan = json.loads(manifest.read_text(encoding="utf-8-sig"))
    if not isinstance(plan, dict) or plan.get("version") != 1:
        raise ValueError("Expected a version 1 capture manifest")
    raw = plan.get("clips")
    if not isinstance(raw, list) or not 2 <= len(raw) <= 8:
        raise ValueError("Select 2 to 8 clips")
    intervals = defaultdict(list)
    clips = []
    for i, entry in enumerate(raw, 1):
        if not isinstance(entry, dict):
            raise ValueError(f"Invalid clip {i}")
        name, start, end = (entry.get(k) for k in ("file", "start", "end"))
        if not isinstance(name, str) or not name or any(c in name for c in "/\\:\0"):
            raise ValueError(f"Clip {i}: use a file name without directories")
        path = (root / name).resolve(strict=True)
        if path.parent != root or not path.is_file() or path.suffix.lower() not in {
            ".mp4", ".mov", ".m4v", ".webm", ".avi", ".mkv", ".3gp"
        }:
            raise ValueError(f"Clip {i}: invalid source")
        if not all(type(t) in (int, float) and math.isfinite(t) for t in (start, end)):
            raise ValueError(f"Clip {i}: invalid timestamps")
        if start < 0 or not 0.8 - 1e-8 <= end - start <= 30:
            raise ValueError(f"Clip {i}: select 0.8 to 30 seconds")
        if any(start < b and a < end for a, b in intervals[path]):
            raise ValueError(f"Clip {i}: duplicate time range in the same video")
        intervals[path].append((start, end))
        clips.append(dict(id=i, file=name, start=start, end=end))
    return clips


def extract(clips, folder, frames, fps):
    frames.mkdir()
    seen = set()
    for clip in clips:
        duration = clip["end"] - clip["start"]
        rate = min(fps, 16 / duration)
        prefix = f"c{clip['id']:02}_"
        subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-protocol_whitelist", "file",
                        "-ss", str(clip["start"]),
                        "-i", str(folder / clip["file"]), "-t", str(duration),
                        "-vf", f"fps={rate},scale=1024:1024:force_original_aspect_ratio=decrease:force_divisible_by=2",
                        "-q:v", "2", str(frames / (prefix + "%05d.jpg"))], check=True)
        names = []
        for frame in sorted(frames.glob(prefix + "*.jpg")):
            key = sha256(frame.read_bytes()).digest()
            if key in seen:
                frame.unlink()
                continue
            names.append(frame.name)
            seen.add(key)
        clip.update(extracted=len(names), fps=rate)
        print("extracted", prefix, len(names), flush=True)


def reconstruct(work, frames, threads, clips):
    db = work / "features.db"
    models = work / "models"
    models.mkdir()
    extraction = colmap.FeatureExtractionOptions(num_threads=threads)
    extraction.sift.max_num_features = 4096
    # Share optics across frames of the same file, but never assume that separate
    # videos were made with the same device, orientation or focal length.
    groups = defaultdict(list)
    for clip in clips:
        names = sorted(f.name for f in frames.glob(f"c{clip['id']:02}_*.jpg"))
        if names:
            groups[clip["file"]].extend(names)
    for names in groups.values():
        colmap.extract_features(db, frames, image_names=names, camera_mode=colmap.CameraMode.SINGLE,
                                reader_options=colmap.ImageReaderOptions(default_focal_length_factor=0.72),
                                extraction_options=extraction, device=colmap.Device.cpu)
    # Temporal order alone cannot identify links between separately filmed takes.
    colmap.match_exhaustive(db, device=colmap.Device.cpu,
                            matching_options=colmap.FeatureMatchingOptions(num_threads=threads))
    options = colmap.IncrementalPipelineOptions(num_threads=threads, min_model_size=6,
                                                random_seed=11, min_focal_length_ratio=0.4,
                                                max_focal_length_ratio=1.6)
    options.mapper.init_min_tri_angle = 3
    options.mapper.init_min_num_inliers = 50
    options.mapper.init_max_forward_motion = 1.0
    return colmap.incremental_mapping(db, frames, models, options)


def clip_id(name):
    return int(name.split("_")[0][1:])


def links_for(model):
    """Match by triangulated landmark identity; every tie needs support in both shots."""
    image_clip = {i: clip_id(model.images[i].name) for i in model.reg_image_ids()}
    tracks = Counter()
    views = defaultdict(set)
    for point in model.points3D.values():
        if not 0 <= point.error <= 3:
            continue
        support = defaultdict(set)
        for ref in point.track.elements:
            support[image_clip[ref.image_id]].add(ref.image_id)
        for a, b in combinations(sorted(support), 2):
            if len(support[a]) + len(support[b]) < 3:
                continue
            tracks[a, b] += 1
            views[a, b, a].update(support[a])
            views[a, b, b].update(support[b])
    return [dict(a=a, b=b, tracks=n) for (a, b), n in sorted(tracks.items())
            if n >= 24 and min(len(views[a, b, a]), len(views[a, b, b])) >= 3]


def components(counts, links):
    pending = {c for c, n in counts.items() if n >= 4}
    while pending:
        group = {min(pending)}
        pending -= group
        while True:
            neighbors = {c for edge in links if edge["a"] in group or edge["b"] in group
                         for c in (edge["a"], edge["b"])} & pending
            if not neighbors:
                break
            group |= neighbors
            pending -= neighbors
        yield group


def choose(models):
    best = (0, 0, 0)
    selected = None
    for model in models.values():
        counts = Counter(clip_id(model.images[i].name) for i in model.reg_image_ids())
        links = links_for(model)
        for group in components(counts, links):
            score = (len(group), sum(counts[c] for c in group), model.num_points3D())
            if len(group) >= 2 and score > best:
                selected = model, group
                best = score
    return selected


def publish(clips, models, work, output, threads):
    report = dict(version=1, clips=clips, links=[], registered=0, points=0, mean_error_px=None)
    for clip in clips:
        clip.update(registered=0, connected=False, images=[])
    result = work / "dataset"
    result.mkdir()
    choice = choose(models)
    if choice:
        model, group = choice
        for i in model.reg_image_ids():
            if clip_id(model.images[i].name) not in group:
                model.deregister_frame(model.images[i].frame_id)
        clean = work / "selected"
        clean.mkdir()
        model.write(clean)
        dense = work / "undistorted"
        colmap.undistort_images(dense, clean, work / "frames", jpeg_quality=97, num_threads=threads)
        calibrated = colmap.Reconstruction(dense / "sparse")
        calibrated.update_point_3d_errors()
        calibrated.write(dense / "sparse")
        registered = sorted(calibrated.images[i].name for i in calibrated.reg_image_ids())
        links = links_for(calibrated)
        counts = Counter(clip_id(name) for name in registered)
        if group not in list(components(counts, links)):
            raise ValueError("Insufficient shared landmarks after lens correction")
        for clip in clips:
            names = [name for name in registered if clip_id(name) == clip["id"]]
            clip.update(connected=clip["id"] in group, registered=len(names), images=names)
        if {f.name for f in (dense / "images").glob("*.jpg")} != set(registered):
            raise ValueError("Undistorted images do not match the registered cameras")
        report.update(links=links, registered=len(registered), points=calibrated.num_points3D(),
                      mean_error_px=calibrated.compute_mean_reprojection_error())
        (result / "sparse").mkdir()
        shutil.move(dense / "sparse", result / "sparse" / "0")
        shutil.move(dense / "images", result / "images")
    summary = json.dumps(report, ensure_ascii=False, indent=2, allow_nan=False)
    (result / "report.json").write_text(summary, encoding="utf-8")
    print(summary)
    result.rename(output)
    if not choice:
        raise SystemExit("No connected pair. See report.json and retake overlapping views.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("folder", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--fps", type=int, default=10, choices=range(5, 21))
    parser.add_argument("--threads", type=int, default=6)
    args = parser.parse_args()
    if args.output.exists() or args.threads < 1:
        parser.error("Choose a new output directory and a positive thread count")
    clips = read_clips(args.manifest, args.folder)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=args.output.parent, prefix="multi-") as tmp:
        work = Path(tmp)
        frames = work / "frames"
        extract(clips, args.folder, frames, args.fps)
        models = (reconstruct(work, frames, args.threads, clips)
                  if sum(c["extracted"] >= 4 for c in clips) >= 2 else {})
        publish(clips, models, work, args.output, args.threads)


if __name__ == "__main__":
    main()
