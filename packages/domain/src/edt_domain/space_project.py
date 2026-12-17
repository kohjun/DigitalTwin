"""설계와 행사 리허설이 함께 읽는 공간 프로젝트의 버전별 문서 계약."""

from __future__ import annotations

import json
from collections.abc import Iterable
from typing import Annotated, Literal

from pydantic import Field, StringConstraints, model_validator

from .schema import DemandPlan, Doc, LayoutDoc, Source, VenueGeometry

Text = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]
Seed = Annotated[int, Field(strict=True, ge=0, le=2_147_483_647)]
Environment = Literal["indoor", "outdoor", "mixed"]


def _unique(label: str, ids: Iterable[str]) -> None:
    seen = set()
    for key in ids:
        if not key.strip() or key in seen:
            raise ValueError(f"{label} ID가 비어 있거나 중복되었습니다: {key}")
        seen.add(key)


class ProjectSource(Doc):
    """원본 파일 대신 프로젝트 안에서 참조할 수 있는 자료 ID와 근거를 기록한다."""

    id: Text
    kind: Literal["drawing", "photo", "video", "survey", "model", "manual"]
    source: Source
    note: Text | None = None


class EventSetup(Doc):
    name: Text
    demand: DemandPlan
    seeds: list[Seed] = Field(min_length=1, max_length=50)

    @model_validator(mode="after")
    def validate_runs(self) -> EventSetup:
        if len(self.seeds) != len(set(self.seeds)):
            raise ValueError("반복 실행 시드가 중복되었습니다")
        _unique("참석자 유형", (profile.id for profile in self.demand.profiles))
        return self


def environment_of(venue: VenueGeometry) -> Environment:
    outdoors = {space.is_outdoor for floor in venue.floors for space in floor.spaces}
    if not outdoors:
        raise ValueError("공간을 하나 이상 지정하세요")
    if len(outdoors) == 2:
        return "mixed"
    return "outdoor" if True in outdoors else "indoor"


class SpaceProject(Doc):
    """전체 도면을 보존하고 현재 배치의 층만 단일 층 시뮬레이션에 제공한다."""

    schema_version: Literal["1.0"] = "1.0"
    project_id: Text
    revision: int = Field(default=0, ge=0, strict=True)
    name: Text
    environment: Environment
    units: Literal["m"] = "m"
    venue: VenueGeometry
    layout: LayoutDoc
    sources: list[ProjectSource] = Field(default_factory=list)
    event: EventSetup | None = None

    @property
    def active_venue(self) -> VenueGeometry:
        return self.venue.on_floor(self.layout.floor_id)

    @model_validator(mode="after")
    def validate_contract(self) -> SpaceProject:
        documents = [self.venue, self.layout]
        if self.event:
            documents.append(self.event.demand)
        if any(doc.schema_version not in {"1", "1.0"} for doc in documents):
            raise ValueError("공간·배치·수요 문서 버전 1 또는 1.0만 지원합니다")
        if environment_of(self.venue) != self.environment:
            raise ValueError("실내·실외 구분이 도면의 공간 유형과 일치하지 않습니다")
        if len(self.venue.floors) > 1 and self.layout.floor_id is None:
            raise ValueError("여러 층의 도면은 배치에 층 ID를 명시하세요")
        if not self.active_venue.floors[0].spaces:
            raise ValueError("선택한 층에 공간이 없습니다")

        _unique("자료", (item.id for item in self.sources))
        _unique("층", (floor.id for floor in self.venue.floors))
        for floor in self.venue.floors:
            for group in (
                "spaces",
                "openings",
                "columns",
                "fixed_objects",
                "floor_zones",
                "overhead_obstructions",
                "no_go_zones",
                "safety_assets",
            ):
                _unique(f"{floor.id}/{group}", (item.id for item in getattr(floor, group)))
        for group in ("objects", "staff", "zones", "dimensions", "aisle_paths", "sightlines"):
            _unique(group, (item.id for item in getattr(self.layout, group)))
        _unique("문 상태", (state.opening_id for state in self.layout.door_states))

        # Some legacy coordinates are plain floats. Never persist NaN/Inf as null.
        try:
            json.dumps(self.model_dump(), allow_nan=False)
        except ValueError as error:
            raise ValueError("프로젝트의 좌표와 수치는 유한해야 합니다") from error
        return self
