"""Attach a supported pair of drapes to one fitted window, or a light to clear wall."""
from collections.abc import Sequence
from typing import TYPE_CHECKING

import cv2 as cv
import numpy as np
from edt_domain.schema import Floor, RectFootprint

from . import place_segmentation as labels
from .place_decor import Accent

if TYPE_CHECKING:
    from .place_structure import Span


def _panel(strip: np.ndarray, rgb: np.ndarray):
    # Columns run outwards from the glass. Require a continuous vertical
    # flank near the frame, not just a curtain label somewhere in the crop.
    cloth = strip == labels.CURTAIN
    widths = cloth.sum(axis=1)
    near = cloth[:, :max(1, strip.shape[1]//4)].any(axis=1)
    if (near & (widths >= max(2, strip.shape[1]*.13))).mean() < .7:
        return None
    color = np.median(rgb[cloth], axis=0)
    # A rigid, brown strip is commonly a wooden pier. Only accept a warm
    # brown panel if its silhouette actually gathers towards the waist.
    r, g, b = color
    if r > g > b and r-b > 38 and np.percentile(widths, 85) < 1.25*np.percentile(widths, 15):
        return None
    return color, int(cloth.sum())


def _curtains(mask: np.ndarray, rgb: np.ndarray, spans: Sequence["Span"]):
    h, w = mask.shape
    for span in spans:
        if span.kind != "window":
            continue
        l, t, r, b = span.bounds
        left, right = round(l*w), round(r*w)
        top, bottom = round(t*h), round(b*h)
        band = round(min(.15*w, (right-left)*.55))
        if bottom-top < .18*h or band < 4 or min(left, w-right) < .02*w:
            continue
        if (mask[top:bottom, left:right] == labels.WINDOW).mean() < .24:
            continue
        a, z = max(0, left-band), min(w, right+band)
        first = _panel(mask[top:bottom, a:left][:, ::-1], rgb[top:bottom, a:left][:, ::-1])
        second = _panel(mask[top:bottom, right:z], rgb[top:bottom, right:z])
        if not first or not second:
            continue
        if np.max(np.abs(first[0]-second[0])) > 65 or not .25 < first[1]/second[1] < 4:
            continue
        color = "#" + "".join(f"{round(c):02x}" for c in (first[0]+second[0])/2)
        yield Accent("linen_curtain", (l+r)/2, (t+b)/2, color, (first[1]+second[1])/(h*w),
                     bounds=span.bounds, window_edge=span.edge)


def _sconces(mask: np.ndarray, rgb: np.ndarray):
    h, w = mask.shape
    binary = (mask == labels.LAMP) | (mask == labels.LIGHT)
    _, regions, stats, _ = cv.connectedComponentsWithStats(binary.astype(np.uint8))
    for i, (x, y, width, height, pixels) in enumerate(stats[1:], 1):
        cx, cy = (x+width/2)/w, (y+height/2)/h
        if not (.2 < cx < .8 and .24 < cy < .54 and .04 < height/h < .16
                and .25 < width/height < .95 and .00065 < pixels/(w*h) < .009):
            continue
        # Wall on all four sides rules out hanging fixtures, desk lamps
        # and the edges of windows. Use the same overhead band as pendants.
        top, bottom = max(0, y-h//12), y+height
        left, right = max(0, x-w//24), x+width
        bands = (mask[top:y, x:right], mask[bottom:bottom+h//24, x:right],
                 mask[y:bottom, left:x], mask[y:bottom, right:right+w//24])
        if any(not band.size or (band == labels.WALL).mean() < .7 for band in bands):
            continue
        fixture = rgb[y:bottom, x:right][regions[y:bottom, x:right] == i]
        surrounding = rgb[top:y, x:right][bands[0] == labels.WALL]
        if np.percentile(fixture.mean(axis=1), 85) < max(165, surrounding.mean()+24):
            continue
        color = "#" + "".join(f"{round(c):02x}" for c in np.median(fixture, axis=0))
        yield Accent("wall_sconce", float(cx), float(cy), color, float(pixels/(w*h)))


def wall_accents(mask: np.ndarray, rgb: np.ndarray, spans: Sequence["Span"]) -> list[Accent]:
    return [*_curtains(mask, rgb, spans), *_sconces(mask, rgb)]


def wall_placement(floor: Floor, cue: Accent) -> tuple[RectFootprint, float, float] | None:
    from .place_structure import opening_offset

    room = floor.spaces[0]
    w, d = room.boundary[2]
    ceiling = min(room.ceiling_m, room.clear_height_m or room.ceiling_m)
    openings = [o for o in floor.openings if o.space_id == room.id]
    attached = None
    if cue.preset == "linen_curtain" and cue.window_edge in (1, 2, 3) and cue.bounds:
        edge = cue.window_edge
        length = w if edge == 2 else d
        middle = (cue.bounds[0]+cue.bounds[2])/2
        matches = [o for o in openings if o.edge_index == edge and o.kind == "window" and o.photo_candidate
                   and not o.passable and o.offset_m == opening_offset(length, edge, middle, o.width_m)]
        if len(matches) != 1:
            return None
        attached = matches[0]
        along = attached.offset_m+attached.width_m/2
        width, depth = round(attached.width_m+.2, 2), .16
        head = (attached.sill_m or 0.)+attached.height_m
        base = .08
        height = min(ceiling-.06, head+.12)-base
        if height+base < head or height < 1.2:
            return None
    elif cue.preset == "wall_sconce":
        edge = 2
        along = w-(.5+(w-1)*cue.x)
        width, depth, height = .2, .17, .36
        base = min(ceiling-height-.12, max(1.4, ceiling*(1-cue.y)-height/2))
        if base < 1.4:
            return None
    else:
        return None
    if any(o is not attached and o.edge_index == edge
           and o.offset_m-width/2-.06 < along < o.offset_m+o.width_m+width/2+.06 for o in openings):
        return None
    inset = depth/2+.015
    x, y, angle = {1: (w-inset, along, 270), 2: (w-along, d-inset, 0), 3: (inset, d-along, 90)}[edge]
    fp = RectFootprint(shape="rect", center=(round(x, 3), round(y, 3)), size=(width, depth), rotation_deg=angle)
    return fp, round(base, 3), round(height, 3)
