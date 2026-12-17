"""Export a depth-consistent, relative-scale cloud and diagnostic views of a local V1 run."""
import argparse
import json
from pathlib import Path
import subprocess

import cv2
import numpy as np


def unproject(uv, z, k, pose):
    xy = (uv - k[:2, 2]) / k.diagonal()[:2]
    return np.column_stack((xy * z[:, None], z)) @ pose[:, :3].T + pose[:, 3]


def agrees(world, depth, k, pose, tolerance):
    xyz = (world - pose[:, 3]) @ pose[:, :3]
    h, w = depth.shape
    uv = xyz[:, :2] * k.diagonal()[:2] / xyz[:, 2:].clip(1e-6) + k[:2, 2]
    valid = (xyz[:, 2] > 0) & ((uv >= 0) & (uv < [w, h])).all(axis=1)
    x, y = uv[valid].astype(int).T
    ok = valid.copy()
    ok[valid] = np.abs(depth[y, x] / xyz[valid, 2] - 1) <= tolerance
    return ok, valid


def cloud(bgr, depth, confidence, lenses, poses, tolerance):
    h, w = depth.shape[1:]
    y, x = np.mgrid[1:h-1:4, 1:w-1:4].reshape(2, -1)
    uv = np.column_stack((x, y)) + 0.5
    points, colors, support = [], [], []
    # Skip low-confidence pixels and depth discontinuities at thin silhouettes.
    gap = min(3, len(depth) // 2)
    for i, d in enumerate(depth):
        z = d[y, x]
        conf = confidence[i, y, x]
        edge = cv2.dilate(d, None) - cv2.erode(d, None)
        use = (conf >= np.percentile(conf, 30)) & (edge[y, x] < z * 0.08)
        world = unproject(uv[use], z[use], lenses[i], poses[i])
        consistent = np.zeros(len(world), bool)
        visible = np.zeros(len(world), bool)
        for j in (i-gap, i+gap):
            if 0 <= j < len(depth):
                ok, valid = agrees(world, depth[j], lenses[j], poses[j], tolerance)
                consistent |= ok
                visible |= valid
        support.append(float(consistent.sum() / max(1, visible.sum())))
        points.append(world[consistent])
        colors.append(bgr[i, y[use], x[use]][consistent])
    return np.concatenate(points), np.concatenate(colors), np.array(support)


def write_ply(path, points, colors):
    data = np.empty(len(points), dtype=[("pos", "<f4", (3,)), ("rgb", "u1", (3,))])
    data["pos"], data["rgb"] = points, colors[:, ::-1]
    with path.open("wb") as out:
        out.write(("ply\nformat binary_little_endian 1.0\ncomment relative scale, OpenCV camera axes\n"
                   f"element vertex {len(data)}\nproperty float x\nproperty float y\nproperty float z\n"
                   "property uchar red\nproperty uchar green\nproperty uchar blue\nend_header\n").encode("ascii"))
        data.tofile(out)


def save(path, image):
    ok, png = cv2.imencode(".png", image)
    if not ok:
        raise ValueError("Could not encode preview")
    path.write_bytes(png.tobytes())


def depth_sheet(bgr, depth, times):
    low, high = np.percentile(depth[:, ::8, ::8], [2, 98])
    rows = []
    for i in np.linspace(0, len(depth)-1, 6).round().astype(int):
        shade = np.clip((high - depth[i]) / max(high - low, 1e-6), 0, 1)
        heat = cv2.applyColorMap((shade * 255).astype("uint8"), cv2.COLORMAP_INFERNO)
        panel = np.hstack((bgr[i], heat))
        panel = cv2.resize(panel, (360, round(360 * panel.shape[0] / panel.shape[1])))
        panel = cv2.copyMakeBorder(panel, 32, 5, 5, 5, cv2.BORDER_CONSTANT, value=(30, 26, 21))
        cv2.putText(panel, f"{times[i]:05.2f} s    /    RGB + depth", (12, 22),
                    cv2.FONT_HERSHEY_SIMPLEX, .52, (245, 245, 230), 1, cv2.LINE_AA)
        rows.append(panel)
    return np.vstack([np.hstack(rows[:3]), np.hstack(rows[3:])])


def preview_video(root, images, depths, times, support):
    """Play RGB and depth on the same clock with a fixed color scale."""
    h, w = depths.shape[1:]
    fps = 1 / np.median(np.diff(times))
    low, high = np.percentile(depths[:, ::8, ::8], [2, 98])
    with subprocess.Popen([
        "ffmpeg", "-v", "error", "-n", "-f", "rawvideo", "-pix_fmt", "bgr24",
        "-s", f"{w*2}x{h+72}", "-r", str(fps), "-i", "-", "-an", "-c:v", "libx264",
        "-crf", "17", "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(root / "preview.mp4")
    ], stdin=subprocess.PIPE) as encoder:
        for image, depth, t, score in zip(images, depths, times, support, strict=True):
            value = np.clip((high-depth) / max(high-low, 1e-6), 0, 1)
            heat = cv2.applyColorMap((value*255).astype("uint8"), cv2.COLORMAP_INFERNO)
            panel = cv2.copyMakeBorder(np.hstack((image, heat)), 36, 36, 0, 0,
                                       cv2.BORDER_CONSTANT, value=(30, 26, 21))
            for x, y, label in [(10, 24, f"RGB     {t:05.2f}s"), (w+10, 24, "Depth   /   near = bright"),
                                (10, h+60, f"V1     |     relative depth     |     support {score:.0%}")]:
                cv2.putText(panel, label, (x, y), cv2.FONT_HERSHEY_SIMPLEX, .52,
                            (245, 245, 230), 1, cv2.LINE_AA)
            encoder.stdin.write(panel.tobytes())
    if encoder.returncode:
        raise RuntimeError(f"FFmpeg failed ({encoder.returncode})")


def render(points, colors, centers, yaw, tilt, size=900):
    # Orthographic inspection. Down is positive Y in OpenCV camera space.
    a, b = np.radians([yaw, tilt])
    basis = np.array([[np.cos(a), 0, -np.sin(a)], [0, 1, 0], [np.sin(a), 0, np.cos(a)]])
    basis = np.array([[1, 0, 0], [0, np.cos(b), -np.sin(b)], [0, np.sin(b), np.cos(b)]]) @ basis
    q = points @ basis.T
    path = centers @ basis.T
    lo, hi = np.percentile(q[:, :2], [0.5, 99.5], axis=0)
    lo, hi = np.minimum(lo, path[:, :2].min(0)), np.maximum(hi, path[:, :2].max(0))
    scale = (size - 72) / max((hi-lo).max(), 1e-6)

    def screen(coords):
        return np.rint((coords[:, :2] - (lo+hi)/2)*scale + size/2).astype(int)

    xy = screen(q)
    visible = ((xy >= 0) & (xy < size)).all(axis=1)
    x, y = xy[visible].T
    indices = y*size + x
    zbuf = np.full(size*size, np.inf)
    np.minimum.at(zbuf, indices, q[visible, 2])
    front = q[visible, 2] == zbuf[indices]
    canvas = np.full((size*size, 3), [31, 25, 20], np.uint8)
    canvas[indices[front]] = colors[visible][front]
    canvas = canvas.reshape(size, size, 3)
    track = screen(path).astype(np.int32)
    cv2.polylines(canvas, [track], False, (20, 23, 17), 5, cv2.LINE_AA)
    cv2.polylines(canvas, [track], False, (92, 230, 245), 2, cv2.LINE_AA)
    for p, color in [(track[0], (140, 245, 100)), (track[-1], (90, 120, 255))]:
        cv2.circle(canvas, p, 7, color, -1, cv2.LINE_AA)
    return canvas


def review(root, tolerance, video=False):
    if video and (root / "preview.mp4").exists():
        raise FileExistsError("Preview already exists. Omit --video to refresh diagnostics only.")
    report = json.loads((root / "poses.json").read_text(encoding="utf-8"))
    frames = report["frames"]
    times = [f["seconds"] for f in frames]
    poses = np.array([f["c2w"] for f in frames])
    k = np.array([f["K"] for f in frames])
    with np.load(root / "rgbd.npz", allow_pickle=False) as data:
        bgr, depth, conf = data["bgr"], data["depth"], data["confidence"]
    if len(poses) != len(bgr) or len(poses) < 2 or not 0 < tolerance < 1:
        raise ValueError("Invalid frame count or tolerance")
    points, colors, support = cloud(bgr, depth, conf, k, poses, tolerance)
    if not len(points):
        raise ValueError("No consistent points")
    write_ply(root / "cloud.ply", points, colors)
    save(root / "depth.png", depth_sheet(bgr, depth, times))
    centers = poses[:, :, 3]
    save(root / "map.png", render(points, colors, centers, 0, 90))
    save(root / "oblique.png", render(points, colors, centers, -30, 35))
    steps = np.linalg.norm(np.diff(centers, axis=0), axis=1)
    angles = np.degrees(np.arccos(np.clip(((poses[1:,:,:3]*poses[:-1,:,:3]).sum((1,2))-1)/2, -1, 1)))
    summary = dict(frames=len(poses), points=len(points), depth_tolerance=tolerance,
                   support_median=float(np.median(support)), support_p10=float(np.percentile(support, 10)),
                   weakest_seconds=[times[i] for i in np.argsort(support)[:5]],
                   max_rotation_deg=float(angles.max()), max_rotation_at=times[angles.argmax()+1],
                   largest_step_at=times[steps.argmax()+1],
                   largest_step_over_median=float(steps.max()/max(1e-9,np.median(steps))))
    print(json.dumps(summary, indent=2))
    (root / "quality.json").write_text(json.dumps(dict(**summary, support=support.tolist()), indent=2),
                                       encoding="utf-8")
    if video:
        preview_video(root, bgr, depth, times, support)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("run", type=Path)
    cli.add_argument("--tolerance", type=float, default=.05)
    cli.add_argument("--video", action="store_true")
    args = cli.parse_args()
    review(args.run, args.tolerance, args.video)
