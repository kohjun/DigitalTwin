"""Find the visible room's outer axes, including rooms with stepped rear walls."""
from dataclasses import dataclass, replace

import numpy as np

from . import place_segmentation as labels
from .place_camera import CameraPair, _rays
from .place_vision import Detection, Scene


def _seam(scene: Scene, label=labels.WALL):
    # The top of the visible floor is usable only where it meets a wall,
    # not the front of a sofa, a cupboard or a person.
    mask = scene.structure.labels
    if mask is None:
        return np.empty((0, 2))
    h, w = mask.shape
    floor = mask == labels.FLOOR
    wall = mask == label
    # The segmentation model rejects ambiguous edge pixels. Bridge a short
    # unknown strip only if the surface on the other side remains consistent.
    v, u = np.nonzero(floor[1:] & (wall[:-1] | (mask[:-1] == labels.OTHER)))
    v += 1
    gap = max(1, h//100)
    keep = (v > max(gap, .2*h)) & (v < h-gap)
    u, v = u[keep], v[keep]
    keep = floor[v+gap, u] & wall[v-gap, u]
    for offset in range(2, gap):
        keep &= wall[v-offset, u] | (mask[v-offset, u] == labels.OTHER)
    return np.column_stack(((u[keep]+.5)/w, v[keep]/h))


def _horizontal(normal):
    right = np.cross(normal, [0., 0., 1.])
    right /= np.linalg.norm(right)
    return np.vstack((right, np.cross(right, normal)))


def _boundary(view, pair, normal, other=False):
    floor = pair.floor
    k = pair.source_k if other else pair.target_k
    rays = _rays(_seam(view), k)
    center = pair.pose.translation/floor.height if other else np.zeros(3)
    if other:
        rays = rays @ pair.rotation.T
    weight = rays @ normal
    valid = weight > .08
    points = center + rays[valid] * ((1-normal @ center)/weight[valid, None])
    return points @ _horizontal(normal).T


@dataclass(frozen=True)
class VisibleFloor:
    # Coordinates in camera heights. The near end remains an estimate.
    left: float
    right: float
    rear: float
    angle: float
    axes: np.ndarray
    normal: np.ndarray
    k: np.ndarray

    @property
    def aspect(self):
        return (self.right-self.left)/self.rear

    def displacement(self, pair: CameraPair):
        """Project each camera centre onto the same floor, in room fractions."""
        if not pair.floor or self.normal @ pair.floor.normal < .996:
            return None
        x, z = self.axes @ pair.pose.translation / pair.floor.height
        return round(float(x/(self.right-self.left)), 5), round(float(z/self.rear), 5)

    def locate(self, item: Detection):
        if not item.bounds or item.kind not in {"chair", "table", "plant", "bench", "sofa", "bed"}:
            return item
        bottom = item.bounds[3]
        if not .28 < bottom < .99:
            return item
        ray = _rays([(item.x, bottom)], self.k)[0]
        down = ray @ self.normal
        if down < .08:
            return item
        x, z = self.axes @ ray / down
        u, v = (x-self.left)/(self.right-self.left), z/self.rear
        if not (.015 < u < .985 and .025 < v < .985):
            return item
        return replace(item, floor_uv=(float(u), float(v)))


def _edges(points):
    # Robust limits in a trial wall frame. A side must be supported across
    # depth, not just by a cluster of samples at the rear corner.
    x, z = points.T
    left, right = np.percentile(x, [4, 96])
    back = np.percentile(z, 94)
    width = right-left
    if not (left < -.45 and right > .45 and 1.6 < back < 13 and .4 <= width/back <= 2.5):
        return None
    epsilon = min(.13, max(.045, .018*back))
    l, r, b = abs(x-left) < epsilon, abs(x-right) < epsilon, abs(z-back) < epsilon
    if min(l.sum(), r.sum(), b.sum()) < max(8, len(x)*.04):
        return None
    if min(np.ptp(z[l]), np.ptp(z[r])) < .12*back or np.ptp(x[b]) < .2*width:
        return None
    count = (l | r | b).sum()
    if count < .7 * len(points):
        # A substantial fourth horizontal face can be the near edge of a
        # recess. Never relax the fit just because there are missing pixels.
        rest = ~(l | r | b)
        step = np.median(z[rest])
        face = rest & (abs(z-step) < epsilon)
        if (count < .42*len(points) or face.sum() < .45*rest.sum()
                or np.ptp(x[face]) < .17*width or back-step < .12*back):
            return None
    # Several adjacent angles can cover the same wall pixels. Prefer the
    # tightest fit instead of biasing the room toward the first trial angle.
    left, right, back = np.median(x[l]), np.median(x[r]), np.median(z[b])
    residual = np.minimum.reduce([abs(x-left), abs(x-right), abs(z-back)])
    return count - np.minimum(residual/epsilon, 1).mean(), left, right, back


def visible_floor(target: Scene, pairs: list[tuple[Scene, CameraPair]]) -> VisibleFloor | None:
    supported = [(v, pair) for v, pair in pairs if pair.floor]
    if not supported:
        return None
    # One vote per view. A densely textured patch of the wrong surface
    # must not overrule two independent estimates of the floor.
    normals = np.array([p.floor.normal for _, p in supported])
    agreement = normals @ normals.T >= .996
    index = max(range(len(supported)), key=lambda i: (agreement[i].sum(), supported[i][1].floor.support))
    best = supported[index][1]
    normal = np.median(normals[agreement[index]], axis=0)
    normal /= np.linalg.norm(normal)
    points = [_boundary(target, best, normal)]
    for source, pair in supported:
        # Pairwise reconstructions have different baselines. Reject discordant
        # floor normals before merging evidence from three or more cameras.
        if normal @ pair.floor.normal < .996:
            continue
        seam = _boundary(source, pair, normal, other=True)
        points.append(seam)
    points = [p[(p[:, 1] > .45) & (p[:, 1] < 13)] for p in points]
    if len(points[0]) < 12 or not any(len(p) >= 12 for p in points[1:]):
        return None
    points = np.concatenate([p for p in points if len(p) >= 12])
    if len(points) < 45:
        return None
    result = None
    score = 0
    # Refine only the best one-degree interval, keeping the work bounded.
    angles = range(-30, 31)
    for _ in range(2):
        for deg in angles:
            if abs(deg) > 30:
                continue
            co, si = np.cos(np.radians(deg)), np.sin(np.radians(deg))
            axes = np.array([[co, -si], [si, co]])
            edges = _edges(points @ axes.T)
            if edges and edges[0] > score:
                score, left, right, rear = edges
                result = VisibleFloor(left, right, rear, deg, axes @ _horizontal(normal), normal, best.target_k)
        if result is None:
            return None
        angles = [result.angle + i*.1 for i in range(-9, 10) if i]
    return result
