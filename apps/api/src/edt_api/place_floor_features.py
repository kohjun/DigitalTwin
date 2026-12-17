"""Corroborate interior boundaries in the common, camera-height floor frame.

A gap in the photographs alone never creates a corner. Cut the outline only
when a wall can be traced back to the rear; require visible floor beyond a
wall before treating it as an internal partition.
"""
from dataclasses import dataclass, field

import numpy as np

from . import place_segmentation as labels
from .place_camera import CameraPair, _rays
from .place_ground import VisibleFloor, _seam
from .place_vision import Scene


@dataclass(frozen=True)
class FloorFeatures:
    boundary: list[tuple[float, float]] = field(default_factory=list)
    partitions: list[tuple[float, float, float, float, float]] = field(default_factory=list)
    columns: list[tuple[float, float, float, float]] = field(default_factory=list)


def _clouds(floor, target, pairs):
    # Keep the camera index so that one long edge in a single photograph
    # cannot outweigh absent corroboration in all the other photographs.
    cameras = [(target, floor.k, np.eye(3), np.zeros(3))]
    for view, pair in pairs:
        if view.structure.labels is not None and floor.displacement(pair) is not None:
            cameras.append((view, pair.source_k, pair.rotation, pair.pose.translation/pair.floor.height))
    walls, columns, visible = [], [], []
    for index, (view, k, rotation, center) in enumerate(cameras):
        mask = view.structure.labels
        h, w = mask.shape
        stride = max(1, min(h, w)//100)
        v, u = np.nonzero(mask[::stride, ::stride] == labels.FLOOR)
        pixels = np.column_stack(((stride*u+.5)/w, (stride*v+.5)/h))
        for cloud, uv in ((walls, _seam(view)), (columns, _seam(view, labels.COLUMN)), (visible, pixels)):
            rays = _rays(uv, k) @ rotation.T
            down = rays @ floor.normal
            ok = down > .08
            xyz = center + rays[ok] * ((1-center @ floor.normal)/down[ok, None])
            x, z = (xyz @ floor.axes.T).T
            valid = ((x >= floor.left-.1) & (x <= floor.right+.1) & (z > .3) & (z < floor.rear+.1))
            cloud.append(np.column_stack((x[valid]-floor.left, z[valid], np.full(valid.sum(), index))))
    return tuple(np.concatenate(group) for group in (walls, columns, visible))


def _runs(cloud, breadth, depth, minimum):
    """Find near-axis wall runs with overlapping support in distinct views."""
    if len(cloud) < 10:
        return
    tol = min(.065, max(.025, depth*.009))
    remaining = cloud[(cloud[:, 1] > .2) & (cloud[:, 1] < depth-.18)]
    for _ in range(16):
        if len(remaining) < 10:
            break
        # Seed the next line at the densest narrow band, then fit its median.
        offsets = np.sort(remaining[:, 1])
        start = np.searchsorted(offsets, offsets-tol)
        end = np.searchsorted(offsets, offsets+tol)
        seed = offsets[np.argmax(end-start)]
        near = abs(remaining[:, 1]-seed) <= tol
        row, remaining = remaining[near], remaining[~near]
        if len(row) < 10:
            break
        row = row[np.argsort(row[:, 0])]
        for group in np.split(row, np.flatnonzero(np.diff(row[:, 0]) > .09)+1):
            if len(group) < 10:
                continue
            x, z, cameras = group.T
            spans = []
            for index in np.unique(cameras):
                samples = x[cameras == index]
                if len(samples) >= 5 and np.ptp(samples) >= minimum*.55:
                    spans.append((samples.min(), samples.max()))
            if not any(min(r, b)-max(l, a) > minimum*.4
                       for i, (l, r) in enumerate(spans) for a, b in spans[:i]):
                continue
            left = 0. if x[0] < .075 else x[0]
            right = breadth if x[-1] > breadth-.075 else x[-1]
            center = np.median(z)
            if right-left >= minimum and np.median(abs(z-center)) <= .65*tol:
                yield float(left), float(right), float(center)


def _return(walls, x, near, rear):
    # Look for a continuous perpendicular wall all the way to the rear.
    u, v, _ = walls.T
    z = v[(abs(u-x) < .085) & (v > near+.06) & (v < rear-.06)]
    bins = (z-near)/(rear-near)
    return len(z) >= 7 and np.unique((bins*5).astype(int)).size == 5


def _behind(visible, left, right, z):
    x, depth = visible[:, :2].T
    return ((x > left+.05) & (x < right-.05) & (depth > z+.16)).sum() >= 5


def _clear(visible, left, right, z):
    # A patch of free floor spanning the proposed face in another view is
    # stronger evidence than a few ambiguous segmentation boundary pixels.
    x, depth, cameras = visible.T
    inside = ((x > left+.04) & (x < right-.04) & (depth > z+.045) & (depth < z+.18))
    for camera in np.unique(cameras[inside]):
        patch = x[inside & (cameras == camera)]
        if len(patch) >= 4 and np.ptp(patch) > .35*(right-left):
            return True
    return False


def recover_features(floor: VisibleFloor, target: Scene, pairs: list[tuple[Scene, CameraPair]]) -> FloorFeatures:
    if target.structure.labels is None or not pairs:
        return FloorFeatures()
    walls, pillars, visible = _clouds(floor, target, pairs)
    w, d = float(floor.right-floor.left), float(floor.rear)
    columns, partitions, cuts = [], [], []

    def rect(x, z, width, depth):
        return round(x/w, 5), round(z/d, 5), round(width/w, 5), round(depth/d, 5)

    for left, right, z in _runs(pillars, w, d, .09):
        # A column must be independently segmented in two views. Approximate
        # its hidden rear face with a square footprint of the observed width.
        width = right-left
        if (.075 < left and right < w-.075 and width <= .65 and z+width < d-.075
                and not _clear(visible, left, right, z)):
            columns.append(rect((left+right)/2, z+width/2, width, width))

    for left, right, z in _runs(walls, w, d, .42):
        if _clear(visible, left, right, z):
            continue
        if _behind(visible, left, right, z):
            # Thickness is an estimate. Only the front face has image support.
            partitions.append((*rect((left+right)/2, z+.04, right-left, .08), 0.))
            continue
        if right-left < .14*w or right-left > .78*w or d-z < .13*d:
            continue
        if ((left == 0 or _return(walls, left, z, d))
                and (right == w or _return(walls, right, z, d))):
            cuts.append((left, right, z))

    boundary = []
    if len(cuts) == 1:
        left, right, z = cuts[0]
        # Walk counter-clockwise from the near left corner.
        boundary = [(0., 0.), (1., 0.)]
        if right < w:
            boundary += [(1., 1.), (round(right/w, 5), 1.)]
        boundary += [(round(right/w, 5), round(z/d, 5)), (round(left/w, 5), round(z/d, 5))]
        if left > 0:
            boundary += [(round(left/w, 5), 1.), (0., 1.)]

    # Longitudinal wall. There must be observed floor at matching depths
    # on both sides. Do not duplicate the returns of an exterior recess.
    for start, end, x in _runs(walls[:, [1, 0, 2]], d, w, .55):
        if x < .18 or any(abs(x-edge) < .12 for cut in cuts for edge in cut[:2]):
            continue
        side = visible[(visible[:, 1] > start+.07) & (visible[:, 1] < end-.07), 0]
        if ((side < x-.12).sum() >= 5 and (side > x+.12).sum() >= 5
                and (abs(side-x) < .025).sum() < 3):
            partitions.append((*rect(x, (start+end)/2, .08, end-start), 0.))
    return FloorFeatures(boundary, partitions[:12], columns[:16])
