"""Free-standing rugs visible on the floor of a rectangular photo draft."""

import cv2 as cv
import numpy as np
from edt_domain.geometry import door_frame, footprint_polygon
from edt_domain.schema import Floor, RectFootprint

from . import place_segmentation as labels
from .place_decor import Accent


def _floor_edges(part: np.ndarray, floor: np.ndarray, margin: int) -> bool:
    """Sample outside both silhouette edges, including sloping sides and rounded ends."""
    rows = np.flatnonzero(part.any(axis=1))
    left = part[rows].argmax(axis=1)
    right = part.shape[1] - 1 - part[rows, ::-1].argmax(axis=1)
    return (floor[rows, left - margin].mean() >= .4
            and floor[rows, right + margin].mean() >= .4)


def rug_accents(mask: np.ndarray, rgb: np.ndarray) -> list[Accent]:
    """Require visible flooring beyond all four sides, even in a partly furnished scene."""
    h, w = mask.shape
    floor = mask == labels.FLOOR
    textile = mask == labels.RUG
    if not textile.any() or floor.mean() < .045:
        return []
    _, regions, stats, _ = cv.connectedComponentsWithStats(textile.astype(np.uint8))
    result = []
    floor_pixels = floor.sum()
    dx, dy = max(1, w // 70), max(1, h // 70)
    for i, (x, y, width, height, pixels) in enumerate(stats[1:], 1):
        # Exclude specks, floor finishes, runners along a wall and cropped swatches.
        fraction = pixels / (w * h)
        if (not .012 <= fraction <= .21 or pixels > floor_pixels
                or pixels < .52 * width * height or not .12 <= width/w <= .73
                or not .045 <= height/h <= .42 or y < .39*h or y + height/2 < .56*h
                or x < dx or x + width + dx > w or y + height + dy > h):
            continue
        part = regions == i
        if not (_floor_edges(part, floor, dx) and _floor_edges(part.T, floor.T, dy)):
            continue
        color = "#" + "".join(f"{round(c):02x}" for c in np.median(rgb[part], axis=0))
        bounds = (x/w, y/h, (x+width)/w, (y+height)/h)
        result.append(Accent("woven_rug", float((x+width/2)/w), float((y+height/2)/h),
                             color, float(fraction), bounds=bounds))
    return result


def rug_placement(floor: Floor, cue: Accent) -> tuple[RectFootprint, float, float] | None:
    """Use the same visible-floor contact coordinates as photo furniture."""
    if not cue.bounds or len(floor.spaces) != 1 or floor.spaces[0].is_outdoor:
        return None
    room = floor.spaces[0]
    left, top, right, bottom = cue.bounds
    if not (0 <= left < right <= 1 and .35 <= top < bottom <= 1):
        return None
    w, d = room.boundary[2]
    # The lower edge projects closer to the entrance. Compress its apparent
    # width more than a distant rug's, and cap sizes in large halls.
    near = min(1., (1 - bottom) * 1.8)
    far = min(1., (1 - top) * 1.8)
    distance = (near + far) / 2
    x = .5 + (w - 1) * (left + right) / 2
    y = 1.35 + (d - 2.55) * distance
    width = min(3.6, (w - 1) * (right - left) * (.58 + .42 * distance))
    depth = min(3., (d - 2.55) * (far - near))
    if min(width, depth) < .45 or max(width, depth) > 3.5 * min(width, depth):
        return None
    fp = RectFootprint(shape="rect", center=(round(x, 3), round(y, 3)),
                       size=(round(width, 2), round(depth, 2)))
    shape = footprint_polygon(fp)
    # Leave the entrance and initial walking position clear. The textile itself
    # is thin and nonblocking, so the remaining aisle can still pass over it.
    for door in floor.openings:
        if door.kind == "door":
            frame = door_frame(room.boundary, door)
            if not frame or shape.distance(frame.strip(-1., 0.)) < .75:
                return None
    return fp, 0., .018
