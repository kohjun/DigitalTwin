"""Pairwise camera frames, floor recovery and relative furniture positions.

The reference camera is at the origin, +X right, +Y down and +Z forward.
Translations are unit baselines. Divide by the observed plane distance before
combining floor coordinates from different pairs. No pixel data is persisted.
"""
from dataclasses import dataclass
from math import atan2, degrees, hypot

import numpy as np

from . import place_segmentation as labels
from .place_pose import Pose, estimate_pose
from .place_vision import Scene


def intrinsics(view: Scene, fallback=26.) -> np.ndarray:
    h, w = view.gray.shape
    focal = (view.focal_35mm or fallback) * hypot(w, h) / hypot(36, 24)
    return np.array([[focal/w, 0., .5], [0., focal/h, .5], [0., 0., 1.]])


def _rays(points, k):
    return np.column_stack((points, np.ones(len(points)))) @ np.linalg.inv(k).T


@dataclass(frozen=True)
class FloorPlane:
    normal: np.ndarray
    height: float
    support: int


@dataclass(frozen=True)
class CameraPair:
    source_k: np.ndarray
    target_k: np.ndarray
    rotation: np.ndarray
    assumed: bool
    pose: Pose | None = None
    floor: FloorPlane | None = None

    @property
    def yaw(self):
        return degrees(atan2(self.rotation[0, 2], self.rotation[2, 2]))

    def projection(self, contact: tuple[float, float]) -> np.ndarray | None:
        """Align a floor contact, or use nearby stereo depths when no floor is visible."""
        if not self.pose:
            return None
        pose = self.pose
        if self.floor:
            n = self.floor.normal
            distance = self.floor.height - n @ pose.translation
            warp = self.rotation + np.outer(pose.translation, n @ self.rotation) / distance
        else:
            nearby = np.linalg.norm(pose.source-contact, axis=1)
            indices = np.argsort(nearby)[:10]
            indices = indices[nearby[indices] < .16]
            if len(indices) < 4:
                return None
            depth = ((pose.points[indices]-pose.translation) @ self.rotation)[:, 2]
            z = np.median(depth)
            if z <= 0 or np.median(abs(depth-z)) > .16*z:
                return None
            warp = self.rotation + np.outer(pose.translation, [0., 0., 1./z])
        matrix = self.target_k @ warp @ np.linalg.inv(self.source_k)
        return matrix if matrix[2] @ (*contact, 1.) > .15 else None


def _floor_pixels(view, points):
    mask = view.structure.labels
    if mask is None:
        return np.zeros(len(points), dtype=bool)
    h, w = mask.shape
    x, y = np.minimum((points*(w, h)).astype(int), (w-1, h-1)).T
    return mask[y, x] == labels.FLOOR


def floor_plane(source: Scene, target: Scene, pose: Pose) -> FloorPlane | None:
    """Robust fit Y = aX + bZ + c on points independently identified as floor."""
    valid = _floor_pixels(source, pose.source) & _floor_pixels(target, pose.target)
    points = pose.points[valid]
    if len(points) < 10:
        return None
    x, y, z = points.T
    design = np.column_stack((x, z, np.ones(len(x))))
    best = np.zeros(len(points), dtype=bool)
    rng = np.random.default_rng(47)
    for _ in range(80):
        indices = rng.choice(len(points), 3, replace=False)
        abc, _, rank, _ = np.linalg.lstsq(design[indices], y[indices], rcond=None)
        if rank != 3 or np.hypot(*abc[:2]) > .65 or abc[2] <= .15:
            continue
        good = abs(design @ abc-y) < .055*abc[2]
        if good.sum() > best.sum():
            best = good
    if best.sum() < max(9, .65*len(points)):
        return None
    a, b, c = np.linalg.lstsq(design[best], y[best], rcond=None)[0]
    length = np.sqrt(1+a*a+b*b)
    normal = np.array([-a, 1., -b])/length
    height = c/length
    if (normal[1] < .85 or height <= .15 or abs(normal @ pose.translation) > .35*height
            or np.ptp(x[best]) < .55*height or np.ptp(z[best]) < .55*height):
        return None
    return FloorPlane(normal, float(height), int(best.sum()))


def _turn(source, target, a, b):
    # Estimate rotation directly from unit rays. A flat translation between
    # cropped copies should not be interpreted as a real camera baseline.
    if len(a) < 24 or min(np.ptp(a, axis=0)) < .15:
        return None
    k1, k2 = intrinsics(source), intrinsics(target)
    p, q = _rays(a, k1), _rays(b, k2)
    p /= np.linalg.norm(p, axis=1)[:, None]
    q /= np.linalg.norm(q, axis=1)[:, None]
    keep = np.ones(len(p), dtype=bool)
    for _ in range(3):
        u, _, vt = np.linalg.svd(q[keep].T @ p[keep])
        rotation = u @ np.diag([1., 1., np.linalg.det(u @ vt)]) @ vt
        error = np.linalg.norm(p @ rotation.T-q, axis=1)
        keep = error < .018
        if keep.sum() < max(20, .7*len(p)):
            return None
    pair = CameraPair(k1, k2, rotation, not (source.focal_35mm and target.focal_35mm))
    if 4 < abs(pair.yaw) < 75 and rotation[1, 1] > .95 and np.median(error) < .009:
        return pair
    return None


def calibrate(source, target, a, b, aligned=None):
    if source.gray is None or target.gray is None:
        return None
    assumed = not (source.focal_35mm and target.focal_35mm)
    solutions = []
    for focal in ((26., 28., 24.) if assumed else (26.,)):
        k1, k2 = intrinsics(source, focal), intrinsics(target, focal)
        pose = estimate_pose(a, b, k1, k2)
        if pose is None or pose.parallax_deg > 28 or pose.rotation[1, 1] < .86 or pose.rotation[2, 2] < .38:
            continue
        solutions.append(CameraPair(k1, k2, pose.rotation, assumed, pose, floor_plane(source, target, pose)))
    # When focal length was stripped, require agreement across nearby lenses.
    for pair in sorted(solutions, key=lambda s: (s.floor is None, -len(s.pose.points), s.pose.error_px)):
        if not assumed or any(s is not pair and s.pose.translation @ pair.pose.translation > .93 and
                              np.linalg.norm(s.rotation-pair.rotation) < .12 for s in solutions):
            return pair
    if aligned is not None:
        return _turn(source, target, *aligned)
    return None
