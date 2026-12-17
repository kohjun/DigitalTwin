"""Local Joinus bundle adapter. Raw scans and Blender files never leave the workstation."""

import json
import math
import uuid
from datetime import UTC, date, datetime, time

from edt_domain.compiler import compile_space
from edt_domain.geometry import footprint_polygon
from edt_domain.layout_report import validate_layout
from edt_domain.mesh import build_glb
from edt_domain.quality import Confirmations, EditorState, MeasurementInput, assess, resolve_target
from edt_domain.schema import (
    Arrival,
    Bin,
    DemandPlan,
    Departure,
    FixedDist,
    Itinerary,
    LayoutDoc,
    LayoutObject,
    NormalDist,
    Opening,
    PolygonFootprint,
    Profile,
    QueueSpec,
    RectFootprint,
    ServersService,
    Shift,
    StaffAssignment,
    TimeWindow,
    TriangularDist,
    VenueGeometry,
)
from edt_domain.walkthrough import geometry_digest
from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, model_validator
from shapely.geometry import Point, Polygon
from shapely.ops import unary_union
from sqlalchemy import select

from . import simulations
from .event_models import Event, Layout, LayoutRevision
from .models import DerivedArtifact, Measurement, Venue, VenueVersion
from .settings import REPO_ROOT
from .sim_models import DemandPlanRow, SimulationBatch
from .storage import workspace_key

ROOT = REPO_ROOT / "apps/web/public/walkthrough/joinus"
SOURCE = REPO_ROOT / "spikes/indoor_lookdev/output/venue.json"


class Conditions(BaseModel):
    model_config = ConfigDict(strict=True)
    guests: int = Field(ge=1, le=200)
    interval: int = Field(ge=1, le=10)
    seats: int = Field(ge=0, le=200)
    desks: int = Field(default=2, ge=1, le=3)
    bar: int = Field(default=2, ge=1, le=3)


class JoinusSave(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False, extra="forbid")
    layout_id: uuid.UUID | None = None
    revision: int = Field(default=0, ge=0, strict=True)
    design: dict | list
    event: Conditions

    @model_validator(mode="after")
    def check(self):
        if self.layout_id is None and self.revision:
            raise ValueError("새 프로젝트는 버전 0부터 시작합니다.")
        if self.event.seats > self.event.guests or len(json.dumps(self.design, allow_nan=False)) > 48000:
            raise ValueError("목표 좌석 또는 설계 용량을 확인하세요.")
        return self


class JoinusState(JoinusSave):
    batch_id: uuid.UUID | None = None
    notes: list[str]


def bundle_geometry(*, operational: bool = False):
    """Validate the local walk bundle without creating confirmations or measurements."""
    venue = VenueGeometry.model_validate_json(SOURCE.read_bytes())
    f = venue.floors[0]
    original = list(f.openings)
    f.openings[:] = [
        o.model_copy(update={"roles": ["emergency_exit", "exit"]}) if o.id == "op_1" else o
        for o in f.openings
    ]
    if geometry_digest(venue) != json.loads((ROOT / "bundle.json").read_text("utf8"))["geometry_digest"]:
        raise ValueError("조인어스 도면과 3D 버전이 다릅니다. 번들을 다시 확인하세요.")
    if not operational:
        # The legacy rehearsal assigns an extra exit for its scenario.
        f.openings[:] = original
    # The two survey regions share an open edge in the published collision mesh.
    rooms = {s.id: s for s in f.spaces}
    shared = Polygon(rooms["sp_3"].boundary).boundary.intersection(Polygon(rooms["sp_1"].boundary).boundary)
    collision = json.loads((ROOT / "collision.json").read_text("utf8"))
    walk = unary_union([Polygon(p["outer"], p.get("holes", [])) for p in collision["polygons"]])
    if abs(shared.length - 4.934) > 0.002 or not walk.buffer(0.002).covers(shared):
        raise ValueError("홀과 포커룸 연결 경계를 확인하세요.")
    f.openings.append(
        Opening(
            id="hall_link",
            kind="door",
            space_id="sp_3",
            edge_index=9,
            offset_m=0.013,
            width_m=4.933,
            height_m=2.1,
            connects_to="sp_1",
            source="drawing" if operational else "estimated",
            passable=True,
        )
    )
    return venue


def venue_source():
    venue = bundle_geometry(operational=True)
    f = venue.floors[0]
    refs = ["space/sp_1/edge/22", "space/sp_1/edge/2", "span/9.0,10.0,14.7,10.0"]
    refs += [f"space/{s.id}/ceiling" for s in f.spaces]
    refs += [f"opening/{o.id}/width" for o in f.openings if o.kind == "door" and o.passable]
    measures = [
        MeasurementInput(target_ref=r, measured_m=round(resolve_target(venue, r), 3), method="drawing")
        for r in refs
    ]
    editor = EditorState(confirmations=Confirmations(fixtures_reviewed=True, no_corridors=False))
    quality, _ = assess(venue, measures, editor)
    if quality.tier != "standard" or any(i.severity == "error" for i in compile_space(venue).issues):
        raise ValueError("조인어스 도면의 연결 상태와 치수 검증에 실패했습니다.")
    return venue, measures, editor, quality


def _overlap_depth(a, b):
    """Minimum separating translation of two rotated footprints, in metres."""
    x, y, angle, (width, depth) = a
    xx, yy, other, (w, d) = b
    dx, dy = x - xx, y - yy
    if math.hypot(dx, dy) >= (math.hypot(width, depth) + math.hypot(w, d)) / 2:
        return 0.0
    delta = math.radians(angle - other)
    c, s = abs(math.cos(delta)), abs(math.sin(delta))
    ax, bx = math.radians(angle), math.radians(other)
    return max(
        0.0,
        min(
            (width + w * c + d * s) / 2 - abs(dx * math.cos(ax) + dy * math.sin(ax)),
            (depth + w * s + d * c) / 2 - abs(dy * math.cos(ax) - dx * math.sin(ax)),
            (w + width * c + depth * s) / 2 - abs(dx * math.cos(bx) + dy * math.sin(bx)),
            (d + width * s + depth * c) / 2 - abs(dy * math.cos(bx) - dx * math.sin(bx)),
        ),
    )


def _check_collisions(items, original, updated, replacements, sources=None):
    # Match studioLayout.validateLayout before unioning chairs and tables into walk obstacles.
    sources = sources or {}
    for key in sorted(updated & items.keys()):
        for other, pose in items.items():
            if key == other or (other in updated and other < key):
                continue
            overlap = _overlap_depth(items[key], pose)
            if overlap <= 0.0001:
                continue
            # A duplicated set may retain its tucked chairs. Never grant this
            # allowance between an original and a copy or two copies of one item.
            a, b = key, other
            if key in sources and other in sources and sources[key] != sources[other]:
                a, b = sources[key], sources[other]
            if (
                a in original
                and b in original
                and key not in replacements
                and other not in replacements
                and overlap <= _overlap_depth(original[a], original[b]) + 0.01
            ):
                continue
            raise ValueError(f"가구가 겹칩니다. 배치를 확인하세요 ({key}, {other}).")


def bundle_furniture():
    with (ROOT / "room_props.glb").open("rb") as stream:
        header = stream.read(20)
        gltf = json.loads(stream.read(int.from_bytes(header[12:16], "little")))
    items = {}
    heights = {}
    for node in gltf["nodes"]:
        key = node["name"]
        if "mesh" not in node or key == "prop_chandelier":
            continue
        parts = [
            gltf["accessors"][p["attributes"]["POSITION"]] for p in gltf["meshes"][node["mesh"]]["primitives"]
        ]
        size = [round(max(p["max"][a] for p in parts) - min(p["min"][a] for p in parts), 3) for a in (0, 2)]
        heights[key] = round(max(p["max"][1] for p in parts) - min(p["min"][1] for p in parts), 3)
        rot = node.get("rotation", [0, 0, 0, 1])
        x, _, z = node["translation"]
        items[key] = (
            round(x, 3),
            round(-z, 3),
            round(math.degrees(2 * math.atan2(rot[1], rot[3])) % 360, 3),
            size,
        )
    return items, heights


def furniture(design):
    items, _ = bundle_furniture()
    products = {
        p["id"]: p["targetSizeM"][:2]
        for p in json.loads((ROOT.parents[1] / "assets/props/catalog.json").read_text("utf8"))["entries"]
        if p.get("enabled")
        and p["category"] in {"tables", "seating", "decor", "bar", "stage", "game"}
        and p["glb"] == p["id"] + ".glb"
    }
    changes = design if isinstance(design, list) else design.get("items")
    if not isinstance(changes, list) or len(changes) > len(items) + 60:
        raise ValueError("가구 목록을 확인하세요.")
    updated = set()
    original = items.copy()
    replacements = set()
    sources = {}
    added = 0
    for p in changes:
        if not isinstance(p, dict) or not isinstance(p.get("id"), str) or p["id"] in updated:
            raise ValueError("가구 식별자를 확인하세요.")
        key = p["id"]
        updated.add(key)
        if p.get("deleted") is True and key in items and len(p) == 2:
            del items[key]
            continue
        if key not in items:
            added += 1
            if (
                added > 60
                or not key.startswith("new_")
                or uuid.UUID(key[4:]).version != 4
                or str(uuid.UUID(key[4:])) != key[4:]
                or not ("catalogId" in p or "sourceId" in p)
            ):
                raise ValueError("추가 가구 ID를 확인하세요.")
        if not all(type(p.get(k)) in (float, int) and abs(p[k]) < 1000 for k in ("x", "y", "angle")):
            raise ValueError("좌표를 확인하세요.")
        if (
            set(p) - {"id", "x", "y", "angle", "catalogId", "sourceId"}
            or not (0.21 <= p["x"] <= 25.204 and 0.187 <= p["y"] <= 22.399)
            or ("catalogId" in p and not isinstance(p["catalogId"], str))
        ):
            raise ValueError("가구 위치와 카탈로그를 확인하세요.")
        if "sourceId" in p:
            source = p["sourceId"]
            if key in original or "catalogId" in p or not isinstance(source, str) or source not in original:
                raise ValueError("복제할 원본 가구를 확인하세요.")
            sources[key] = source
            size = original[source][-1]
        elif "catalogId" in p:
            size = products.get(p["catalogId"])
            replacements.add(key)
        else:
            size = original[key][-1]
        if not size:
            raise ValueError("카탈로그에 없는 가구입니다.")
        items[key] = (p["x"], p["y"], p["angle"], size)
    _check_collisions(items, original, updated, replacements, sources)
    if isinstance(design, dict):
        look = design.get("look")
        if not isinstance(look, dict) or set(look) != {
            "floor",
            "wall",
            "furniture",
            "brightness",
            "warmth",
            "accent",
        }:
            raise ValueError("잘못된 공간 설정입니다.")
        if look["floor"] not in ("original", "oak", "walnut", "stone") or look["wall"] not in (
            "original",
            "ivory",
            "sage",
            "clay",
        ):
            raise ValueError("지원하지 않는 마감입니다.")
        for k, lo, hi in [("brightness", 50, 150), ("warmth", 2700, 6500), ("accent", 0, 150)]:
            if type(look[k]) is not int or not lo <= look[k] <= hi:
                raise ValueError("조명 범위를 확인하세요.")
        finishes = look["furniture"]
        if not isinstance(finishes, dict) or any(
            key not in items or color not in ("oak", "walnut", "ivory", "sage", "charcoal")
            for key, color in finishes.items()
        ):
            raise ValueError("가구 마감을 확인하세요.")
    return items, updated


def station(key, label, kind, center, size, access, path, units, duration):
    return LayoutObject(
        id=key,
        type=kind,
        label=label,
        height_m=1,
        footprint=RectFootprint(shape="rect", center=center, size=size, rotation_deg=0),
        service=ServersService(
            mode="servers",
            units=units,
            staff_required=units,
            service_time_s=TriangularDist(
                dist="triangular", min=duration[0], mode=duration[1], max=duration[2]
            ),
            turnover_s=FixedDist(dist="fixed", value=3),
            hours=[TimeWindow(start="18:00", end="19:00")],
            access_point=access,
            queue=QueueSpec(
                path=path, spacing_m=0.6, on_full="wait_outside" if kind == "reception" else "balk"
            ),
            source="estimated",
        ),
    )


def occupied_floor(venue, items, updated):
    f = venue.floors[0]
    hall = unary_union([Polygon(s.boundary) for s in f.spaces])
    fixed = unary_union(
        [
            footprint_polygon(o.footprint)
            for o in [*f.columns, *f.fixed_objects]
            if getattr(o, "mobility", None) != "movable"
        ]
    )
    usable = hall.difference(fixed).buffer(-0.003)
    parts = []
    notes = []
    for key, (x, y, angle, size) in items.items():
        shape = footprint_polygon(RectFootprint(shape="rect", center=(x, y), size=size, rotation_deg=angle))
        if key == "prop_chair_56" and key not in updated and not hall.covers(Point(x, y)):
            notes.append("도면 밖 원본 의자 1개 제외")
            continue
        if key in updated and not usable.covers(shape):
            raise ValueError(f"{key} 위치가 벽 또는 고정 시설과 겹칩니다.")
        parts.append(shape.intersection(usable))
    # Under-table chairs share floor space. Keep the occupied union, not duplicate collision surfaces.
    union = unary_union(parts)
    obstacles = list(union.geoms) if union.geom_type == "MultiPolygon" else [union]
    return obstacles, notes


def build_layout(venue, body):
    obstacles, exclusions = occupied_floor(venue, *furniture(body.design))
    notes = [
        "도면 기준 · 현장 미보정",
        "홀과 포커룸은 보행 모델의 열린 경계로 연결",
        "입구 접수대와 라운지 임시 바는 운영 가정이며 원본 가구에 포함되지 않습니다.",
        *exclusions,
    ]
    objects = [
        station(
            "reception_1",
            "입구 접수대",
            "reception",
            (17.9, 3.5),
            (2, 0.7),
            (17.9, 2.55),
            [(17.9, 2.2), (17.9, 0.9)],
            body.event.desks,
            (15, 25, 45),
        ),
        station(
            "food_bar",
            "바",
            "food",
            (13, 6.5),
            (2.6, 0.8),
            (13, 5.65),
            [(13, 5.4), (13, 2.4)],
            body.event.bar,
            (25, 45, 80),
        ),
    ]
    for n, shape in enumerate(obstacles):
        if shape.is_empty:
            continue
        objects.append(
            LayoutObject(
                id=f"furniture_{n}",
                label=f"가구 묶음 {n + 1}",
                type="table",
                height_m=0.85,
                footprint=PolygonFootprint(shape="polygon", points=list(shape.exterior.coords)[:-1]),
            )
        )
    staff = [
        StaffAssignment(
            id=f"st_{o.id}_{n}",
            role=o.type,
            assigned_object=o.id,
            position=o.footprint.center,
            shift=Shift(start="18:00", end="19:00"),
        )
        for o in objects[:2]
        for n in range(o.service.units)
    ]
    doc = LayoutDoc(schema_version="1.0", objects=objects, staff=staff)
    return doc, notes


def demand(c):
    minutes = math.ceil(c.guests * c.interval / 60)
    end = f"18:{minutes:02d}"
    return DemandPlan(
        schema_version="1.0",
        total_participants=c.guests,
        arrival=Arrival(
            gate_open="18:00",
            official_start=end,
            mode="free",
            bins=[Bin(start="18:00", end=end, count=c.guests)],
            group_size={"1": 1},
            source="estimated",
        ),
        departure=Departure(
            mode="bins", bins=[Bin(start="18:40", end="18:50", count=c.guests)], source="estimated"
        ),
        profiles=[
            Profile(
                id="guest",
                label="참가자",
                share=1,
                speed_mps=NormalDist(dist="normal", mean=1.15, sd=0.18, min=0.65, max=1.7),
                visit_probability={"food_bar": 0.85},
                patience_s=TriangularDist(dist="triangular", min=120, mode=300, max=600),
                source="estimated",
            )
        ],
        itinerary=Itinerary(prefix=["reception_1"], free_visit=True, suffix=[]),
    )


def _locked_demand(db, layout, head):
    # The general event editor can change demand without bumping the layout revision.
    # Lock it through the save/run transaction and never overwrite an unrelated edit.
    row = db.scalar(select(DemandPlanRow).where(DemandPlanRow.event_id == layout.event_id).with_for_update())
    expected = demand(Conditions.model_validate(head.actor["joinus"]["event"]))
    if row is None or row.doc != expected.model_dump(mode="json"):
        raise HTTPException(
            409,
            "행사 수요가 다른 편집기에서 변경됐습니다. 현재 작업을 파일로 내보낸 뒤 새 프로젝트로 저장하세요.",
        )
    return row


def register(app, db_dependency, storage, input_hash, glb_version, compiler):
    def locked(db, layout_id):
        layout = db.scalar(select(Layout).where(Layout.id == layout_id).with_for_update())
        if not layout or not layout.event_id:
            raise HTTPException(404, "조인어스 프로젝트를 찾지 못했습니다.")
        head = simulations.head_revision(db, layout)
        if "joinus" not in head.actor:
            raise HTTPException(
                409, "다른 편집기에서 변경된 배치입니다. 프로젝트 목록에서 최신 배치를 확인하세요."
            )
        return layout, head

    def state(db, layout, head):
        batch = db.scalar(
            select(SimulationBatch.id)
            .where(
                SimulationBatch.layout_revision_id == head.id,
                SimulationBatch.trust["joinus"].as_string() == "studio",
            )
            .order_by(SimulationBatch.created_at.desc())
        )
        return JoinusState(layout_id=layout.id, revision=head.number, batch_id=batch, **head.actor["joinus"])

    @app.get("/v1/joinus/projects/{layout_id}")
    def read(layout_id: uuid.UUID, db: db_dependency) -> JoinusState:
        return state(db, *locked(db, layout_id))

    @app.post("/v1/joinus/projects")
    def save(body: JoinusSave, db: db_dependency) -> JoinusState:
        if not SOURCE.is_file() or not (ROOT / "room_props.glb").is_file():
            raise HTTPException(503, "이 서버에는 조인어스 도면과 모델 번들이 설치되어 있지 않습니다.")
        try:
            venue, measures, editor, quality = venue_source()
            doc, notes = build_layout(venue, body)
        except OSError as error:
            raise HTTPException(503, "조인어스 모델 번들과 카탈로그를 확인하세요.") from error
        except (ValueError, KeyError, IndexError, TypeError) as error:
            raise HTTPException(422, str(error)) from error
        saved = {"design": body.design, "event": body.event.model_dump(), "notes": notes}
        if body.layout_id:
            layout, head = locked(db, body.layout_id)
            if head.number != body.revision:
                raise HTTPException(
                    409, "다른 창에서 먼저 저장했습니다. 파일로 내보낸 뒤 최신 버전을 다시 여세요."
                )
            if venue.model_dump(mode="json") != layout.venue_version.geometry:
                raise HTTPException(409, "원본 도면 버전이 달라졌습니다. 새 프로젝트로 저장하세요.")
            row = _locked_demand(db, layout, head)
            if head.actor["joinus"] == saved and head.doc == doc.model_dump(mode="json"):
                return state(db, layout, head)
            layout.head_number += 1
            event = layout.event
            row.doc = demand(body.event).model_dump(mode="json")
        else:
            parent = Venue(name="조인어스 파티룸", venue_type="party_room", floor_count=1)
            version = VenueVersion(
                number=1,
                status="approved",
                revision=1,
                geometry=venue.model_dump(mode="json"),
                editor=editor.model_dump(mode="json"),
                fidelity_tier=quality.tier,
                quality_report=quality.model_dump(mode="json"),
                approved_at=datetime.now(UTC),
            )
            version.measurements = [
                Measurement(
                    target_ref=m.target_ref,
                    measured_m=m.measured_m,
                    modelled_m=resolve_target(venue, m.target_ref),
                    method="drawing",
                )
                for m in measures
            ]
            parent.versions.append(version)
            db.add(parent)
            db.flush()
            digest = input_hash(version)
            key = workspace_key(db, f"venues/{parent.id}/versions/{version.id}/{digest}.glb")
            storage.write_bytes(key, build_glb(venue))
            version.artifacts.append(
                DerivedArtifact(kind="visual_glb", compiler_version=glb_version, input_sha256=digest, uri=key)
            )
            event = Event(
                name="조인어스 리허설",
                event_type="party",
                event_date=date.today(),
                starts_at=time(18),
                ends_at=time(18, 50),
                venue_version_id=version.id,
                expected_participants=body.event.guests,
            )
            layout = Layout(name="조인어스 스튜디오", head_number=0, venue_version_id=version.id, event=event)
            db.add(layout)
            db.flush()
            db.add(DemandPlanRow(event_id=event.id, doc=demand(body.event).model_dump(mode="json")))
        event.expected_participants = body.event.guests
        event.staff_count = body.event.desks + body.event.bar
        head = LayoutRevision(
            layout_id=layout.id,
            number=layout.head_number,
            doc=doc.model_dump(mode="json"),
            commands=[],
            actor={"kind": "user", "joinus": saved},
        )
        db.add(head)
        db.flush()
        result = state(db, layout, head)
        db.commit()
        return result

    @app.post("/v1/joinus/projects/{layout_id}/runs")
    def run(layout_id: uuid.UUID, revision: int, db: db_dependency) -> simulations.BatchOut:
        layout, head = locked(db, layout_id)
        if revision != head.number:
            raise HTTPException(409, "서버 배치가 변경됐습니다. 다시 열고 실행하세요.")
        _locked_demand(db, layout, head)
        issues = [
            i.message
            for i in validate_layout(
                VenueGeometry.model_validate(layout.venue_version.geometry),
                LayoutDoc.model_validate(head.doc),
            ).issues
            if i.severity == "error"
        ]
        if issues:
            raise HTTPException(422, "배치 수정 필요 · " + " / ".join(issues[:3]))
        rev, frozen, model, trust = simulations._prepare_batch(db, compiler, layout, 3, None, None)
        # Equal footprints can represent different furniture or finishes in successive revisions.
        frozen = frozen.model_copy(update={"scenario_name": f"조인어스 · r{head.number}"})
        trust["joinus"] = "studio"
        trust["assumptions"] += head.actor["joinus"]["notes"]
        return simulations.enqueue_batch(
            db,
            storage,
            layout,
            rev,
            frozen,
            model.version if model else simulations.BEHAVIOR_MODEL_VERSION,
            [],
            trust,
        )
