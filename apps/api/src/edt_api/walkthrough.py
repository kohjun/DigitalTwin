"""실내 둘러보기 API(읽기 전용). 웹 뷰어(1인칭·3인칭·돌하우스)가 쓰는 충돌 경계·시작 위치·지오메트리 해시를 돌려줍니다.

DB에 쓰지 않고 매 요청마다 계산합니다(표본 공간 기준 수십 ms). 배치안 쪽은 head 리비전의 시설물과 문 상태를 반영합니다.
"""

# `from __future__ import annotations`를 쓰지 않습니다: register()로 받은 db_dependency 주석을 FastAPI가 풀지 못합니다.
import uuid

from edt_domain.compiler import CompileError
from edt_domain.schema import LayoutDoc, VenueGeometry
from edt_domain.walkthrough import WalkthroughDoc, build_walkthrough
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel

from .event_models import Layout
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


def register(app: FastAPI, db_dependency, get_or_404) -> None:
    @app.get("/v1/venue-versions/{version_id}/walkthrough")
    def venue_walkthrough(version_id: uuid.UUID, db: db_dependency) -> WalkthroughOut:
        """공간 버전만으로 만든 둘러보기(배치 없음). 3D 모델 확인 화면에서 씁니다."""
        version = get_or_404(db, VenueVersion, version_id)
        return WalkthroughOut(revision=version.revision, walkthrough=_build(VenueGeometry.model_validate(version.geometry), None))

    @app.get("/v1/layouts/{layout_id}/walkthrough")
    def layout_walkthrough(layout_id: uuid.UUID, db: db_dependency, revision: int | None = None) -> WalkthroughOut:
        """배치안 head 리비전 그대로의 둘러보기. revision을 주면 head와 같을 때만 돌려줍니다(다르면 409)."""
        layout = get_or_404(db, Layout, layout_id)
        if revision is not None and revision != layout.head_number:
            raise HTTPException(409, f"배치안이 리비전 {layout.head_number}로 바뀌었습니다. 새로고침 후 다시 시도하세요")
        doc = LayoutDoc.model_validate(head_revision(db, layout).doc)
        venue = VenueGeometry.model_validate(layout.event.venue_version.geometry)
        return WalkthroughOut(revision=layout.head_number, walkthrough=_build(venue, doc))
