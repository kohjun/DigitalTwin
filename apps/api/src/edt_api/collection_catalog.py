"""Only publication metadata and frozen public documents are used for discovery."""

import hashlib
import json
import re
import unicodedata
from typing import Annotated, Literal
from uuid import UUID

from edt_domain.schema import LayoutDoc, VenueGeometry
from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field
from shapely.geometry import Polygon
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .collection_documents import EXAMPLES
from .collection_models import Publication, Reaction
from .host_models import OfficialSpace
from .workspace_models import Membership

Category = Literal["cafe", "party", "banquet", "other"]
Text = Annotated[str, Field(min_length=1, max_length=80)]
CATEGORIES = {"cafe": "카페", "party": "파티룸", "banquet": "연회장", "other": "기타"}


class CommunityInput(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class PublicLocation(CommunityInput):
    place: Text
    branch: str = Field(default="", max_length=80)
    floor: Text


class Description(PublicLocation):
    title: Text
    category: Category
    purpose: Text
    author: Text


class PublicPlan(BaseModel):
    geometry: VenueGeometry
    layout: LayoutDoc
    tier: str


class ReactionOut(BaseModel):
    likes: int
    saved: bool
    liked: bool


class CollectionItem(Description, PublicPlan, ReactionOut):
    official: OfficialSpace | None = None
    id: str
    revision: int
    place_key: str
    example: bool
    mine: bool
    area_m2: float
    seats: int


class CollectionDetail(BaseModel):
    item: CollectionItem
    related: list[CollectionItem]


# All three are original examples, not businesses or verified venue surveys.
DESIGNS = {
    "cafe": ("창가의 북토크", "창가 카페", "북토크 · 독서 모임"),
    "party": ("긴 테이블의 생일 파티", "테이블 파티룸", "생일 파티 · 소셜 모임"),
    "banquet": ("원탁과 무대가 있는 연회", "가든 연회장", "연회 · 웨딩 · 축하 모임"),
}


def description(key: str, details: dict) -> Description:
    if key in DESIGNS:
        title, place, purpose = DESIGNS[key]
        return Description(title=title, place=place, purpose=purpose, category=key,
                           author="DreyfussLab", floor="1층")
    return Description.model_validate(details)


def plan(row: Publication) -> PublicPlan:
    if row.id in EXAMPLES:
        geometry, layout = EXAMPLES[row.id]
        return PublicPlan(geometry=geometry, layout=layout, tier="직접 제작 예제")
    return PublicPlan.model_validate(row.snapshot)


def _normalize(value: str) -> str:
    return "".join(unicodedata.normalize("NFKC", value).casefold().split())


def place_identity(d: Description) -> str:
    floor = re.sub(r"^([0-9]+)f$", r"\1층", _normalize(d.floor))
    identity = [_normalize(d.place), _normalize(d.branch), floor]
    return hashlib.sha256(json.dumps(identity).encode()).hexdigest()[:24]


def _text(d: Description) -> str:
    return " ".join((d.title, d.purpose, d.author, d.place, d.branch, d.floor, CATEGORIES[d.category]))


def _rank(d: Description, source: Description) -> int:
    words = set(re.findall(r"[가-힣a-z0-9]+", d.purpose.casefold()))
    shared = words.intersection(re.findall(r"[가-힣a-z0-9]+", source.purpose.casefold()))
    return (8 * (_normalize(d.purpose) == _normalize(source.purpose)) + 3 * len(shared)
            + 2 * (d.category == source.category) + (place_identity(d) == place_identity(source)))


def reaction(db: Session, entry_id: str, account_id: UUID) -> ReactionOut:
    flags = db.get(Reaction, (entry_id, account_id))
    count = db.scalar(select(func.count()).select_from(Reaction).where(
        Reaction.entry_id == entry_id, Reaction.liked.is_(True)))
    return ReactionOut(likes=count, liked=bool(flags and flags.liked), saved=bool(flags and flags.saved))


def catalog(db: Session, member: Membership | None, *, item_id: str | None = None,
            query="", category=None, place_key=None, saved=False, liked=False, official_only=False, offset=0) -> list[CollectionItem]:
    from .hosts import official_for

    # Search the public fields only. Load plans after filtering, never private workspace documents.
    meta = dict(db.execute(select(Publication.id, Publication.details)
                           .order_by(Publication.created_at.desc(), Publication.id)).all())
    if item_id is not None and item_id not in meta:
        raise HTTPException(404, "공개가 종료되었거나 존재하지 않는 배치입니다.")
    flags = {}
    if member:
        flags = {r.entry_id: r for r in db.scalars(select(Reaction).where(Reaction.account_id == member.account_id))}
    descriptions = {}
    official = official_for(db, list(meta)) if official_only else {}
    terms = [_normalize(s) for s in query.split()]
    for key, details in meta.items():
        if official_only and key not in official:
            continue
        if ((liked and (key not in flags or not flags[key].liked))
                or (saved and (key not in flags or not flags[key].saved))):
            continue
        d = description(key, details)
        if (category and category != d.category) or (place_key and place_identity(d) != place_key):
            continue
        if terms and not all(term in _normalize(_text(d)) for term in terms):
            continue
        descriptions[key] = d
    keys = list(descriptions)
    if item_id:
        keys.remove(item_id)
        keys.sort(key=lambda k: _rank(descriptions[k], descriptions[item_id]), reverse=True)
        keys = [item_id, *keys[:3]]
    else:
        keys = keys[offset:offset + 24]
    if not keys:
        return []
    if not official_only:
        official = official_for(db, keys)
    rows = {r.id: r for r in db.scalars(select(Publication).where(Publication.id.in_(keys)))}
    counts = dict(db.execute(select(Reaction.entry_id, func.count()).where(
        Reaction.entry_id.in_(keys), Reaction.liked.is_(True)).group_by(Reaction.entry_id)).all())
    items = []
    for key in keys:
        if key not in rows:  # Withdrawn since the metadata query.
            continue
        row, d = rows[key], descriptions[key]
        view = plan(row)
        area = sum(Polygon(s.boundary).area for s in view.geometry.floors[0].spaces)
        items.append(CollectionItem(
            official=official.get(key),
            id=key, **d.model_dump(), revision=row.revision, place_key=place_identity(d), example=key in EXAMPLES,
            mine=bool(member and member.id == row.member_id), tier=view.tier, geometry=view.geometry,
            layout=view.layout, seats=sum(o.seat_count or 0 for o in view.layout.objects), area_m2=round(area, 2),
            likes=counts.get(key, 0), saved=key in flags and flags[key].saved, liked=key in flags and flags[key].liked,
        ))
    if item_id and (not items or items[0].id != item_id):
        raise HTTPException(404, "공개가 종료되었거나 존재하지 않는 배치입니다.")
    return items
