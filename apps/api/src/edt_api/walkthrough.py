"""실내 둘러보기 API(읽기 전용). 웹 뷰어(1인칭·3인칭·돌하우스)가 쓰는 충돌 경계·시작 위치·지오메트리 해시를 돌려줍니다.

DB에 쓰지 않고 매 요청마다 계산합니다(표본 공간 기준 수십 ms). 배치안 쪽은 head 리비전의 시설물과 문 상태를 반영합니다.
"""

# `from __future__ import annotations`를 쓰지 않습니다: register()로 받은 db_dependency 주석을 FastAPI가 풀지 못합니다.
import uuid

from edt_domain.building import BuildingTour, build_tour, building_glb

from edt_domain.compiler import CompileError
from edt_domain.mesh import build_glb
from edt_domain.schema import LayoutDoc, VenueGeometry
from edt_domain.walkthrough import WalkthroughDoc, build_walkthrough
from fastapi import FastAPI, HTTPException, Response
from pydantic import BaseModel
from shapely.geometry import Point, Polygon
from sqlalchemy import select

from .event_models import Layout, LayoutRevision, geometry_for_revision
from .floor_plans import floor_geometry
from .layout_scope import compatible_layout
from .models import VenueVersion
from .simulations import head_revision


class WalkthroughOut(BaseModel):
    revision: int
    """공간 버전은 지오메트리 저장 리비전, 배치안은 head 리비전 번호."""
    walkthrough: WalkthroughDoc


def _build(venue: VenueGeometry, layout: LayoutDoc | None) -> WalkthroughDoc:
    try:
        return build_walkthrough(venue, layout)
    except CompileError as error:
        reasons = "; ".join(f"{i.code} {i.message}" for i in error.issues) or "보행 영역이 없습니다"
        raise HTTPException(422, f"둘러보기를 만들 수 없습니다: {reasons}") from error


def check_tour_stops(walk: WalkthroughDoc, layout: LayoutDoc) -> None:
    if not layout.tour:
        return
    areas = [Polygon(p.outer, p.holes) for p in walk.polygons]
    blocked = [s.label for s in layout.tour if not any(a.contains(Point(s.pos)) for a in areas)]
    if blocked:
        raise HTTPException(422, "걸을 수 있는 위치에서 투어 지점을 다시 기록하세요. " + ", ".join(blocked))


def register(app: FastAPI, db_dependency, get_or_404) -> None:
    @app.get("/v1/venue-versions/{version_id}/walkthrough")
    def venue_walkthrough(version_id: uuid.UUID, db: db_dependency, floor_id: str | None = None) -> WalkthroughOut:
        """공간 버전만으로 만든 둘러보기(배치 없음). 3D 모델 확인 화면에서 씁니다."""
        version = get_or_404(db, VenueVersion, version_id)
        geometry = floor_geometry(VenueGeometry.model_validate(version.geometry), floor_id)
        return WalkthroughOut(revision=version.revision, walkthrough=_build(geometry, None))

    @app.get("/v1/layouts/{layout_id}/walkthrough")
    def layout_walkthrough(layout_id: uuid.UUID, db: db_dependency, revision: int | None = None) -> WalkthroughOut:
        """배치안 head 리비전 그대로의 둘러보기. revision을 주면 head와 같을 때만 돌려줍니다(다르면 409)."""
        layout = get_or_404(db, Layout, layout_id)
        if revision is not None and revision != layout.head_number:
            raise HTTPException(409, f"배치안이 리비전 {layout.head_number}로 바뀌었습니다. 새로고침 후 다시 시도하세요")
        doc = LayoutDoc.model_validate(head_revision(db, layout).doc)
        venue = VenueGeometry.model_validate(layout.venue_version.geometry).on_floor(doc.floor_id)
        return WalkthroughOut(revision=layout.head_number, walkthrough=_build(venue, doc))

    @app.get("/v1/layouts/{layout_id}/building")
    def layout_building(layout_id: uuid.UUID, revision: int, db: db_dependency) -> BuildingTour:
        layout = get_or_404(db, Layout, layout_id)
        version = db.get(VenueVersion, layout.venue_version_id, with_for_update={"read": True})
        geometry = VenueGeometry.model_validate(version.geometry)
        # The active layout wins on its floor. Other floors use this booking's first
        # layout before falling back to a standalone design for an unassigned floor.
        rows = db.execute(select(Layout.id, Layout.name, LayoutRevision.number, LayoutRevision.doc)
                          .join(LayoutRevision, (LayoutRevision.layout_id == Layout.id) & (LayoutRevision.number == Layout.head_number))
                          .where(*compatible_layout(layout))
                          .order_by(Layout.event_id.is_(None), Layout.created_at, Layout.id)).all()
        docs, labels = {}, {}
        for row in rows:
            doc = LayoutDoc.model_validate(row.doc)
            floor_id = doc.floor_id or geometry.floors[0].id
            if row.id == layout_id:
                if row.number != revision:
                    raise HTTPException(409, "배치안이 변경되었습니다. 편집기를 새로고침하세요")
                if not any(link.from_pos and floor_id in (link.from_floor, link.to_floor) for link in geometry.vertical_links):
                    raise HTTPException(404, "현재 층에 연결된 보행 통로가 없습니다")
            if floor_id not in docs or row.id == layout_id:
                docs[floor_id], labels[floor_id] = doc, (row.name, row.number)
        try:
            tour = build_tour(geometry, docs)
        except (CompileError, ValueError) as error:
            raise HTTPException(422, str(error)) from error
        floors = []
        for floor in tour.floors:
            name, number = labels.get(floor.id, (None, None))
            floors.append(floor.model_copy(update={"layout_name": name, "layout_revision": number}))
        return tour.model_copy(update={"floors": floors, "geometry_revision": version.revision})

    @app.get("/v1/layouts/{layout_id}/building.glb", response_class=Response)
    def layout_building_model(layout_id: uuid.UUID, geometry_revision: int, db: db_dependency) -> Response:
        version = get_or_404(db, Layout, layout_id).venue_version
        if version.revision != geometry_revision:
            raise HTTPException(409, "층 도면이 변경되었습니다. 둘러보기를 다시 여세요")
        geometry = VenueGeometry.model_validate(version.geometry)
        if not any(link.from_pos for link in geometry.vertical_links):
            raise HTTPException(404, "건물에 연결된 보행 통로가 없습니다")
        return Response(building_glb(geometry), media_type="model/gltf-binary", headers={"Cache-Control": "private, no-store"})

    def revision_documents(db, layout_id, number):
        layout = get_or_404(db, Layout, layout_id)
        revision = db.scalar(select(LayoutRevision).where(LayoutRevision.layout_id == layout_id, LayoutRevision.number == number))
        if revision is None:
            raise HTTPException(404, "배치 리비전을 찾을 수 없습니다")
        geometry = VenueGeometry.model_validate(geometry_for_revision(db, layout, number))
        doc = LayoutDoc.model_validate(revision.doc)
        return geometry.on_floor(doc.floor_id), doc

    @app.get("/v1/layouts/{layout_id}/revisions/{number}/walkthrough")
    def revision_walkthrough(layout_id: uuid.UUID, number: int, db: db_dependency) -> WalkthroughOut:
        geometry, doc = revision_documents(db, layout_id, number)
        return WalkthroughOut(revision=number, walkthrough=_build(geometry, doc))

    @app.get("/v1/layouts/{layout_id}/revisions/{number}/room.glb", response_class=Response)
    def revision_room(layout_id: uuid.UUID, number: int, db: db_dependency) -> Response:
        geometry, _ = revision_documents(db, layout_id, number)
        return Response(build_glb(geometry), media_type="model/gltf-binary", headers={"Cache-Control": "private, no-store"})
