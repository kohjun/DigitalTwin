"""Offline LingBot-Map V1 extraction. No video or outputs are sent to a service."""
import argparse
import hashlib
import json
from pathlib import Path
import sys
import time

import cv2
import numpy as np
import torch

CHECKSUM = "ee665103348e07e6b826d529b8e61de8f413d5432a4f2e84970d6c8fd2e1cd72"


def sample(path, stride, limit, side):
    video = cv2.VideoCapture(str(path))
    fps = video.get(cv2.CAP_PROP_FPS)
    if not video.isOpened() or not fps > 0:
        raise ValueError(f"Could not decode {path}")
    frames, seconds = [], []
    expected = int(video.get(cv2.CAP_PROP_FRAME_COUNT))
    i = 0
    try:
        while video.grab():
            if i % stride == 0:
                ok, image = video.retrieve()
                if not ok:
                    raise ValueError(f"Frame {i} is unreadable")
                h, w = image.shape[:2]
                # Preserve the full portrait field of view, snapping to 14px tokens.
                size = tuple(max(14, round(d * side / max(h, w) / 14) * 14) for d in (w, h))
                frames.append(cv2.resize(image, size, interpolation=cv2.INTER_AREA))
                seconds.append(video.get(cv2.CAP_PROP_POS_MSEC) / 1000)
                if len(frames) == limit:
                    break
            i += 1
    finally:
        video.release()
    if len(frames) < limit and expected > 0 and i < expected:
        raise ValueError(f"Stream ended early at {i}/{expected}")
    if len(frames) < 2 or not np.all(np.diff(seconds) > 0):
        raise ValueError("Need at least two frames with increasing timestamps")
    return np.stack(frames), seconds, fps


def load_network(root, scale, window):
    from lingbot_map.models.gct_stream import GCTStream

    weights = root / "lingbot-map.pt"
    with weights.open("rb") as file:
        if hashlib.file_digest(file, "sha256").hexdigest() != CHECKSUM:
            raise ValueError("Unexpected LingBot-Map V1 checkpoint")
    checkpoint = torch.load(weights, map_location="cpu", weights_only=True, mmap=True)
    model = GCTStream(img_size=518, patch_size=14, enable_3d_rope=True,
                      max_frame_num=1024, kv_cache_sliding_window=window,
                      kv_cache_scale_frames=scale, use_sdpa=True, camera_num_iterations=4)
    model.load_state_dict(checkpoint.get("model", checkpoint), strict=True)
    model.aggregator.to(dtype=torch.bfloat16)
    return model.eval().to("cuda")


def restore_portrait(poses, lenses, depth, confidence):
    # A clockwise image rotation maps camera (x,y,z) to (-y,x,z).
    # Undo it in world space as well, keeping the first camera upright.
    q = np.array([[0., -1., 0.], [1., 0., 0.], [0., 0., 1.]], dtype=poses.dtype)
    restored = q.T @ poses
    restored[:, :, :3] = restored[:, :, :3] @ q
    k = lenses.copy()
    k[:, 0, 0], k[:, 1, 1] = lenses[:, 1, 1], lenses[:, 0, 0]
    k[:, 0, 2], k[:, 1, 2] = lenses[:, 1, 2], depth.shape[2] - lenses[:, 0, 2]
    return restored, k, np.rot90(depth, axes=(1, 2)), np.rot90(confidence, axes=(1, 2))


def crop_predictions(pred, top, left, h, w):
    # V1 depth is [batch, time, row, column, 1]. Confidence has no channel.
    z = pred["depth"][0, :, top:top+h, left:left+w, 0].float().numpy()
    conf = pred["depth_conf"][0, :, top:top+h, left:left+w].float().numpy()
    return z, conf


@torch.no_grad()
def run(args):
    if not torch.cuda.is_available() or not torch.cuda.is_bf16_supported():
        raise RuntimeError("CUDA with BF16 support required")
    if args.output.exists():
        raise FileExistsError(f"Choose a new output directory: {args.output}")
    sys.path.insert(0, str((args.root / "source").resolve()))
    from lingbot_map.utils.pose_enc import pose_encoding_to_extri_intri

    bgr, seconds, fps = sample(args.video, args.stride, args.limit, args.side)
    if len(seconds) < args.scale:
        raise ValueError("Too few frames for initial scale estimation")
    images = torch.from_numpy(bgr[..., ::-1].copy()).permute(0, 3, 1, 2).float().div_(255)
    h, w = bgr.shape[1:3]
    left = top = 0
    if args.square:
        left, top = (args.side-w)//2, (args.side-h)//2
        images = torch.nn.functional.pad(images, (left, left, top, top), value=1.)
    if args.rotate:
        images = images.rot90(-1, (2, 3)).contiguous()
        h, w = w, h
    print(f"Input {images.shape}, {seconds[0]:.3f} to {seconds[-1]:.3f}s", flush=True)
    model = load_network(args.root, args.scale, args.window)
    torch.cuda.synchronize()
    start = time.perf_counter()
    with torch.amp.autocast("cuda", dtype=torch.bfloat16):
        pred = model.inference_streaming(images, num_scale_frames=args.scale,
                                         keyframe_interval=args.keyframe,
                                         output_device=torch.device("cpu"))
    torch.cuda.synchronize()
    elapsed = time.perf_counter() - start
    c2w, intr = pose_encoding_to_extri_intri(pred["pose_enc"].float(), images.shape[-2:])
    poses, k = c2w[0].numpy(), intr[0].numpy()
    # Restore image-space calibration after removing the padded margin.
    k[:, 0, 2] -= left
    k[:, 1, 2] -= top
    z, conf = crop_predictions(pred, top, left, h, w)
    if args.rotate:
        poses, k, z, conf = restore_portrait(poses, k, z, conf)
    if z.shape != bgr.shape[:3] or conf.shape != z.shape:
        raise ValueError(f"Inconsistent dimensions {bgr.shape}, {z.shape}, {conf.shape}")
    for name, values in (("poses", poses), ("intrinsics", k), ("depth", z), ("confidence", conf)):
        bad = np.flatnonzero(~np.isfinite(values).reshape(len(seconds), -1).all(1))
        if len(bad):
            raise ValueError(f"Nonfinite {name} at {seconds[bad[0]]:.3f}s, {len(bad)} affected frames")
    for name, values in (("focal", k[:, (0, 1), (0, 1)]), ("depth", z)):
        bad = np.flatnonzero(values.reshape(len(seconds), -1).min(1) <= 0)
        if len(bad):
            raise ValueError(f"Nonpositive {name} at {seconds[bad[0]]:.3f}s, min {values.min()}, {len(bad)} affected frames")
    if not np.allclose(np.linalg.det(poses[:, :, :3]), 1, atol=0.002):
        raise ValueError("Non-rotational camera basis")
    frames = [dict(seconds=t, c2w=pose.tolist(), K=lens.tolist())
              for t, pose, lens in zip(seconds, poses, k, strict=True)]
    info = dict(source_fps=fps, stride=args.stride, scale_frames=args.scale, square=args.square, rotate=args.rotate,
                keyframe_interval=args.keyframe, window=args.window, width=z.shape[2],
                height=z.shape[1], coordinates="OpenCV camera-to-world, relative scale",
                checkpoint_sha256=CHECKSUM, gpu=torch.cuda.get_device_name(),
                inference_seconds=round(elapsed, 3), peak_allocated_mib=round(torch.cuda.max_memory_allocated()/2**20))
    args.output.mkdir(parents=True, exist_ok=False)
    (args.output / "poses.json").write_text(json.dumps(dict(**info, frames=frames)), encoding="utf-8")
    np.savez(args.output / "rgbd.npz", bgr=bgr, depth=z, confidence=conf)
    print(json.dumps(info), flush=True)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("video", type=Path)
    cli.add_argument("output", type=Path)
    cli.add_argument("--root", type=Path, default=Path("var/lingbot-v1"))
    cli.add_argument("--stride", type=int, default=3)
    cli.add_argument("--limit", type=int, default=320)
    cli.add_argument("--side", type=int, choices=[392, 518], default=518)
    aspect = cli.add_mutually_exclusive_group()
    aspect.add_argument("--square", action="store_true", help="Pad to square for portrait calibration")
    aspect.add_argument("--rotate", action="store_true", help="Run landscape inference and restore upright coordinates")
    cli.add_argument("--scale", type=int, default=4)
    cli.add_argument("--window", type=int, default=16)
    cli.add_argument("--keyframe", type=int, default=2)
    args = cli.parse_args()
    if min(args.stride, args.keyframe, args.window) < 1 or not 2 <= args.scale <= args.limit <= 320:
        cli.error("Use positive steps and 2 <= scale <= limit <= 320")
    run(args)
