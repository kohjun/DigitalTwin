"""Only explicitly published partner records may be discovered by guests."""
import json
import logging
import os
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Literal
from urllib.parse import urlsplit

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from .brand import SITE_NAME
from .place_drafts import Category, PlaceDraft
from .settings import REPO_ROOT

_LOG = logging.getLogger(__name__)
HALL = f"{SITE_NAME} 예제 홀"
_PREVIOUS_HALL = "그라운드플랜 예제 홀"
LIBRARY = "별마당도서관 코엑스점"
Kind = Literal["photo", "video", "plan"]


class Credit(BaseModel):
    kind: Kind
    title: str = Field(min_length=1, max_length=400)
    author: str = Field(min_length=1, max_length=500)
    license: str = Field(min_length=1, max_length=150)
    url: str = Field(default="", max_length=2048)
    license_url: str = Field(default="", max_length=2048)


class PublishedFile(Credit):
    file: str = Field(min_length=1, max_length=255)
    approved_for_public_model: Literal[True]


class PublishedPlace(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: str = Field(min_length=1, max_length=200)
    address: str = Field(min_length=1, max_length=300)
    floor_label: str = Field(default="", max_length=40)
    category: Category
    naver_place_id: str = Field(default="", pattern=r"^[0-9]{0,40}$")
    google_place_id: str = Field(default="", pattern=r"^[A-Za-z0-9_-]{0,80}$")
    # Only include references for the same room and time period in a single record.
    sources: list[PublishedFile] = Field(min_length=1, max_length=12)


@dataclass(frozen=True)
class Material:
    credit: Credit
    payload: bytes
    suffix: str


def _root() -> Path:
    return Path(os.getenv("EDT_PLACE_MEDIA_DIR") or REPO_ROOT / "var/places/media").resolve()


def _published() -> list[PublishedPlace]:
    path = _root() / "public.json"
    try:
        if not path.is_file():
            return []
        if path.stat().st_size > 2_000_000:
            raise ValueError("Oversize catalog")
        entries = json.loads(path.read_bytes())
        if not isinstance(entries, list):
            raise TypeError("Invalid catalog")
        result = []
        for entry in entries:
            if not isinstance(entry, dict) or not isinstance(entry.get("sources"), list):
                continue
            files = [s for s in entry["sources"] if isinstance(s, dict)
                     and s.get("approved_for_public_model") is True]
            if files:
                try:
                    result.append(PublishedPlace.model_validate({**entry, "sources": files}))
                except ValidationError:
                    _LOG.warning("형식이 잘못된 공개 장소 레코드를 건너뜁니다.")
        return result
    except (OSError, ValueError, TypeError, RecursionError):
        _LOG.warning("공개 장소 자료 목록을 읽을 수 없습니다.")
        return []


def _key(text: str) -> str:
    return re.sub(r"\s+", "", text).casefold()


def _same_address(place: PublishedPlace, address: str) -> bool:
    def normalize(value: str) -> str:
        return _key(value.replace("특별시", "").replace("광역시", ""))
    if normalize(place.address) == normalize(address):
        return True
    level = re.search(r"\s+((?:지하|[Bb])?\d+층)\s*(?:\d+호)?$", address)
    return bool(level and normalize(address[:level.start()]) == normalize(place.address)
                and _key(place.floor_label) == _key(level[1]))


def local_options(query: str, address: str = "", reference: str = "") -> list[dict]:
    key = _key(query)
    if not address and key.removesuffix("dxf") in {_key(HALL), _key(_PREVIOUS_HALL), "예제홀"}:
        return [{"name": HALL, "category": "hall", "source_label": f"{SITE_NAME} 자체 제작 도면 예제"}]
    ref = re.fullmatch(r"(네이버|구글) 지도 장소 ([A-Za-z0-9_-]{1,80})", reference)
    if not key and not ref:
        return []

    def matches(p: PublishedPlace) -> bool:
        if address and not _same_address(p, address):
            return False
        if ref:
            label = p.naver_place_id if ref[1] == "네이버" else p.google_place_id
            if label:
                return label == ref[2]
        return bool(key) and key in {_key(p.name), _key(p.name+p.floor_label), _key(p.address)}

    return [{"name": p.name, "address": p.address, "category": p.category, "floor_label": p.floor_label,
             "source_label": "공개 허가 자료"} for p in _published() if matches(p)][:8]


def _safe_link(url: str) -> str:
    try:
        parts = urlsplit(url)
        if parts.scheme == "https" and parts.hostname and not parts.username and not parts.password:
            return url
    except ValueError:
        pass
    return ""


def material(item, payload: bytes, suffix: str) -> Material:
    limits = {"video": (32, {".mp4", ".mov", ".webm"}),
              "photo": (16, {".jpg", ".jpeg", ".png", ".webp"}),
              "plan": (12, {".jpg", ".jpeg", ".png", ".webp", ".pdf", ".dxf"})}
    limit, formats = limits[item.kind]
    suffix = suffix.lower()
    if suffix not in formats or not 0 < len(payload) <= limit * 1024**2:
        raise ValueError("허용된 형식과 용량을 확인하세요.")
    credit = Credit(kind=item.kind, title=item.title, author=item.author, license=item.license,
                    url=_safe_link(item.url), license_url=_safe_link(item.license_url))
    return Material(credit, payload, suffix)


def published_media(place: PlaceDraft) -> list[Material]:
    if place.name in {HALL, _PREVIOUS_HALL} and not place.address and not place.floor_label:
        from .design_examples import hall_source_dxf
        return [Material(Credit(kind="plan", title="연회 홀 원본 DXF", author=SITE_NAME,
                                license="자체 제작", url="/api/v1/examples/plans/hall-cm.dxf"),
                         hall_source_dxf(), ".dxf")]
    for entry in _published():
        if (entry.name, entry.address, entry.floor_label) != (place.name, place.address, place.floor_label):
            continue
        result = []
        root = _root()
        remaining = 80 * 1024**2
        for item in entry.sources:
            path = (root / item.file).resolve()
            if not path.is_relative_to(root) or not path.is_file() or path.stat().st_size > min(remaining, 32 * 1024**2):
                continue
            try:
                result.append(material(item, path.read_bytes(), path.suffix))
                remaining -= len(result[-1].payload)
            except (ValueError, OSError):
                continue
        if not result:
            raise OSError("공개 자료를 열 수 없습니다.")
        return result
    return []


def public_name(place: PlaceDraft) -> bool:
    # Never send the original share string, coordinates, street address or a private draft to search.
    name = place.name
    if (place.source_label == "사용자 수정" or name in {"선택한 위치", "지도에서 가져온 장소", HALL}
            or name == place.address or not 3 <= len(name) <= 90):
        return False
    return not re.search(r"[/@:\\?#&=]|(?:로|길|동|리|가)\s*\d+|(?:\d[\s-]*){7}|(?:아파트|빌라|자택|우리집)", name)
