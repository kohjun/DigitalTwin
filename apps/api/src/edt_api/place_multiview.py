"""Register overlapping interior views and consolidate their furniture observations.

Homographies align visible surfaces. They are not a metric survey or a way to
locate objects on different storeys. Only transfer an observation close to
supporting landmarks, or on a well-supported, modest camera pan.
"""
from dataclasses import dataclass, replace
from itertools import combinations
from statistics import median

import cv2 as cv
import numpy as np

from .place_camera import CameraPair, calibrate
from .place_coverage import project_visible
from .place_decor import Accent
from .place_floor_features import recover_features
from .place_ground import visible_floor
from .place_structure import Span, Structure, consolidate, same_region
from .place_vision import Detection, Scene


@dataclass(frozen=True)
class Fusion:
    scene: Scene
    used: tuple[int, ...]
    views: int
    repeated: int
    landmarks: int
    cameras: tuple[dict, ...] = ()
    floor_aspect: bool = False


@dataclass(frozen=True)
class _Features:
    points: np.ndarray
    descriptors: np.ndarray


@dataclass(frozen=True)
class _Link:
    matrix: np.ndarray
    source: np.ndarray
    target: np.ndarray
    camera: CameraPair | None = None
    rotation_only_map: bool = False


def _features(view: Scene) -> _Features | None:
    if view.gray is None or min(view.gray.shape) < 96:
        return None
    keys, descriptors = cv.SIFT_create(nfeatures=1800).detectAndCompute(view.gray, None)
    if descriptors is None or len(keys) < 12:
        return None
    h, w = view.gray.shape
    return _Features(np.float32([key.pt for key in keys]) / np.float32([w, h]), descriptors)


def _project(matrix, points):
    return cv.perspectiveTransform(np.float64(points).reshape(-1, 1, 2), matrix).reshape(-1, 2)


def _upright(matrix: np.ndarray) -> bool:
    # Reject mirrors, poles inside the frame, huge magnification, and unstable
    # extrapolation from nearly collinear matches on a single sign or shelf.
    if not np.isfinite(matrix).all() or abs(matrix[2, 2]) < 1e-6:
        return False
    matrix = matrix / matrix[2, 2]
    if min(1, 1 + matrix[2, 0], 1 + matrix[2, 1], sum(matrix[2])) < .25:
        return False
    a, b, c, d = _project(matrix, [(0, .5), (1, .5), (.5, 0), (.5, 1)])
    x, y = b - a, d - c
    return (.27 < x[0] < 3.7 and .27 < y[1] < 3.7
            and abs(x[1]) < .6 * x[0] and abs(y[0]) < .6 * y[1])


def _points(first, second, pairs, ratio):
    # Multiple keypoint orientations and repeated furniture can otherwise
    # produce many apparent matches to a single feature.
    source, target, used_src, used_dst = [], [], set(), set()
    for m, n in sorted(pairs, key=lambda pair: pair[0].distance):
        if m.distance >= ratio * n.distance:
            continue
        a, b = first.points[m.queryIdx], second.points[m.trainIdx]
        src, dst = tuple(a.round(3)), tuple(b.round(3))
        if src in used_src or dst in used_dst:
            continue
        used_src.add(src)
        used_dst.add(dst)
        source.append(a)
        target.append(b)
    return np.float32(source), np.float32(target)


def _supported(matrix, mask, p, q, minimum) -> _Link | None:
    if matrix is None or mask is None or mask.sum() < minimum or not _upright(matrix):
        return None
    good = mask.ravel().astype(bool)
    src, dst = p[good], q[good]
    for points in (src, dst):
        if min(np.ptp(points, axis=0)) < .15 or cv.contourArea(cv.convexHull(points)) < .017:
            return None
    # A resized, compressed copy from another provider is not another view.
    if np.median(np.linalg.norm(src - dst, axis=1)) < .018:
        return None
    return _Link(matrix, src, dst)


def _match(first: _Features, second: _Features, pairs=None) -> _Link | None:
    if pairs is None:
        pairs = cv.BFMatcher().knnMatch(first.descriptors, second.descriptors, k=2)
    p, q = _points(first, second, pairs, .78)
    if len(p) < 12:
        return None
    matrix, mask = cv.findHomography(p, q, cv.RANSAC, .009)
    link = _supported(matrix, mask, p, q, max(12, .32 * len(p)))
    if link or len(p) < 30:
        return link
    # An adjacent view may only share a narrow strip with the anchor. A full
    # projective fit is unstable here. Require a near-level similarity motion,
    # more support and multiple vertical bands, never just a logo.
    p, q = _points(first, second, pairs, .88)
    affine, mask = cv.estimateAffinePartial2D(p, q, method=cv.RANSAC, ransacReprojThreshold=.035)
    if affine is None or not .80 < affine[0, 0] < 1.25 or abs(affine[0, 1]) > .1:
        return None
    link = _supported(np.vstack([affine, [0, 0, 1]]), mask, p, q, max(32, .18 * len(p)))
    if link:
        for points in (link.source, link.target):
            distant = abs(points[:, 1] - np.median(points[:, 1])) > .09
            if distant.sum() < 3 or points[:, 1].max() < .5:
                return None
    return link


def _camera_link(first, second, source, target):
    pairs = cv.BFMatcher().knnMatch(first.descriptors, second.descriptors, k=2)
    link = _match(first, second, pairs)
    p, q = _points(first, second, pairs, .78)
    if len(p) < 16:
        return link
    # A homography's inliers alone discard the very off-plane features that
    # distinguish camera motion from a single flat wall.
    camera = calibrate(source, target, p, q, (link.source, link.target) if link else None)
    if camera is None:
        return link
    if camera.pose is None:
        return replace(link, camera=camera)
    pose = camera.pose
    if link is None:
        # A real baseline may have no single mapping for the whole room.
        # Only accept an extra view with broad, consistent 3D support.
        if len(pose.source) < 28 or len(pose.source) < .52*len(p):
            return None
        h = camera.target_k @ camera.rotation @ np.linalg.inv(camera.source_k)
        if not _upright(h):
            return None
        link = _Link(h, pose.source, pose.target, rotation_only_map=True)
    return replace(link, source=pose.source, target=pose.target, camera=camera)


def _reverse(link: _Link, inverse) -> _Link:
    camera = link.camera
    if camera:
        r, pose, floor = camera.rotation, camera.pose, camera.floor
        if pose:
            if floor:
                floor = replace(floor, normal=r.T @ floor.normal,
                                height=float(floor.height-floor.normal @ pose.translation))
            pose = replace(pose, rotation=r.T, translation=-r.T @ pose.translation,
                           points=(pose.points-pose.translation) @ r, source=pose.target, target=pose.source)
        camera = CameraPair(camera.target_k, camera.source_k, r.T, camera.assumed, pose, floor)
    return _Link(inverse, link.target, link.source, camera, link.rotation_only_map)


def _links(views, calibrate_views=False):
    features = [_features(view) for _, view in views]
    graph = [{} for _ in views]
    for i, j in combinations(range(len(features)), 2):
        if not features[i] or not features[j]:
            continue
        try:
            link = (_camera_link(features[i], features[j], views[i][1], views[j][1])
                    if calibrate_views else _match(features[i], features[j]))
            if link:
                inverse = np.linalg.inv(link.matrix)
                if _upright(inverse):
                    graph[j][i] = link
                    graph[i][j] = _reverse(link, inverse)
        except (cv.error, np.linalg.LinAlgError):
            continue
    return graph


def _registered(graph, anchor):
    registered = dict(graph[anchor])
    # Permit one bridge view when the two ends of a pan do not overlap each
    # other. Require actual shared support at the bridge to limit drift.
    for mid, first in sorted(graph[anchor].items(), key=lambda pair: -len(pair[1].source)):
        for index, second in graph[mid].items():
            if index == anchor or index in registered:
                continue
            if first.rotation_only_map or second.rotation_only_map:
                continue
            common = np.minimum(second.target.max(0), first.source.max(0))
            common -= np.maximum(second.target.min(0), first.source.min(0))
            matrix = first.matrix @ second.matrix
            if min(common) > .08 and _upright(matrix):
                registered[index] = _Link(matrix, second.source, _project(first.matrix, second.target))
    return registered


def _pan(link: _Link) -> bool:
    """Enough low and high support for a modest sideways camera motion."""
    left, right = _project(link.matrix, [(0, .5), (1, .5)])
    return (len(link.source) >= 24 and .75 < right[0] - left[0] < 1.35
            and max(abs(left[1] - .5), abs(right[1] - .5)) < .16
            and all(np.ptp(p[:, 1]) > .25 and p[:, 1].max() > .55 for p in (link.source, link.target)))


def _panorama(view: Scene, camera: CameraPair, reference=False):
    """Use a shared angular horizontal axis across a sweep, including its edges."""
    k = camera.target_k if reference else camera.source_k
    fov = 2*np.arctan(.5/camera.target_k[0, 0])
    rotation = np.eye(3) if reference else camera.rotation

    def bearing(x):
        ray = rotation @ ((x-.5)/k[0, 0], 0., 1.)
        return float(.5 + np.arctan2(ray[0], ray[2])/fov)

    def bounds(box):
        if box:
            l, t, r, b = box
            return bearing(l), t, bearing(r), b
        return None

    def adjust(obj):
        return replace(obj, x=bearing(obj.x), bounds=bounds(obj.bounds))

    structure = replace(view.structure, decor=tuple(map(adjust, view.structure.decor)),
                        spans=tuple(replace(s, bounds=bounds(s.bounds)) for s in view.structure.spans))
    return replace(view, items=list(map(adjust, view.items)), structure=structure), bearing


def _transfer(item: Detection, link: _Link, pan: bool) -> Detection | None:
    if item.bounds is None:
        if link.rotation_only_map:
            return None
        # Shelf bands only have a horizontal bearing. Keep these on the rear
        # wall and never extrapolate a run beyond the reference picture.
        x = _project(link.matrix, [(item.x, .45)])[0, 0]
        if 0 < x < 1 and np.min(abs(link.source[:, 0] - item.x)) < .1:
            return replace(item, x=float(x))
        return None
    l, t, r, b = item.bounds
    matrix = link.matrix
    local = None
    if link.camera and link.camera.pose and item.kind != "tv":
        local = link.camera.projection((item.x, b))
        if local is not None:
            matrix = local
    if local is None and link.rotation_only_map:
        return None
    if not pan and local is None:
        # A facade in the distance may match even when two floors do not.
        # Require landmark support near the object, away from the ceiling.
        distances = np.linalg.norm(link.source - (item.x, .3 * t + .7 * b), axis=1)
        if (distances < .18).sum() < 3:
            return None
    corners = _project(matrix, [(l, t), (r, t), (r, b), (l, b)])
    x, bottom = _project(matrix, [(item.x, b)])[0]
    if not (-.8 < x < 1.8 and .2 < bottom < 1.18) or (not pan and not 0 < x < 1):
        return None
    # Keep the per-view depth cue. Only the image-plane contact component
    # changes with projection; never interpret raw pixel disparity as metres.
    y = float(np.clip(item.y + .81 * (b - bottom), 0, 1))
    # Use the projected centre of the base for ray/plane intersection.
    # The lower of two corners shifts the object closer when a view rolls.
    bounds = (*corners.min(0), corners[:, 0].max(), float(bottom))
    if bottom <= bounds[1]:
        return None
    return replace(item, x=float(x), y=y, bounds=bounds)


def _distance(a: Detection, b: Detection) -> float:
    if a.kind != b.kind and not {a.kind, b.kind} <= {"bench", "sofa"}:
        return float("inf")
    if not a.bounds or not b.bounds:
        return abs(a.x - b.x) / .14
    # Distances relative to the object width and height handle both near
    # tables and small chairs. An image contact cut off at the lower edge
    # should not alone turn one chair into two.
    x1, y1, x2, y2 = a.bounds
    u1, v1, u2, v2 = b.bounds
    w = min(.16, max(.045, .30 * (x2 - x1 + u2 - u1)))
    h = min(.18, max(.07, .32 * (y2 - y1 + v2 - v1)))
    return max(abs(a.x - b.x) / w, abs(min(y2, 1) - min(v2, 1)) / h, abs(a.y - b.y) / .36)


class _Track:
    """At most one observation per registered view, in reference coordinates."""

    def __init__(self, first: Detection, original: Detection):
        self.item = first
        self.positions = [(first.x, first.y)]
        self.contacts: list[float] = []
        self._contact(first, original)

    def _contact(self, item, original):
        # A crop at the bottom edge is not a measured floor contact, even
        # when a projective transform moves it inside the reference image.
        if item.bounds and original.bounds and .28 < original.bounds[3] < .99 and .28 < item.bounds[3] < .99:
            self.contacts.append(item.bounds[3])

    def observe(self, candidate: Detection, original: Detection):
        self.positions.append((candidate.x, candidate.y))
        self._contact(candidate, original)
        prev = self.item
        if len(self.positions) == 2:
            # With only two views prefer the anchor over a reprojection.
            w = .5 * candidate.confidence / (candidate.confidence + prev.confidence)
            x, y = prev.x*(1-w) + candidate.x*w, prev.y*(1-w) + candidate.y*w
        else:
            # A single bad box, including the anchor, cannot shift a majority.
            x, y = (median(axis) for axis in zip(*self.positions, strict=True))
        bounds = prev.bounds
        if bounds and self.contacts and (len(self.positions) >= 3 or not .28 < bounds[3] < .99):
            bottom = median(self.contacts)
            if bottom > bounds[1]:
                bounds = (*bounds[:3], bottom)
        self.item = replace(prev, x=x, y=y, bounds=bounds, confidence=max(prev.confidence, candidate.confidence))


def _combine(tracks: list[_Track], view: Scene, link: _Link) -> int:
    from scipy.optimize import linear_sum_assignment

    pan = _pan(link)
    candidates = [(obj, projected) for obj in view.items if (projected := _transfer(obj, link, pan))]
    n, m = len(tracks), len(candidates)
    if not m:
        return 0
    distances = np.array([[_distance(track.item, obj) for track in tracks] for _, obj in candidates])
    # Extra columns let each detection stay unmatched. Their cost exceeds
    # any complete valid assignment, so optimise count, then total distance.
    costs = np.column_stack((np.where(distances <= 1, distances, np.inf), np.full((m, m), m+1.)))
    matched = 0
    for row, col in zip(*linear_sum_assignment(costs), strict=True):
        original, candidate = candidates[row]
        if col < n:
            tracks[col].observe(candidate, original)
            matched += 1
        elif candidate.confidence >= .45 and (distances[row] > 1.25).all():
            tracks.append(_Track(candidate, original))
    return matched


def _project_box(link: _Link, bounds):
    l, t, r, b = bounds
    corners = _project(link.matrix, [(l, t), (r, t), (r, b), (l, b)])
    x, y = corners.min(axis=0)
    u, v = corners.max(axis=0)
    if -.15 <= y < v <= 1.15 and -.8 < x < u < 1.8:
        return float(x), float(y), float(u), float(v)
    return None


def _transfer_spans(view: Scene, link: _Link) -> list[Span]:
    result = []
    if link.rotation_only_map:
        return result
    for span in view.structure.spans:
        l, t, r, b = span.bounds
        center = ((l+r)/2, (t+b)/2)
        if not _pan(link) and (np.linalg.norm(link.source - center, axis=1) < .2).sum() < 3:
            continue
        bounds = _project_box(link, span.bounds)
        if bounds:
            result.append(replace(span, bounds=bounds))
    return result


def _transfer_decor(cues: tuple[Accent, ...], link: _Link):
    if link.rotation_only_map:
        return
    for cue in cues:
        point = (cue.x, cue.y)
        if (np.linalg.norm(link.source-point, axis=1) < .18).sum() < 3:
            continue
        x, y = _project(link.matrix, [point])[0]
        if not .01 <= y <= (.98 if cue.preset == "woven_rug" else .7):
            continue
        bounds = _project_box(link, cue.bounds) if cue.bounds else None
        if cue.bounds and not bounds:
            continue
        yield replace(cue, x=float(x), y=float(y), bounds=bounds)


def _align_decor(cues: list[Accent], spans: tuple[Span, ...], left: float, right: float):
    # Furniture can widen the panorama. Express all cues in the final frame,
    # then reconnect a pair of drapes to the most clearly observed window.
    width = right-left
    for cue in cues:
        if not left < cue.x < right:
            continue
        if cue.bounds:
            l, t, r, b = cue.bounds
            bounds = ((l-left)/width, t, (r-left)/width, b)
            if cue.preset == "linen_curtain":
                windows = [s for s in spans if s.kind == "window" and same_region(bounds, s.bounds)]
                if len(windows) != 1:
                    continue
                window = windows[0]
                l, t, r, b = window.bounds
                yield replace(cue, x=(l+r)/2, y=(t+b)/2, bounds=window.bounds, window_edge=window.edge)
                continue
            cue = replace(cue, bounds=bounds)
        yield replace(cue, x=(cue.x-left)/width)


def _color(colors):
    values = [[int(c[i:i+2], 16) for i in (1, 3, 5)] for c in colors]
    return "#" + "".join(f"{round(v):02x}" for v in np.median(values, axis=0))


def fuse(scenes: list[Scene], base_aspect: float | None = None, *, calibrate_views=True) -> Fusion:
    """Return one connected view set with indices into the supplied sources."""
    if not scenes:
        raise ValueError("분석할 장면이 없습니다.")
    count = sum(view.frame_count for view in scenes)
    views = list(enumerate(scenes))
    views.extend((i, alt) for i, scene in enumerate(scenes) for alt in scene.alternatives)
    # Bound the pairwise work even if a catalogue consists entirely of videos.
    views = views[:12]
    graph = _links(views, calibrate_views) if len(views) > 1 else [{}]
    scores = [sum(obj.confidence for obj in scene.items if obj.kind != "counter_hint") for _, scene in views]
    # Prefer supported views when they contain enough furniture to describe
    # the room. A pair of wallpaper closeups should not beat a full interior.
    best = max(scores)
    anchor = max(range(len(views)), key=lambda i: (bool(graph[i]) and scores[i] >= best * .3, scores[i]))
    owner, reference = views[anchor]
    linked = _registered(graph, anchor)
    # Keep mixed baselines in perspective coordinates for ray/plane intersection.
    sweep = linked and all(e.camera and not e.camera.pose for e in linked.values())
    if sweep:
        reference, _ = _panorama(reference, next(iter(linked.values())).camera, reference=True)
    tracks = [_Track(o, o) for o in reference.items]
    used = [owner]
    walls = [reference.wall_color]
    floors = [reference.floor_color]
    surfaces = reference.structure.views
    spans = [list(reference.structure.spans)]
    decor = list(reference.structure.decor)
    repeated = landmarks = 0
    aspect = reference.aspect
    sample_points = np.array([(.2, .2), (.8, .2), (.5, .5), (.2, .8), (.8, .8)])
    transforms = [sample_points]
    cameras, pairs, registered = [], [], []
    for i, link in sorted(linked.items(), key=lambda pair: -len(pair[1].source)):
        # A second copy can reappear through another edge in the graph.
        samples = _project(link.matrix, sample_points)
        if link.rotation_only_map:
            # A pure lateral baseline has identity rotation. Include the
            # actual observed displacement when comparing it with a copy.
            samples += np.median(link.target - _project(link.matrix, link.source), axis=0)
        if any(np.median(np.linalg.norm(samples - prior, axis=1)) < .018 for prior in transforms):
            continue
        transforms.append(samples)
        source, view = views[i]
        if camera := link.camera:
            pose = camera.pose
            if sweep:
                view, bearing = _panorama(view, camera)
                aligned = link.source.copy()
                aligned[:, 0] = [bearing(x) for x in link.source[:, 0]]
                link = replace(link, source=aligned, matrix=np.eye(3))
            pairs.append((view, camera))
            cameras.append({
                "view": len(transforms), "yaw_deg": round(camera.yaw, 2), "assumed_lens": camera.assumed,
                "matches": len(link.source), "floor_matches": camera.floor.support if camera.floor else 0,
                "direction": tuple(round(float(x), 4) for x in pose.translation) if pose else None,
                "parallax_deg": round(pose.parallax_deg, 2) if pose else None,
                "reprojection_px": round(pose.error_px, 3) if pose else None,
            })
        if source not in used:
            used.append(source)
        walls.append(view.wall_color)
        surfaces += view.structure.views
        spans.append(_transfer_spans(view, link))
        decor.extend(_transfer_decor(view.structure.decor, link))
        if _pan(link) or min(link.source[:, 1].max(), link.target[:, 1].max()) > .7:
            floors.append(view.floor_color)
        landmarks += len(link.source)
        registered.append((view, link))

    left, right = 0., 1.
    floor = visible_floor(reference, pairs)
    for view, link in registered:
        camera = link.camera
        if floor and camera and camera.floor and floor.displacement(camera) is None:
            # The rejected plane must not move furniture. Fall back to
            # local stereo support as for a view without floor labels.
            link = replace(link, camera=replace(camera, floor=None))
        repeated += _combine(tracks, view, link)
    items = [floor.locate(t.item) if floor and t.contacts else t.item for t in tracks]
    features = visible = None
    if floor:
        features = recover_features(floor, reference, pairs)
        visible = project_visible(floor, reference, pairs, features)
        for record, (_, pair) in zip(cameras, pairs, strict=True):
            if delta := floor.displacement(pair):
                record["floor_delta"] = delta
        aspect = round(float(floor.aspect), 3)
    if len(transforms) > 1:
        # A tentative ledge must never alter the dimensions or move detected chairs.
        bearings = [obj.x for obj in items if obj.kind != "counter_hint"]
        left = min(0., min(bearings, default=.025) - .025)
        right = max(1., max(bearings, default=.975) + .025)
        span = right - left
        # A registered side view revealing additional objects widens the
        # visible floor. Dampen that cue and leave calibrated dimensions alone.
        if aspect is None and base_aspect and span > 1.12:
            aspect = round(min(2.5, base_aspect * min(1.35, span ** .5)), 2)
        items = [replace(o, x=round((o.x-left)/span, 4), y=round(o.y, 4)) for o in items]
    merged = consolidate(spans, left, right)
    structure = Structure(surfaces, merged, decor=tuple(_align_decor(decor, merged, left, right)))
    result = Scene(items, count, _color(walls), _color(floors), aspect, structure=structure,
                   features=features, visible=visible)
    return Fusion(result, tuple(used), len(transforms), repeated, landmarks, tuple(cameras), floor is not None)
