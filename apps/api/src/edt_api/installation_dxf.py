"""Editable installation sheet in local millimetres or the imported DXF coordinate frame."""

import io
import math
import re
from urllib.parse import quote

import ezdxf
from edt_domain.geometry import door_frame, footprint_polygon, polygon_parts
from edt_domain.layout_report import LayoutReport
from edt_domain.mesh import wall_sections
from edt_domain.schema import Floor, LayoutDoc
from ezdxf import units
from fastapi import HTTPException
from fastapi.responses import Response
from shapely.geometry import Polygon

from .brand import SITE_NAME
from .floorplan import UNIT_TO_M

CAD_SYMBOL = {1: "in", 2: "ft", 4: "mm", 5: "cm", 6: "m"}


def clean_text(value):
    return " ".join(re.sub(r"[\x00-\x1f\x7f]", " ", value).split())


def installation_dxf(floor: Floor, layout: LayoutDoc, report: LayoutReport, name: str, revision: int,
                     *, source_coordinates: bool = False) -> Response:
    ref = floor.cad_reference if source_coordinates else None
    if source_coordinates and ref is None:
        raise HTTPException(422, "이 도면에는 원본 CAD 좌표와 단위가 기록되지 않았습니다")
    unit = ref.unit_code if ref else units.MM
    factor = 1 / UNIT_TO_M[unit]
    origin = ref.origin if ref else (0, 0)

    def point_xy(point):
        return origin[0] + point[0] * factor, origin[1] + point[1] * factor

    doc = ezdxf.new("R2010", units=unit)
    model = doc.modelspace()
    layers = {"INDOOR": 8, "OUTDOOR": 3, "WALL": 7, "SURFACE": 92, "FIXED": 8, "FURNITURE": 5,
              "DOOR-OPEN": 3, "DOOR-CLOSED": 1, "DOOR-SWING": 8, "WINDOW": 4,
              "AISLE": 4, "DIMENSIONS": 2, "LABELS": 7}
    for layer, color in layers.items():
        doc.layers.new(layer, dxfattribs={"color": color})
    for layer, rgb in {"FURNITURE": (174, 132, 75), "OUTDOOR": (98, 147, 105),
                       "SURFACE": (116, 145, 103), "AISLE": (66, 157, 174)}.items():
        doc.layers.get(layer).rgb = rgb
    doc.layers.get("INDOOR").off()  # Construction outline crosses door openings.
    doc.styles.new("GROUNDPLAN", dxfattribs={"font": "malgun.ttf"})
    style = "GROUNDPLAN-" + CAD_SYMBOL[unit].upper()
    doc.dimstyles.new(style, dxfattribs={"dimtxt": .09 * factor, "dimasz": .055 * factor, "dimgap": .02 * factor,
                      "dimexe": .035 * factor, "dimexo": .015 * factor, "dimdec": 1 if unit == units.MM else 4,
                      "dimdsep": 46, "dimlfac": 1})

    def line(points, layer, *, closed=False):
        return model.add_lwpolyline([point_xy(p) for p in points], close=closed, dxfattribs={"layer": layer})

    def label(point, text, height_m=.09):
        model.add_text(clean_text(text), dxfattribs={"height": height_m * factor, "layer": "LABELS",
                       "style": "GROUNDPLAN", "insert": point_xy(point)})

    def footprint(fp, layer, title):
        if fp.shape == "circle":
            model.add_circle(point_xy(fp.center), fp.radius_m * factor, dxfattribs={"layer": layer})
            center = fp.center
        else:
            polygon = footprint_polygon(fp)
            line(polygon.exterior.coords[:-1], layer, closed=True)
            center = polygon.representative_point().coords[0]
        label(center, title)

    def dimension(start, end):
        if start is None or end is None:
            return
        if math.dist(start, end) < 1e-7:
            label(start, "0 " + CAD_SYMBOL[unit])
            return
        model.add_aligned_dim(point_xy(start), point_xy(end), distance=.1 * factor, dimstyle=style,
                              dxfattribs={"layer": "DIMENSIONS"}).render()

    boundaries = {space.id: space.boundary for space in floor.spaces}
    spaces = {key: Polygon(boundary) for key, boundary in boundaries.items()}
    for kind, _, section, low, high in wall_sections(floor, spaces):
        if kind == "walls" and low <= 1.2 < high:
            for polygon in polygon_parts(section):
                for ring in (polygon.exterior, *polygon.interiors):
                    line(ring.coords[:-1], "WALL", closed=True)
    for space in floor.spaces:
        line(space.boundary, "OUTDOOR" if space.is_outdoor else "INDOOR", closed=True)
        label(spaces[space.id].representative_point().coords[0], space.name, .15)
    for zone in floor.floor_zones:
        line(zone.boundary, "SURFACE", closed=True)
    states = {state.opening_id: state for state in layout.door_states}
    for opening in floor.openings:
        frame = door_frame(boundaries.get(opening.space_id, []), opening)
        if frame:
            layer = "WINDOW" if opening.kind == "window" else (
                "DOOR-OPEN" if opening.allows_passage(states.get(opening.id)) else "DOOR-CLOSED")
            model.add_line(point_xy(frame.start), point_xy(frame.end), dxfattribs={"layer": layer})
    for swing in report.door_sweeps or []:
        for leaf in swing.leaves:
            x, y = leaf.hinge
            angles = [math.degrees(math.atan2(tip[1] - y, tip[0] - x)) for tip in (leaf.closed_tip, leaf.open_tip)]
            start, end = angles
            if (end - start) % 360 > 180:
                start, end = end, start
            model.add_arc(point_xy(leaf.hinge), math.dist(leaf.hinge, leaf.closed_tip) * factor,
                          start, end, dxfattribs={"layer": "DOOR-SWING"})
            model.add_line(point_xy(leaf.hinge), point_xy(leaf.open_tip), dxfattribs={"layer": "DOOR-SWING"})
    for column in floor.columns:
        footprint(column.footprint, "FIXED", f"기둥 [{column.id}]")
    for fixture in floor.fixed_objects:
        footprint(fixture.footprint, "FIXED", f"{fixture.kind} [{fixture.id}]")
    for obj in layout.objects:
        footprint(obj.footprint, "FURNITURE", f"{obj.label} [{obj.id}]")
    for path in layout.aisle_paths:
        line(path.points, "AISLE")
        label(path.points[0], path.label)
    for clearance in report.dimensions:
        dimension(clearance.start, clearance.end)
    for aisle in report.aisle_paths:
        if aisle.status == "measured":
            dimension(aisle.left, aisle.right)
        elif aisle.status == "blocked" and aisle.at:
            label(aisle.at, "통로 차단")

    points = [p for boundary in boundaries.values() for p in boundary]
    left = min((p[0] for p in points), default=0)
    top = max((p[1] for p in points), default=0)
    coordinates = "원본 CAD · " if ref else ""
    label((left, top + 0.4), f"{name}  /  {floor.name}  /  r{revision}  /  {coordinates}{CAD_SYMBOL[unit]}", .18)
    if points:
        right = max(p[0] for p in points)
        bottom = min(p[1] for p in points)
        doc.set_modelspace_vport(height=factor * max(top - bottom + 2, right - left + 2),
                                 center=point_xy(((left + right) / 2, (top + bottom) / 2)))
    data = io.StringIO()
    doc.write(data)
    filename = re.sub(r'[<>:"/\\|?*]', "-", clean_text(f"{floor.name}-{name}"))[:100]
    suffix = f"-WCS-{CAD_SYMBOL[unit]}" if ref else ""
    disposition = f"attachment; filename=\"{SITE_NAME}{suffix}-r{revision}.dxf\"; filename*=UTF-8''{quote(f'{filename}{suffix}-r{revision}.dxf', safe='')}"
    return Response(data.getvalue().encode("utf-8"), media_type="application/dxf", headers={
        "Content-Disposition": disposition, "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer",
        "X-Robots-Tag": "noindex",
    })
