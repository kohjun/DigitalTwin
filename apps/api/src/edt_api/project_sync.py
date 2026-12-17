"""Private project data. Neither worksheets nor tours become part of an edition."""

import re
import uuid
from datetime import UTC, datetime

from fastapi import FastAPI, HTTPException, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field, StrictBool, model_validator
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .event_models import Layout
from .models import DesignEdition, EditionWorksheet, ProjectTourPath, VenueVersion
from .place_conversations import _project
from .shared_designs import NO_CACHE

_ROOT = "/v1/studio/place-conversations/{venue_id}"
_WORKSHEET = _ROOT + "/editions/{number}/worksheet"
_TOURS = _ROOT + "/tour-paths"
_SCENE = r"^dreyfusslab:walk:1:-?[0-9a-z]{1,7}\.-?[0-9a-z]{1,7}$"
_FIELD = re.compile(
    r"P[1-9][0-9]{0,5}-(?:stock|price|source|mode|date)"
    r"|floor-([0-7])(?:반입 경로|문 열림|통로 폭)"
    r"|([1-8])-([RWDCFS])(?:0[1-9]|[1-9][0-9]{1,5})-(.+)"
)
_MEASUREMENTS = {
    "R": {"천장 높이"},
    "W": {"길이"},
    "D": {"폭", "높이", "벽 시작점 거리"},
    "C": {"가로", "깊이", "중심 X", "중심 Y"},
    "S": {"층간 높이", "폭"},
    "F": {"가로", "깊이", "중심 X", "중심 Y", "높이", "설치면에서 띄운 높이", "status", "install"},
}


class _Write(BaseModel):
    model_config = ConfigDict(extra="forbid")
    actor: uuid.UUID
    expected_revision: int = Field(strict=True, ge=0, le=2_147_483_646)


class WorksheetWrite(_Write):
    values: dict[str, str] = Field(max_length=30_000)

    def check_fields(self, levels: int):
        if len(self.model_dump_json().encode()) > 2_000_000:
            raise HTTPException(422, "작업표 용량이 너무 큽니다.")
        for key, value in self.values.items():
            match = _FIELD.fullmatch(key)
            if not match or len(value) > 500 or "\x00" in value:
                raise HTTPException(422, "작업표 항목 또는 입력 길이를 확인하세요.")
            index, floor, kind, label = match.groups()
            if (index and int(index) >= levels) or (floor and int(floor) > levels):
                raise HTTPException(422, "발행본에 없는 층입니다.")
            if kind and label != "note" and label not in _MEASUREMENTS[kind]:
                raise HTTPException(422, "작업표에 없는 항목입니다.")


class WorksheetOut(BaseModel):
    actor: uuid.UUID
    can_edit: bool
    revision: int
    values: dict[str, str]
    updated_at: datetime | None


class _CameraData(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False)


class TourPoint(_CameraData):
    x: float
    y: float
    height: float
    level: int = Field(ge=0, le=7)
    stairProgress: float | None = Field(default=None, ge=0, le=1)
    pathHeading: float | None = None


class TourFrame(_CameraData):
    point: TourPoint
    time: float = Field(ge=0, le=120)
    heading: float
    pitch: float = Field(ge=-1.35, le=1.35)
    cut: bool = Field(default_factory=bool)
    mark: bool = Field(default_factory=bool)


class TourPath(_CameraData):
    duration: float = Field(ge=1, le=120)
    frames: list[TourFrame] = Field(min_length=2, max_length=4002)

    @model_validator(mode="after")
    def check_timeline(self):
        if (self.frames[0].time != 0 or self.frames[-1].time != self.duration
                or any(a.time >= b.time for a, b in zip(self.frames, self.frames[1:]))):
            raise ValueError("경로의 촬영 순서 또는 재생 시간이 올바르지 않습니다.")
        if len(self.model_dump_json(exclude_unset=True).encode()) > 1_500_000:
            raise ValueError("둘러보기 경로가 너무 큽니다.")
        return self


class TourWrite(_Write):
    path: TourPath
    shared: StrictBool


class TourRecord(BaseModel):
    id: uuid.UUID
    author: str
    revision: int
    path: TourPath
    shared: bool
    updated_at: datetime


class TourLibrary(BaseModel):
    actor: uuid.UUID
    can_edit: bool
    mine: TourRecord | None
    team: list[TourRecord]


def _actor(db: Session, request: Request, response: Response, body: _Write | None = None) -> uuid.UUID:
    response.headers.update(NO_CACHE)
    member = getattr(request.state, "project_member_id", None)
    if not member or not db.info.get("workspace_id"):
        raise HTTPException(401, "서버에 동기화하려면 로그인하세요.", headers=NO_CACHE)
    if body and body.actor != member:
        raise HTTPException(409, "로그인 계정이 바뀌었습니다. 다시 열어 주세요.")
    return member


def _edition(db: Session, venue_id: uuid.UUID, number: int, writing: bool):
    # Lock the parent before reading revisions so even concurrent first writes
    # have one winner. Never load the archive's large model, scene or images.
    if not 1 <= number <= 2_147_483_647:
        raise HTTPException(422, "발행 번호를 확인하세요.")
    query = select(DesignEdition.id, func.jsonb_array_length(DesignEdition.report["floors"])).where(
        DesignEdition.venue_id == venue_id, DesignEdition.number == number)
    row = db.execute(query.with_for_update() if writing else query).one_or_none()
    if row is None:
        raise HTTPException(404, "이 공간의 발행본을 찾을 수 없습니다.")
    return row


def _check_revision(body: _Write, row: EditionWorksheet | ProjectTourPath | None):
    if body.expected_revision != (row.revision if row else 0):
        raise HTTPException(409, "저장된 내용이 변경되었습니다. 최신 내용을 확인하세요.")


def _worksheet(row: EditionWorksheet | None, actor: uuid.UUID, db: Session) -> WorksheetOut:
    return WorksheetOut(actor=actor, can_edit=db.info["can_edit_places"], revision=row.revision if row else 0,
                        values=row.values if row else {}, updated_at=row.updated_at.astimezone(UTC) if row else None)


def _tour_scope(db: Session, venue_id: uuid.UUID, scene: str, edition: int | None, choice: uuid.UUID | None,
                layout: uuid.UUID | None, revision: int | None, *, writing: bool):
    if edition is not None and choice is None and layout is None and revision is None:
        edition_id, levels = _edition(db, venue_id, edition, writing)
        anchor = f"e:{edition_id}"
    elif edition is None and (choice is None) != (layout is None) and revision is not None and revision >= 0:
        if choice is not None:
            project = _project(db, venue_id, writing=writing)
            head = project.heads.get(choice)
            row = head.layout if head else None
            refs = project.conversation.choices if project.conversation else []
            ref = next((item for item in refs if item["key"] == str(choice)), {})
            levels = 1 + len((ref.get("connections") or {}).get("levels", []))
        else:
            # The standalone editor tours only its selected floor. Lock the
            # same layout as the conversation editor, including first writes.
            query = select(Layout).join(Layout.venue_version).where(
                VenueVersion.venue_id == venue_id, Layout.id == layout)
            row = db.scalar(query.with_for_update(of=Layout) if writing else query)
            levels = 1
        if not row:
            raise HTTPException(404, "저장된 배치안을 찾을 수 없습니다.")
        if row.head_number != revision:
            raise HTTPException(409, "배치안이 변경되었습니다. 최신 배치안을 다시 열어 주세요.")
        anchor = f"l:{row.id}:{revision}"
    else:
        raise HTTPException(422, "발행본 또는 저장된 배치안과 버전을 지정하세요.")
    return {"venue_id": venue_id, "anchor": anchor, "scene": scene}, levels


def _record(row: ProjectTourPath) -> TourRecord:
    return TourRecord(id=row.id, author=f"팀원 {row.member_id.hex[:6].upper()}", revision=row.revision,
                      path=row.path, shared=row.shared, updated_at=row.updated_at.astimezone(UTC))


def register_project_sync(app: FastAPI, db_dependency):
    @app.get(_WORKSHEET)
    def read_worksheet(venue_id: uuid.UUID, number: int, request: Request, response: Response,
                       db: db_dependency) -> WorksheetOut:
        actor = _actor(db, request, response)
        edition_id, _ = _edition(db, venue_id, number, False)
        return _worksheet(db.get(EditionWorksheet, edition_id), actor, db)

    @app.put(_WORKSHEET)
    def save_worksheet(venue_id: uuid.UUID, number: int, body: WorksheetWrite, request: Request,
                       response: Response, db: db_dependency) -> WorksheetOut:
        actor = _actor(db, request, response, body)
        edition_id, levels = _edition(db, venue_id, number, True)
        body.check_fields(levels)
        row = db.get(EditionWorksheet, edition_id)
        _check_revision(body, row)
        if row is None:
            row = EditionWorksheet(edition_id=edition_id)
            db.add(row)
        row.values = body.values
        row.revision = body.expected_revision + 1
        db.commit()
        return _worksheet(row, actor, db)

    @app.get(_TOURS, response_model_exclude_unset=True)
    def read_tour_paths(venue_id: uuid.UUID, request: Request, response: Response, db: db_dependency,
                        scene: str = Query(pattern=_SCENE, max_length=96), edition: int | None = None,
                        choice: uuid.UUID | None = None, layout: uuid.UUID | None = None,
                        revision: int | None = None) -> TourLibrary:
        actor = _actor(db, request, response)
        scope, levels = _tour_scope(db, venue_id, scene, edition, choice, layout, revision, writing=False)
        rows = db.scalars(select(ProjectTourPath).filter_by(**scope).where(
            (ProjectTourPath.member_id == actor) | ProjectTourPath.shared).order_by(ProjectTourPath.updated_at.desc()))
        result = TourLibrary(actor=actor, can_edit=db.info["can_edit_places"], mine=None, team=[])
        for row in rows:
            if any(frame["point"]["level"] >= levels for frame in row.path["frames"]):
                continue
            if row.member_id == actor:
                result.mine = _record(row)
            else:
                result.team.append(_record(row))
        return result

    @app.put(_TOURS, response_model_exclude_unset=True)
    def save_tour_path(venue_id: uuid.UUID, body: TourWrite, request: Request, response: Response, db: db_dependency,
                       scene: str = Query(pattern=_SCENE, max_length=96), edition: int | None = None,
                       choice: uuid.UUID | None = None, layout: uuid.UUID | None = None,
                       revision: int | None = None) -> TourRecord:
        actor = _actor(db, request, response, body)
        scope, levels = _tour_scope(db, venue_id, scene, edition, choice, layout, revision, writing=True)
        if any(frame.point.level >= levels for frame in body.path.frames):
            raise HTTPException(422, "경로에 이 공간에 없는 층이 포함되어 있습니다.")
        row = db.scalar(select(ProjectTourPath).filter_by(**scope, member_id=actor))
        _check_revision(body, row)
        if row is None:
            row = ProjectTourPath(**scope, member_id=actor)
            db.add(row)
        row.path = body.path.model_dump(mode="json", exclude_none=True, exclude_unset=True)
        row.shared = body.shared
        row.revision = body.expected_revision + 1
        db.commit()
        return _record(row)
