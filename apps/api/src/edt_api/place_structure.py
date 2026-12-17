"""Estimate visible wall openings. Never infer a connection or a second room."""

from dataclasses import dataclass, field, replace
from typing import Literal

import cv2 as cv
import numpy as np
from edt_domain.schema import Opening, Space
from PIL import Image

from . import place_segmentation as labels
from .place_decor import Accent, accents


@dataclass(frozen=True)
class Span:
    kind: Literal["window", "door"]
    bounds: tuple[float, float, float, float]  # normalized image coordinates
    edge: int  # looking in from the estimated entrance: right 1, rear 2, left 3
    aspect: float
    height: float  # proportions of local visible wall height
    sill: float
    support: float
    views: int = 1


@dataclass(frozen=True)
class Structure:
    views: int = 0
    spans: tuple[Span, ...] = ()
    wall_color: str | None = None
    floor_color: str | None = None
    decor: tuple[Accent, ...] = ()
    # Keep the semantic support in memory only until multi-view fitting ends.
    labels: np.ndarray | None = field(default=None, repr=False, compare=False)


def _surface_color(rgb, mask):
    if mask.mean() < .025:
        return None
    return "#" + "".join(f"{round(c):02x}" for c in np.median(rgb[mask], axis=0))


def _limit(mask, left, right, *, bottom):
    # Look for the closest ceiling or floor edge across the opening. Occlusion
    # by tables may hide the entire local band, so try the whole frame second.
    h, w = mask.shape
    for region in (mask[:, max(0, left-w//20):right+w//20], mask):
        columns = region[:, region.any(axis=0)]
        if columns.shape[1] >= w * .05:
            if bottom:
                return float(np.median(h - columns[::-1].argmax(axis=0)) / h)
            return float(np.percentile(columns.argmax(axis=0), 20) / h)
    return None


def _parts(mask, label, aspect, depth):
    h, w = mask.shape
    door = label == labels.DOOR
    binary = (mask == label).astype(np.uint8)
    kernel = np.ones((max(1, h//70), max(1, w//60)), np.uint8)
    _, regions, stats, _ = cv.connectedComponentsWithStats(cv.morphologyEx(binary, cv.MORPH_CLOSE, kernel))
    for i, (x, y, width, height, area) in enumerate(stats[1:], 1):
        if area < w*h*.007 or width < w*.05 or height < h*.11 or area < .38*width*height:
            continue
        l, t, r, b = x/w, y/h, (x+width)/w, (y+height)/h
        if r-l > .88 or t > .58 or b < .26 or b-t > .9:
            continue
        wall_top = _limit(mask == labels.CEILING, x, x+width, bottom=True)
        floor = _limit(mask == labels.FLOOR, x, x+width, bottom=False)
        if floor is None and wall_top is None:
            continue
        if door:
            # Tables can obscure the threshold. Accept floor support elsewhere
            # along the same row, but not a base hanging well above the floor.
            if floor is not None and floor > b+.12:
                floor = _limit(mask == labels.FLOOR, 0, w, bottom=False)
            # A sign, cabinet or hanging rectangle does not establish a door.
            if (floor is None or abs(floor-b) > .12 or b < .45 or b-t < .23
                    or not .23 < (r-l)*aspect/(b-t) < .95 or l < .01 or r > .99):
                continue
        elif floor and floor > b and r-l > .15:
            # A rail or a countertop can split one glazed area. Extend down
            # only to other visible glass under it, never all the way by default.
            below = binary[y+height:round(floor*h), x:x+width]
            rows = np.flatnonzero(below.sum(axis=1) >= .12*width)
            if len(rows) > .03*h and rows[0] < .14*h:
                b += (rows[-1]+1)/h
        ratio = (r-l) * aspect / (b-t)
        if ratio < .16 or ratio > 5:
            continue
        top = min(t, wall_top if wall_top is not None else max(0., t-.1))
        base = max(b, floor if floor is not None else min(1., b+.15))
        if base-top < .18 or (b-t)/(base-top) < .19:
            continue
        # A sloping lintel or a depth gradient approaching the camera at the
        # edge supports a side wall. Do not treat every off-centre door as side-on.
        part = regions[y:y+height, x:x+width] == i
        heads = part.argmax(axis=0)[part.any(axis=0)]
        third = max(1, len(heads)//3)
        rise = (np.median(heads[:third]) - np.median(heads[-third:])) / h
        gradient = 0.
        if depth is not None:
            dh, dw = depth.shape
            strip = depth[int(t*dh):max(int(t*dh)+1, round(b*dh)), int(l*dw):round(r*dw)]
            n = max(1, strip.shape[1]//3)
            gradient = float(np.median(strip[:, -n:]) - np.median(strip[:, :n]))
        edge = 2
        if r > .78 and l > .48 and (rise > .03 or gradient > .1 or r > .985):
            edge = 1
        if l < .22 and r < .52 and (rise < -.03 or gradient < -.1 or l < .015):
            edge = 3
        yield Span("door" if door else "window", (l, t, r, b), edge, float(ratio),
                   float((b-t)/(base-top)), float((base-b)/(base-top)), float(area/(w*h)))


def observe(image: Image.Image, depth: np.ndarray | None) -> Structure:
    mask = labels.segment(image)
    if mask is None:
        return Structure()
    wall, floor = mask == labels.WALL, mask == labels.FLOOR
    if wall.mean() < .025 or (floor.mean() < .015 and (mask == labels.CEILING).mean() < .025):
        return Structure()
    rgb = np.asarray(image.resize(mask.shape[::-1]))
    spans = [part for label in (labels.WINDOW, labels.DOOR)
             for part in _parts(mask, label, image.width/image.height, depth)]
    # Nearby panes with a common sloping lintel may be separated by a pier.
    for side in spans:
        if side.kind != "window" or side.edge == 2:
            continue
        l, t, r, _ = side.bounds
        for i, other in enumerate(spans):
            a, u, c, _ = other.bounds
            gap = l-c if side.edge == 1 else a-r
            if (other.kind == "window" and other.edge == 2 and 0 < gap < .2
                    and .03 < u-t < .17 and abs((a+c)/2-.5) < .2):
                spans[i] = replace(other, edge=side.edge)
    return Structure(1, tuple(spans), _surface_color(rgb, wall), _surface_color(rgb, floor),
                     accents(mask, rgb, spans), mask)


def same_region(first, second) -> bool:
    """Use the same overlap limits for panes and their associated curtains."""
    l, t, r, b = first
    a, c, u, v = second
    return (min(r, u)-max(l, a) >= .5*min(r-l, u-a)
            and min(b, v)-max(t, c) >= .4*min(b-t, v-c))


def consolidate(frames: list[list[Span]], left: float, right: float) -> tuple[Span, ...]:
    """Associate projected regions once per view, keeping the clearest extent."""
    groups: list[Span] = []
    for spans in frames:
        previous = len(groups)
        seen = set()
        for part in sorted(spans, key=lambda p: -p.support):
            for i, old in enumerate(groups[:previous]):
                if not same_region(part.bounds, old.bounds):
                    continue
                if i not in seen and old.kind == part.kind:
                    clearer = part if part.support > old.support else old
                    groups[i] = replace(clearer, views=old.views+1)
                    seen.add(i)
                break
            else:
                groups.append(part)
    result = []
    for span in sorted(groups, key=lambda p: (-p.views, -p.support)):
        l, t, r, b = span.bounds
        a, u = (max(l, left)-left)/(right-left), (min(r, right)-left)/(right-left)
        if u-a > .025:
            result.append(replace(span, bounds=(a, t, u, b)))
    return tuple(result)


def opening_offset(length: float, edge: int, middle: float, width: float) -> float:
    """Image bearing along the draft's CCW wall, with 15 cm of corner clearance."""
    along = 1-middle if edge == 2 else (1-middle)/.6 if edge == 1 else 1-middle/.6
    return round(max(.15, min(length-width-.15, length*along-width/2)), 2)


def fit(room: Space, spans: tuple[Span, ...]) -> list[tuple[Opening, int]]:
    """Map estimates into the CCW rectangular draft, clear of corners and one another."""
    placed = []
    for part in spans:
        edge = part.edge
        length = room.boundary[1][0] if edge == 2 else room.boundary[2][1]
        l, _, r, _ = part.bounds
        middle = (l+r)/2
        ceiling = room.ceiling_m
        if part.kind == "door":
            sill = 0.
            height = min(2.45, max(1.9, ceiling*part.height))
            width = min(1.9, max(.7, height*part.aspect))
        else:
            sill = min(ceiling*.55, max(.12, ceiling*part.sill))
            height = min(ceiling-sill-.12, max(.5, ceiling*part.height))
            apparent = height*part.aspect * (1.35 if edge != 2 else 1.)
            width = min(length*.75, max(.45, min(apparent, length*(r-l)*1.8)))
        width = round(width, 2)
        offset = opening_offset(length, edge, middle, width)
        if any(o.edge_index == edge and o.offset_m < offset+width+.1
               and o.offset_m+o.width_m+.1 > offset for o, _ in placed):
            continue
        opening = Opening(id=f"photo-{part.kind}-{len(placed)+1}", space_id=room.id,
                          kind=part.kind, edge_index=edge, width_m=width, offset_m=offset,
                          height_m=round(height, 2), sill_m=round(sill, 2),
                          source="estimated", passable=False, photo_candidate=True)
        placed.append((opening, part.views))
        if len(placed) == 12:
            break
    return placed
