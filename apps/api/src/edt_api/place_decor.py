"""Conservative suggestions for decor in a furnished indoor photo draft."""
from dataclasses import dataclass

import cv2 as cv
import numpy as np
from edt_domain.geometry import footprint_polygon
from edt_domain.schema import Floor, LayoutDoc, LayoutObject, RectFootprint

from . import place_segmentation as labels
from .place_drafts import DecorPreset

_LABELS = {"pendant_lamp": "펜던트 조명", "framed_art": "액자", "linen_curtain": "리넨 양쪽 커튼",
           "wall_sconce": "벽걸이 조명", "woven_rug": "직조 러그"}


@dataclass(frozen=True)
class Accent:
    preset: DecorPreset
    x: float
    y: float
    color: str
    area: float
    bounds: tuple[float, float, float, float] | None = None
    window_edge: int | None = None


def accents(mask: np.ndarray, rgb: np.ndarray, spans=()) -> tuple[Accent, ...]:
    from .place_rugs import rug_accents
    from .place_wall_decor import wall_accents

    h, w = mask.shape
    result = [*wall_accents(mask, rgb, spans), *rug_accents(mask, rgb)]
    # Generic bright areas, signage and curtain-like columns are too ambiguous.
    # A hanging fixture should have ceiling support above it. A picture needs
    # surrounding wall pixels and enough area to distinguish it from a label.
    for picture in (False, True):
        binary = mask == labels.PICTURE if picture else (mask == labels.LAMP) | (mask == labels.CHANDELIER)
        _, regions, stats, _ = cv.connectedComponentsWithStats(binary.astype(np.uint8))
        for i, (x, y, width, height, pixels) in enumerate(stats[1:], 1):
            fraction = pixels / (w*h)
            if fraction < (.012 if picture else .00055) or pixels < .24 * width * height:
                continue
            cx, cy = (x+width/2)/w, (y+height/2)/h
            if picture:
                if not (.18 < cx < .82 and .2 < cy < .65 and .42 < width/height < 1.65):
                    continue
                margin = mask[max(0, y-h//16):y+height+h//16, max(0, x-w//16):x+width+w//16]
                if (margin == labels.WALL).mean() < .2:
                    continue
            else:
                if cy > .36 or y < 2 or width/w > .23 or height/h > .24:
                    continue
                above = mask[max(0, y-h//12):y, x:x+width]
                if (above == labels.CEILING).mean() < .45:
                    continue
            color = "#" + "".join(f"{round(n):02x}" for n in np.median(rgb[regions == i], axis=0))
            result.append(Accent("framed_art" if picture else "pendant_lamp",
                                 float(cx), float(cy), color, float(fraction)))
    return tuple(sorted(result, key=lambda a: -a.area)[:16])


def decorate(floor: Floor, doc: LayoutDoc, cues: tuple[Accent, ...]) -> list[LayoutObject]:
    from .place_rugs import rug_placement
    from .place_wall_decor import wall_placement

    if not cues or len(floor.spaces) != 1 or floor.spaces[0].is_outdoor:
        return []
    room = floor.spaces[0]
    w, d = room.boundary[2]
    ceiling = min(room.ceiling_m, room.clear_height_m or room.ceiling_m)
    occupied = [(footprint_polygon(o.footprint), o.mount_offset_m, o.mount_offset_m + o.height_m,
                 o.model_preset == "woven_rug") for o in doc.objects]
    result = []
    for cue in sorted(cues, key=lambda c: -c.area):
        x = .5 + (w-1)*cue.x
        if cue.preset in ("linen_curtain", "wall_sconce", "woven_rug"):
            placement = rug_placement(floor, cue) if cue.preset == "woven_rug" else wall_placement(floor, cue)
            if placement is None:
                continue
            fp, base, height = placement
            x, y = fp.center
        elif cue.preset == "framed_art":
            if any(o.edge_index == 2 and o.offset_m-.5 < w-x < o.offset_m+o.width_m+.5 for o in floor.openings):
                continue
            width, depth, height = .78, .055, .98
            y, base = d-.05, min(ceiling-height-.15, max(.9, ceiling*(1-cue.y)-height/2))
            fp = RectFootprint(shape="rect", center=(round(x, 3), round(y, 3)), size=(width, depth))
        else:
            width, depth, height = .38, .38, min(.78, ceiling-2.1)
            if height < .34:
                continue
            # Looking from the entrance, fixtures nearer the horizon are
            # farther away. Do not place a fixture in the entrance apron.
            y, base = 1.5+(d-2.15)*min(1., cue.y/.36), ceiling-height
            fp = RectFootprint(shape="rect", center=(round(x, 3), round(y, 3)), size=(width, depth))
        if base < 0:
            continue
        shape = footprint_polygon(fp)
        rug = cue.preset == "woven_rug"
        # Same rule as compiler._check_layout: a thin floor rug can underlay
        # ground-level furniture, but never another rug or a raised item.
        if any(base < high and base+height > low and shape.distance(other) < .08
               for other, low, high, textile in occupied if not (base == low == 0 and rug != textile)):
            continue
        if any(o.model_preset == cue.preset and abs(o.footprint.center[0]-x) < .65
               and abs(o.footprint.center[1]-y) < 1.25 for o in result):
            continue
        occupied.append((shape, base, base+height, rug))
        label = _LABELS[cue.preset]
        result.append(LayoutObject(id=f"decor_{cue.preset}_{len(result)}", type="prop", label=f"{label} · 추정",
                                   model_preset=cue.preset, footprint=fp, color=cue.color, blocks_walking=False,
                                   height_m=round(height, 3), mount_offset_m=round(base, 3)))
        if len(result) == 6:
            break
    return result
