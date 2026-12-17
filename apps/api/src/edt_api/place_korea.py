"""Optional Korea Tourism Organization photographs for a verified domestic business.

KorService2 schema: https://www.data.go.kr/data/15101578/openapi.do
The listing's copyright code does not authorize its other photographs. Require
the detailImage2 row's own Type1 mark and retain the author and source link.
"""

import json
import math
import os
import re
from time import monotonic

import httpx

from .brand import SITE_NAME
from .place_drafts import PlaceDraft
from .place_index import search_places
from .place_sources import Credit, Material, material, public_name

_BASE = "https://apis.data.go.kr/B551011/KorService2"
_LICENSE = "https://www.kogl.or.kr/info/licenseType1.do"
_IMAGE = re.compile(
    r"https?://tong\.visitkorea\.or\.kr/cms/resource/\d{1,3}/[a-zA-Z0-9_-]{1,120}\.(jpe?g|png|webp)",
    re.IGNORECASE | re.ASCII,
)
_ROAD = re.compile(r"(?:^|\s)(\w+(?:로|길))\s+(\d+(?:-\d+)?)(?![\d-])")
_LEVEL = re.compile(r"(?<!\d)(지하|B)?\s*(\d{1,2})\s*(?:층|F\b)", re.IGNORECASE)
_INTERIOR = re.compile(r"실내|내부|홀전경|좌석|매장안|인테리어|인사이드|interior|inside", re.IGNORECASE)
_EXCLUDE = re.compile(
    r"외부|외관|실외|입구|정문|간판|테라스|메뉴|음식|요리|대표메뉴|디저트|주차|정원|야경|화장실|"
    r"exterior|outside|facade|entrance|menu|outdoor|parking|food", re.IGNORECASE
)
_MIB = 1024 * 1024


class _Transport(httpx.HTTPTransport):
    """Add the required query credential below HTTPX's request logger and only to the API."""

    def __init__(self, key: str):
        super().__init__(trust_env=False)
        self._key = key

    def handle_request(self, request):
        if request.url.host == "apis.data.go.kr":
            url = request.url.copy_add_param("serviceKey", self._key)
            request = httpx.Request("GET", url, headers=request.headers, extensions=request.extensions)
        return super().handle_request(request)


def _read(client, url, deadline, limit, types, params=None):
    remaining = deadline - monotonic()
    if remaining <= 0:
        raise TimeoutError
    with client.stream("GET", url, params=params, timeout=min(4., remaining)) as response:
        response.raise_for_status()
        mime = response.headers.get("content-type", "").split(";")[0].strip().lower()
        if (mime not in types or response.headers.get("content-encoding", "identity") != "identity"
                or int(response.headers.get("content-length", "0")) > limit):
            raise OSError("관광 자료 형식이나 크기를 확인하세요.")
        data = bytearray()
        for chunk in response.iter_raw():
            if monotonic() > deadline or len(data) + len(chunk) > limit:
                raise OSError("관광 자료 처리 한도 초과")
            data.extend(chunk)
        if not data:
            raise OSError("관광 자료 응답이 비어 있습니다.")
        return bytes(data)


def _query(client, operation, deadline, **query):
    params = {"MobileOS": "ETC", "MobileApp": SITE_NAME, "_type": "json", "numOfRows": 40, "pageNo": 1, **query}
    data = _read(client, f"{_BASE}/{operation}", deadline, _MIB, {"application/json"}, params)
    result = json.loads(data)["response"]
    if result["header"]["resultCode"] not in ("0000", "00"):
        raise OSError("관광 자료 요청에 실패했습니다.")
    body = result["body"]
    if str(body.get("totalCount")) == "0":
        return []
    rows = body["items"]["item"]
    if isinstance(rows, dict):
        rows = [rows]
    if not isinstance(rows, list):
        raise OSError("관광 자료 목록을 읽을 수 없습니다.")
    return [row for row in rows[:40] if isinstance(row, dict)]


def _key(text):
    return re.sub(r"[\W_]", "", text.casefold())


def _site(place: PlaceDraft):
    # Only submit a catalogue name. Keep the map link, floor, street and coordinates local.
    if not public_name(place) or not place.address or place.category == "outdoor":
        return None
    records = search_places(place.name, place.latitude, place.longitude)
    rows = [r for r in records if r["name"] == place.name and r["address"] == place.address
            and _ROAD.search(r["address"])]
    if len(rows) != 1 or rows[0]["floor_label"] != place.floor_label or rows[0]["category"] != place.category:
        return None
    site = rows[0]
    if place.latitude is not None and (place.latitude, place.longitude) != (site["latitude"], site["longitude"]):
        return None
    return site


def _floor_matches(site, text):
    expected = _LEVEL.search(site["floor_label"])
    if not expected:
        return True
    return all((bool(m[1]), int(m[2])) == (bool(expected[1]), int(expected[2])) for m in _LEVEL.finditer(text))


def _matches(site, item):
    if _key(item.get("title", "")) != _key(site["name"]):
        return False
    address = item.get("addr1", "")
    road = _ROAD.search(address)
    if not road or road.groups() != _ROAD.search(site["address"]).groups():
        return False
    if not _floor_matches(site, address + " " + (item.get("addr2") or "")):
        return False
    try:
        lat, lon = float(item["mapy"]), float(item["mapx"])
    except (KeyError, ValueError, TypeError):
        return False
    # KTO coordinates may indicate the entrance rather than the building centroid.
    dx = (lon - site["longitude"]) * math.cos(math.radians(site["latitude"]))
    return 111_195 * math.hypot(dx, lat - site["latitude"]) <= 100


def _photos(site, content_id, rows):
    seen = set()
    for row in rows:
        if row.get("cpyrhtDivCd") != "Type1" or str(row.get("contentid")) != content_id:
            continue
        title = " ".join(str(row.get("imgname") or "").split())
        if not title or len(title) > 300 or _EXCLUDE.search(title) or not _floor_matches(site, title):
            continue
        # Some KTO photographs only have a name and a sequence number. These
        # still require furniture evidence in the downstream visual analysis.
        interior = bool(_INTERIOR.search(title))
        if not interior and not re.fullmatch(r"(?:\d+)?" + re.escape(_key(site["name"])) + r"\d*|\d+", _key(title)):
            continue
        link = str(row.get("originimgurl", ""))
        match = _IMAGE.fullmatch(link)
        if not match:
            continue
        url = "https://" + link.split("://", 1)[1]
        if url in seen:
            continue
        seen.add(url)
        yield interior, title, url, "." + match[1].lower()


def _fetch(client, site) -> list[Material]:
    deadline = monotonic() + 12
    rows = _query(client, "searchKeyword2", deadline, keyword=site["name"])
    if not rows and " " in site["name"]:
        rows = _query(client, "searchKeyword2", deadline, keyword=site["name"].replace(" ", ""))
    ids = {str(row["contentid"]) for row in rows
           if re.fullmatch(r"\d{1,15}", str(row.get("contentid"))) and _matches(site, row)}
    if len(ids) != 1:
        return []
    content_id = ids.pop()
    images = _query(client, "detailImage2", deadline, contentId=content_id, imageYN="Y")
    ranked = sorted(_photos(site, content_id, images), key=lambda item: not item[0])
    result = []
    budget = 24 * _MIB
    for _, title, url, ext in ranked[:8]:
        if budget <= 0 or monotonic() > deadline:
            break
        try:
            types = {"image/jpeg", "image/jpg"} if ext in {".jpg", ".jpeg"} else {"image/" + ext[1:]}
            data = _read(client, url, deadline, min(budget, 16 * _MIB), types)
            budget -= len(data)
            credit = Credit(kind="photo", title=title, author="한국관광공사 TourAPI", license="공공누리 제1유형",
                            url=url, license_url=_LICENSE)
            result.append(material(credit, data, ext))
        except (OSError, httpx.HTTPError, ValueError):
            continue
    if ranked and not result:
        raise OSError("관광 사진을 가져올 수 없습니다.")
    return result


def find_media(place: PlaceDraft) -> list[Material]:
    """Use the decoded data.go.kr service key. Never include a signed URL in an error."""
    key = os.getenv("EDT_TOUR_API_KEY", "").strip()
    if not key or not (site := _site(place)):
        return []
    try:
        with httpx.Client(transport=_Transport(key), headers={"Accept-Encoding": "identity"},
                          trust_env=False, follow_redirects=False) as client:
            return _fetch(client, site)
    except (OSError, ValueError, KeyError, TypeError, AttributeError, httpx.HTTPError, RecursionError):
        raise OSError("한국관광공사 사진을 가져올 수 없습니다.") from None
