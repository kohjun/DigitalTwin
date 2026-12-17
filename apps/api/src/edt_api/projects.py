"""Spatial project creation, library and floor-plan covers."""

import math
import uuid
from datetime import datetime
from io import BytesIO
from typing import Annotated, Literal

from edt_domain.geometry import door_frame, footprint_polygon
from edt_domain.schema import Floor, LayoutDoc, Opening, Space, VenueGeometry
from fastapi import FastAPI, HTTPException, Response
from PIL import Image, ImageDraw
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator
from shapely.geometry import Polygon
from sqlalchemy import and_, func, select, text

from .event_models import Event, Layout, LayoutRevision, geometry_for_revision
from .models import PlaceConversation, Venue, VenueAsset, VenueVersion


class ProjectLayout(BaseModel):
    joinus_studio: bool = False
    model_review: str | None = None
    id: uuid.UUID
    name: str
    revision: int
    floorplan_version: int
    event_name: str | None
    saved_at: datetime
    object_count: int


class ConversationSummary(BaseModel):
    version: int
    selected_layout_id: uuid.UUID
    count: int
    message_count: int
    updated_at: datetime


class ProjectSummary(BaseModel):
    id: uuid.UUID
    name: str
    venue_type: str
    address: str
    declared_area_m2: float | None
    declared_capacity: int | None
    version_id: uuid.UUID
    version: int
    status: str
    fidelity_tier: str | None
    created_at: datetime
    cover_asset_id: uuid.UUID | None = None
    cover_kind: Literal["photo_ref", "floor_plan"] | None = None
    layouts: list[ProjectLayout] = []
    conversation: ConversationSummary | None = Field(default=None, exclude_if=lambda v: v is None)


class RenameProject(BaseModel):
    expected_name: str
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]


PlanCoordinate = Annotated[float, Field(strict=True, ge=0, le=500)]


class ProjectOpening(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["door", "window"]
    edge_index: int = Field(strict=True, ge=0, lt=128)
    offset_m: float = Field(strict=True, ge=0, le=710)
    width_m: float = Field(strict=True, ge=.05, le=710)
    height_m: float = Field(strict=True, ge=.05, le=100)
    sill_m: float = Field(default=0, strict=True, ge=0, le=100)


class ProjectStart(BaseModel):
    model_config = ConfigDict(extra="forbid")

    request_id: uuid.UUID
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200, pattern=r"^[^\x00]+$")]
    venue_type: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=50, pattern=r"^[^\x00]+$")]
    environment: Literal["indoor", "outdoor"]
    width_m: float = Field(strict=True, ge=1, le=500)
    depth_m: float = Field(strict=True, ge=1, le=500)
    ceiling_m: float | None = Field(default=None, strict=True, ge=1, le=100)
    boundary_m: list[tuple[PlanCoordinate, PlanCoordinate]] | None = Field(default=None, min_length=3, max_length=128)
    openings: list[ProjectOpening] = Field(default_factory=list, max_length=64)

    @model_validator(mode="after")
    def check_geometry(self):
        if self.environment == "indoor" and self.ceiling_m is None:
            raise ValueError("실내 공간의 천장 높이를 입력하세요")
        if self.environment == "outdoor" and self.ceiling_m is not None:
            raise ValueError("개방형 야외 공간에는 천장을 지정할 수 없습니다")
        boundary = self.boundary_m
        if boundary is None:
            if self.openings:
                raise ValueError("문과 창문을 배치할 벽의 경계를 지정하세요")
            return self
        if self.ceiling_m is None:
            raise ValueError("사진으로 복원한 경계에는 실내 천장 높이를 지정하세요")
        polygon = Polygon(boundary)
        if not polygon.is_valid or polygon.area <= 0 or not polygon.exterior.is_ccw:
            raise ValueError("교차하지 않는 경계를 반시계 방향으로 입력하세요")
        if polygon.minimum_clearance < 1e-6 or any(
            math.dist(point, boundary[i - 1]) < .05 - 1e-9 for i, point in enumerate(boundary)
        ):
            raise ValueError("중복된 점을 제거하고 각 벽의 길이를 5cm 이상으로 맞추세요")
        if any(abs(a - b) > .001 for a, b in zip(polygon.bounds, (0, 0, self.width_m, self.depth_m), strict=True)):
            raise ValueError("경계의 시작 범위와 가로·세로 치수를 확인하세요")
        ends: dict[int, float] = {}
        for item in sorted(self.openings, key=lambda op: (op.edge_index, op.offset_m)):
            i = item.edge_index
            end = item.offset_m + item.width_m
            if i >= len(boundary) or end > math.dist(boundary[i], boundary[(i + 1) % len(boundary)]) + 1e-9:
                raise ValueError("문이나 창문이 벽의 길이를 벗어납니다")
            if item.offset_m < ends.get(i, 0) - 1e-9:
                raise ValueError("같은 벽의 문과 창문이 겹치지 않도록 조정하세요")
            ends[i] = end
            if item.sill_m + item.height_m > self.ceiling_m + 1e-9 or (item.kind == "door" and item.sill_m):
                raise ValueError("문은 바닥에서 시작하고 문과 창문의 위쪽은 천장 이하여야 합니다")
        return self

    def geometry(self) -> VenueGeometry:
        width, depth = self.width_m, self.depth_m
        height = self.ceiling_m or 0
        space = Space(id="main", name=self.name, kind="outdoor" if self.environment == "outdoor" else "hall",
                      boundary=self.boundary_m or [(0, 0), (width, 0), (width, depth), (0, depth)],
                      ceiling_m=height, clear_height_m=height, source="estimated")
        openings = [
            Opening(id=f"{item.kind}_{i + 1}", space_id=space.id, source="estimated",
                    passable=item.kind == "door", connects_to="outside" if item.kind == "door" else None,
                    **item.model_dump())
            for i, item in enumerate(self.openings)
        ]
        floor = Floor(id="ground", name="지상층", elevation_m=0, spaces=[space], openings=openings)
        origin = "사진 복원 경계의 최소 X·Y 좌표" if self.boundary_m else "공간 남서쪽 모서리"
        return VenueGeometry(schema_version="1.0", units="m", origin_note=origin, floors=[floor])


class StartedProject(BaseModel):
    venue_id: uuid.UUID
    venue_version_id: uuid.UUID
    layout_id: uuid.UUID


def plan_image(geometry: VenueGeometry, layout: LayoutDoc) -> bytes:
    geometry = geometry.on_floor(layout.floor_id)
    image = Image.new("RGB", (960, 552), "#f3f1e8")
    draw = ImageDraw.Draw(image)
    rings = []
    openings = []
    floor = geometry.floors[0] if geometry.floors else None
    if floor:
        for space in floor.spaces:
            rings.append((space.boundary, "#dce5ca" if space.is_outdoor else "#fffcf2", "#555e4f", 4))
        for zone in floor.floor_zones:
            rings.append((zone.boundary, "#e5d6bc", "#a29a83", 2))
        for item in [*floor.fixed_objects, *floor.columns]:
            rings.append((list(footprint_polygon(item.footprint).exterior.coords), "#8f9a8b", "#556459", 2))
        spaces = {s.id: s for s in floor.spaces}
        for opening in floor.openings:
            space = spaces.get(opening.space_id)
            if space and (frame := door_frame(space.boundary, opening)):
                openings.append((frame.start, frame.end, "#e2c9a7" if opening.kind == "door" else "#88adbc"))
    palette = {"table": "#d5ae82", "chair_row": "#a0b3a2", "booth": "#c6ba99", "stage": "#a9b4bd"}
    for obj in layout.objects:
        rings.append((list(footprint_polygon(obj.footprint).exterior.coords),
                      palette.get(obj.type, "#c6c2ad"), "#586257", 2))
    points = [point for ring, *_ in rings for point in ring]
    if points:
        xs, ys = zip(*points, strict=True)
        cx, cy = (max(xs) + min(xs)) / 2, (max(ys) + min(ys)) / 2
        scale = min((image.width - 96) / max(.01, max(xs) - min(xs)),
                    (image.height - 72) / max(.01, max(ys) - min(ys)))
        def pixel(point):
            return (round(image.width / 2 + (point[0] - cx) * scale),
                    round(image.height / 2 - (point[1] - cy) * scale))
        for ring, fill, stroke, width in rings:
            if len(ring) >= 3:
                pixels = [pixel(p) for p in ring]
                draw.polygon(pixels, fill=fill)
                draw.line([*pixels, pixels[0]], fill=stroke, width=width, joint="curve")
        for start, end, color in openings:
            draw.line([pixel(start), pixel(end)], fill=color, width=5)
    stream = BytesIO()
    image.resize((480, 276), Image.Resampling.LANCZOS).save(stream, "PNG")
    return stream.getvalue()


def register(app: FastAPI, db_dependency):
    @app.post("/v1/studio/projects")
    def start_project(body: ProjectStart, db: db_dependency) -> StartedProject:
        namespace = db.info.get("workspace_id") or uuid.NAMESPACE_URL
        layout_id = uuid.uuid5(namespace, f"groundplan/project-start/{body.request_id}")
        db.execute(text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"), {"key": str(layout_id)})
        previous = db.execute(select(VenueVersion.venue_id, Layout.venue_version_id, LayoutRevision.actor)
                              .select_from(Layout).join(Layout.venue_version).join(Layout.revisions)
                              .where(Layout.id == layout_id, LayoutRevision.number == 0)).one_or_none()
        # Revision zero preserves the submitted design, even after the project is renamed or its plan changes.
        # Preserve the original rectangular request signature for idempotent retries.
        excluded = {"request_id"} if body.boundary_m else {"request_id", "boundary_m", "openings"}
        parameters = body.model_dump(mode="json", exclude=excluded)
        if previous is not None:
            if previous.actor.get("project_start") != parameters:
                raise HTTPException(409, "이 요청 번호는 다른 공간 설계에 이미 사용되었습니다")
            return StartedProject(venue_id=previous.venue_id, venue_version_id=previous.venue_version_id, layout_id=layout_id)

        area = Polygon(body.boundary_m).area if body.boundary_m else body.width_m * body.depth_m
        venue = Venue(name=body.name, venue_type=body.venue_type, declared_area_m2=area)
        version = VenueVersion(venue=venue, number=1, geometry=body.geometry().model_dump(mode="json"), editor={})
        layout = Layout(id=layout_id, venue_version=version, name="배치안 A")
        doc = LayoutDoc(schema_version="1.0").model_dump(mode="json")
        layout.revisions.append(LayoutRevision(number=0, doc=doc, commands=[], actor={"kind": "user", "project_start": parameters}))
        db.add(layout)
        db.commit()
        return StartedProject(venue_id=venue.id, venue_version_id=version.id, layout_id=layout.id)

    @app.patch("/v1/venues/{venue_id}/name")
    def rename(venue_id: uuid.UUID, body: RenameProject, db: db_dependency) -> str:
        venue = db.scalar(select(Venue).where(Venue.id == venue_id).with_for_update())
        if venue is None:
            raise HTTPException(404, "공간을 찾을 수 없습니다")
        if venue.name not in (body.expected_name, body.name):
            raise HTTPException(409, "다른 팀원이 공간 이름을 변경했습니다. 목록을 새로고침하세요.")
        venue.name = body.name
        db.commit()
        return venue.name

    @app.get("/v1/studio/projects")
    def projects(response: Response, db: db_dependency) -> list[ProjectSummary]:
        response.headers["Cache-Control"] = "private, no-store"
        latest = select(VenueVersion.venue_id, func.max(VenueVersion.number).label("number")
                        ).group_by(VenueVersion.venue_id).subquery()
        rows = db.execute(select(Venue.id, Venue.name, Venue.venue_type, Venue.address, Venue.declared_area_m2,
                                 Venue.declared_capacity, Venue.created_at, VenueVersion.id.label("version_id"),
                                 VenueVersion.number.label("version"), VenueVersion.status, VenueVersion.fidelity_tier)
                          .join(Venue.versions).join(latest, and_(latest.c.venue_id == Venue.id,
                                                                 latest.c.number == VenueVersion.number))
                          .order_by(Venue.created_at.desc(), Venue.id)).mappings()
        result = {row["id"]: ProjectSummary(**row) for row in rows}
        heads = select(LayoutRevision.actor["joinus"].is_not(None).label("joinus_studio"), Layout.id, Layout.name, Layout.head_number.label("revision"), VenueVersion.venue_id,
                       LayoutRevision.actor["model_review"].as_string().label("model_review"),
                       VenueVersion.number.label("floorplan_version"), Event.name.label("event_name"),
                       LayoutRevision.created_at.label("saved_at"),
                       func.coalesce(func.jsonb_array_length(LayoutRevision.doc["objects"]), 0).label("object_count")
                       ).join(Layout.venue_version).outerjoin(Layout.event).join(LayoutRevision, and_(
                           LayoutRevision.layout_id == Layout.id, LayoutRevision.number == Layout.head_number)
                       ).order_by(LayoutRevision.created_at.desc(), Layout.id)
        for row in db.execute(heads).mappings():
            project = result.get(row["venue_id"])
            if project:
                project.layouts.append(ProjectLayout(**row))
        if db.info.get("can_edit_places"):
            # The library needs counts and a resume target, never the conversation text.
            summaries = select(
                PlaceConversation.venue_id, PlaceConversation.version, PlaceConversation.selected_layout_id,
                func.jsonb_array_length(PlaceConversation.choices).label("count"),
                func.jsonb_array_length(PlaceConversation.messages).label("message_count"),
                PlaceConversation.updated_at,
            )
            for summary in db.execute(summaries).mappings():
                if project := result.get(summary["venue_id"]):
                    project.conversation = ConversationSummary(**summary)
            # Before project conversations, place-based starts were stored on revision zero.
            legacy = select(VenueVersion.venue_id, Layout.id).select_from(Layout).join(
                Layout.venue_version).join(Layout.revisions).where(
                Layout.event_id.is_(None), LayoutRevision.number == 0,
                LayoutRevision.actor["place_start"].is_not(None))
            for venue_id, layout_id in db.execute(legacy):
                project = result.get(venue_id)
                if project and not project.conversation:
                    original = next((item for item in project.layouts if item.id == layout_id), None)
                    if original:
                        project.conversation = ConversationSummary(version=0, selected_layout_id=layout_id,
                                                                   count=1, message_count=0, updated_at=original.saved_at)
        cover_rank = func.row_number().over(partition_by=VenueAsset.venue_id, order_by=[
            (VenueAsset.kind == "photo_ref").desc(), VenueAsset.created_at, VenueAsset.id])
        covers = select(VenueAsset.venue_id, VenueAsset.id, VenueAsset.kind, cover_rank.label("rank")).where(
            (VenueAsset.kind == "photo_ref") |
            ((VenueAsset.kind == "floor_plan") & VenueAsset.meta["display_key"].as_string().is_not(None))
        ).subquery()
        for venue_id, asset_id, kind in db.execute(select(covers.c.venue_id, covers.c.id, covers.c.kind).where(covers.c.rank == 1)):
            if venue_id in result:
                result[venue_id].cover_asset_id = asset_id
                result[venue_id].cover_kind = kind
        return list(result.values())

    @app.get("/v1/layouts/{layout_id}/revisions/{number}/plan.png", response_class=Response)
    def cover(layout_id: uuid.UUID, number: int, db: db_dependency):
        record = db.execute(select(Layout, LayoutRevision.doc).join(LayoutRevision).where(
            Layout.id == layout_id, LayoutRevision.number == number)).first()
        if record is None:
            raise HTTPException(404, "해당 배치 버전을 찾을 수 없습니다")
        layout, doc = record
        geometry = VenueGeometry.model_validate(geometry_for_revision(db, layout, number))
        return Response(plan_image(geometry, LayoutDoc.model_validate(doc)), media_type="image/png",
                        headers={"Cache-Control": "private, no-store"})
