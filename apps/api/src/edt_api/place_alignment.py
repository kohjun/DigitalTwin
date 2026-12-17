"""Orient a single imported floor before selecting local landing coordinates."""
from typing import Annotated, Literal

from edt_domain.schema import Floor
from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field

from .place_reconstruction import Snapshot
from .places import PlacePreview, PlaceSketch

Number = Annotated[float, Field(strict=True, ge=-10000, le=10000)]
Point = tuple[Number, Number]
Ring = Annotated[list[Point], Field(min_length=3, max_length=4096)]


class Alignment(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    sketch: PlaceSketch
    # Client reference points are only used to score the four orientations.
    # They never become part of the persisted geometry.
    reference: list[Ring] = Field(min_length=1, max_length=128)
    turn: Literal[0, 90, 180, 270] | None = None
    scale: float = Field(default=1, ge=.5, le=2, strict=True)


class AlignedPreview(BaseModel):
    preview: PlacePreview
    turn: int
    scale: float


def _quarter(p, turn):
    x, y = p
    return ((x, y), (-y, x), (-x, -y), (y, -x))[turn // 90]


def _bounds(points):
    x, y = zip(*points, strict=True)
    return min(x), min(y), max(x)-min(x), max(y)-min(y)


def _indoor(floor: Floor):
    return [s.boundary for s in floor.spaces if not s.is_outdoor] or [s.boundary for s in floor.spaces]


def _signature(rings):
    # A small occupancy grid captures concavities without matching room labels.
    x, y, w, d = _bounds([p for ring in rings for p in ring])
    if min(w, d) < .01:
        raise HTTPException(422, "기준 도면의 폭과 깊이를 확인해 주세요.")
    cells = set()
    for ring in rings:
        for j in range(16):
            v = y+(j+.5)*d/16
            crossings = sorted(a+(v-b)*(c-a)/(e-b) for (a, b), (c, e) in zip(ring, ring[1:]+ring[:1])
                               if (b > v) != (e > v))
            for left, right in zip(crossings[::2], crossings[1::2]):
                cells.update((i, j) for i in range(16) if left <= x+(i+.5)*w/16 <= right)
    return w, d, cells


def orientation(snapshot: Snapshot, reference):
    w, d, cells = _signature(reference)
    rings = _indoor(snapshot.geometry.floors[0])

    def loss(turn):
        a, b, grid = _signature([[_quarter(p, turn) for p in r] for r in rings])
        mismatch = len(grid ^ cells)/256
        return mismatch+abs(a-w)/max(a, w)+abs(b-d)/max(b, d)

    # Dimensions are already in metres. A real setback on a measured floor
    # must not be stretched to match another floor's outline.
    turn = min((0, 90, 180, 270), key=loss)
    return turn if loss(0)-loss(turn) > .035 else 0


def transform_level(source: Snapshot, turn: int, scale: float) -> Snapshot:
    if not turn and scale == 1:
        return source
    out = source.model_copy(deep=True)
    floor, doc, evidence = out.geometry.floors[0], out.doc, out.evidence
    if (len(out.geometry.floors) != 1 or out.geometry.vertical_links or any(o.service for o in doc.objects)
            or any(z.survey for z in floor.floor_zones)):
        raise HTTPException(422, "측량이나 운영 정보가 연결된 도면은 개별 조정할 수 없습니다.")
    x0, y0, w, d = _bounds([_quarter(p, turn) for r in _indoor(floor) for p in r])
    width, depth = round(w*scale, 5), round(d*scale, 5)
    if not (4 <= width <= 80 and 4 <= depth <= 80):
        raise HTTPException(422, "보정 후 가로와 세로는 각각 4~80m여야 합니다.")

    def point(p):
        x, y = _quarter(p, turn)
        return round((x-x0)*scale, 6), round((y-y0)*scale, 6)

    def ring(points):
        return [point(p) for p in points]

    def heading(a):
        return (a+turn+180) % 360-180

    # Domain documents are immutable. Revalidate the transformed document
    # as a whole before giving it a new private handle.
    data = out.model_dump()
    level, layout = data["geometry"]["floors"][0], data["doc"]
    level.pop("cad_reference", None)
    for zone in [*level["spaces"], *level["floor_zones"], *level["no_go_zones"]]:
        zone["boundary"] = ring(zone["boundary"])
        if slope := zone.get("slope"):
            slope["heading_deg"] = heading(slope["heading_deg"])
    # Vertex order is unchanged, so the indices of door edges stay valid.
    for opening in level["openings"]:
        opening["offset_m"] *= scale
        opening["width_m"] *= scale
    for item in [*level["columns"], *level["fixed_objects"], *level["overhead_obstructions"], *layout["objects"]]:
        f = item["footprint"]
        if f["shape"] == "polygon":
            f["points"] = ring(f["points"])
        else:
            f["center"] = point(f["center"])
            if f["shape"] == "rect":
                f["rotation_deg"] = heading(f["rotation_deg"])
                f["size"] = tuple(a*scale for a in f["size"])
            else:
                f["radius_m"] *= scale
    for asset in level["safety_assets"]:
        asset["position"] = point(asset["position"])
    for zone in layout["zones"]:
        zone["polygon"] = ring(zone["polygon"])
    for person in layout["staff"]:
        person["position"] = point(person["position"])
        if person.get("zone"):
            person["zone"] = ring(person["zone"])
    for stop in layout["tour"]:
        stop["pos"], stop["heading_deg"] = point(stop["pos"]), heading(stop["heading_deg"])
    for path in layout.get("aisle_paths", []):
        path["points"] = ring(path["points"])
    for line in layout.get("sightlines", []):
        for end in (line["observer"], line["target"]):
            end["offset_m"] = tuple(v*scale for v in _quarter(end["offset_m"], turn))
    e = data["evidence"]
    if evidence.stair_candidates:
        e["stair_candidates"] = [(*point((x, y)), w*scale, d*scale, (angle+turn) % 180)
                                 for x, y, w, d, angle in evidence.stair_candidates]
    if evidence.coverage:
        e["coverage"]["unseen"] = [ring(r) for r in evidence.coverage.unseen]
    if scale != 1:
        e["measured_width_m"] = e["measured_depth_m"] = None
    elif turn in (90, 270):
        e["measured_width_m"], e["measured_depth_m"] = evidence.measured_depth_m, evidence.measured_width_m
    e["room_width_m"], e["room_depth_m"] = width, depth
    data["place"].update(width_m=width, depth_m=depth)
    return Snapshot.model_validate(data)
