"""Calibrated two-view geometry for matched interior photographs.

The baseline is one unit. An independent reference is required for metres.
All image coordinates and intrinsic matrices use each frame's [0,1] extent.
"""
from dataclasses import dataclass

import cv2 as cv
import numpy as np


@dataclass(frozen=True)
class Pose:
    """X_target = rotation @ X_source + translation. Rows of points are in the target frame."""

    rotation: np.ndarray
    translation: np.ndarray
    source: np.ndarray
    target: np.ndarray
    points: np.ndarray
    parallax_deg: float
    error_px: float  # median of the worse reprojection in a 1000 x 1000 reference image


def _spread(points):
    # A sliver of a repeated shelf or the text on a sign cannot anchor a room.
    return (min(np.ptp(points, axis=0)) >= .16
            and cv.contourArea(cv.convexHull(np.float32(points))) >= .025)


def _refine(a, b, rotation, translation, tolerance):
    """Robust Gauss-Newton on the epipolar residual t · (Ra × b), holding |t| fixed."""
    for _ in range(8):
        u = a @ rotation.T
        cross = np.cross(u, b)
        # First-order geometric error, normalized by the gradients in both images.
        gradients = np.column_stack([(np.cross(b, translation) @ rotation)[:, :2],
                                     np.cross(translation, u)[:, :2]])
        scale = np.maximum(np.linalg.norm(gradients, axis=1), 1e-9)
        residual = cross @ translation
        weight = 1 / np.hypot(scale, residual / tolerance)
        # A tangent basis on the translation sphere removes the unobservable scale.
        tangents = np.linalg.svd(translation[None])[2][1:].T
        angles = (u @ translation)[:, None] * b - (u*b).sum(axis=1)[:, None] * translation
        jacobian = np.column_stack([angles, cross @ tangents])
        update, _, rank, _ = np.linalg.lstsq(jacobian*weight[:, None], -residual*weight, rcond=1e-6)
        if rank != 5 or np.linalg.norm(update) > .15:
            break
        rotation = cv.Rodrigues(update[:3])[0] @ rotation
        translation = translation + tangents @ update[3:]
        translation /= np.linalg.norm(translation)
        if np.linalg.norm(update) < 1e-7:
            break
    return rotation, translation


def _error(points, k, observed):
    image = points @ k.T
    return np.linalg.norm(image[:, :2] / image[:, 2:] - observed, axis=1) * 1000


def _solve(source, target, source_k, target_k):
    # Independent intrinsics allow different zoom levels, cameras and aspect ratios.
    ones = np.ones(len(source))
    a = np.column_stack([source, ones]) @ np.linalg.inv(source_k).T
    b = np.column_stack([target, ones]) @ np.linalg.inv(target_k).T
    first, second = a[:, :2].copy(), b[:, :2].copy()
    tolerance = .0025 / np.median([*source_k.diagonal()[:2], *target_k.diagonal()[:2]])
    essential, mask = cv.findEssentialMat(first, second, np.eye(3), method=cv.USAC_MAGSAC,
                                          prob=.999, threshold=tolerance, maxIters=640)
    minimum = max(16, .34 * len(source))
    if essential is None or mask is None or mask.sum() < minimum:
        return None
    # Preserve the epipolar support count before recoverPose mutates the mask.
    minimum = max(minimum, .68 * int(mask.sum()))
    count, rotation, vector, mask = cv.recoverPose(essential, first, second, np.eye(3), mask=mask)
    if count < minimum:
        return None
    accepted = mask.ravel() != 0
    rotation, translation = _refine(a[accepted], b[accepted], rotation, vector.ravel(), tolerance*.5)
    # Keep only points in front of both cameras with resolved angular disparity.
    xyz = cv.triangulatePoints(np.eye(3, 4), np.column_stack([rotation, translation]),
                               first[accepted].T, second[accepted].T).T
    with np.errstate(invalid="ignore", divide="ignore"):
        src = xyz[:, :3] / xyz[:, 3:]
        dst = src @ rotation.T + translation
        error = np.maximum(_error(src, source_k, source[accepted]), _error(dst, target_k, target[accepted]))
        rays = src @ rotation.T
        parallax = np.degrees(np.arctan2(np.linalg.norm(np.cross(rays, dst), axis=1),
                                         (rays*dst).sum(axis=1)))
    keep = (src[:, 2] > 0) & (dst[:, 2] > 0) & (parallax > .9) & (error < 2.4)
    if keep.sum() < minimum:
        return None
    angle, median_error = float(np.median(parallax[keep])), float(np.median(error[keep]))
    # This pipeline places objects from neighbouring, overlapping views. At very
    # large changes of viewpoint a narrow patch can mimic a room-wide baseline.
    if not 1.5 <= angle <= 25 or median_error > 1.25:
        return None
    # With uncertain focal lengths even noisy wall matches can fit a convincing
    # epipolar model. Require real depth spread beyond the outermost few points.
    near, far = np.percentile(dst[keep, 2], [15, 85])
    if far < 1.12 * near:
        return None
    p, q = source[accepted][keep], target[accepted][keep]
    if not _spread(p) or not _spread(q):
        return None
    # A single homography explains a planar scene and a turn about the optical centre.
    # Either can pass the essential fit under noise without establishing real depth.
    _, planar = cv.findHomography(p, q, cv.RANSAC, .005, maxIters=200)
    if planar is not None and len(p) - planar.sum() < max(6, .14 * len(p)):
        return None
    return Pose(rotation, translation, p, q, dst[keep], angle, median_error)


def estimate_pose(source: np.ndarray, target: np.ndarray,
                  source_k: np.ndarray, target_k: np.ndarray) -> Pose | None:
    """Recover a supported camera motion, or let the caller retain its 2D alignment."""
    if source.ndim != 2 or source.shape[1] != 2 or source.shape != target.shape or len(source) < 16:
        return None
    for k in (source_k, target_k):
        if (k.shape != (3, 3) or not np.isfinite(k).all() or min(k[0, 0], k[1, 1]) <= 0
                or not np.allclose(k[2], (0, 0, 1))):
            return None
    for points in (source, target):
        if not np.isfinite(points).all() or points.min() < 0 or points.max() > 1 or not _spread(points):
            return None
    try:
        return _solve(source, target, source_k, target_k)
    except (cv.error, np.linalg.LinAlgError):
        return None
