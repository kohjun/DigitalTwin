"""사용자가 붙여 넣은 장소명·위경도·지도 공유 문구에서 검색 단서만 읽는다."""

import re
from dataclasses import dataclass
from http.client import HTTPException, HTTPSConnection
from urllib.parse import SplitResult, parse_qsl, unquote_plus, urlsplit


@dataclass(frozen=True)
class PlaceQuery:
    name: str = ""
    latitude: float | None = None
    longitude: float | None = None
    reference: str = ""
    is_link: bool = False
    address: str = ""


_NAVER = {"map.naver.com", "m.map.naver.com", "place.naver.com", "m.place.naver.com"}
_GOOGLE = {"google.com", "www.google.com", "maps.google.com",
           "google.co.kr", "www.google.co.kr", "maps.google.co.kr"}
_SHORT = {"naver.me": "네이버 지도", "maps.app.goo.gl": "구글 지도", "goo.gl": "구글 지도"}
_BAD_LINK = "네이버 지도 또는 구글 지도의 HTTPS 장소 공유 링크를 확인해 주세요."
_BAD_COORD = "좌표는 위도(-90~90), 경도(-180~180) 순서로 입력하세요. 예: 37.5665, 126.9780"
_NUM = r"[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)"
_PAIR = re.compile(rf"({_NUM})(?:\s*,\s*|\s+)({_NUM})")
_URL = re.compile(r"""(?:[a-z][a-z0-9+.-]*://|(?<!\S)(?:[\w-]+\.)+[a-z]{2,}/)[^\s<>"']+""", re.IGNORECASE)
_NAVER_ADDRESS = re.compile(
    r"^(?:서울|부산|대구|인천|광주|대전|울산|세종|경기|강원|충북|충남|전북|전남|경북|경남|제주"
    r"|[가-힣0-9]+(?:시|도|군|구|읍|면|동|리|로|길))\s+\S+"
)


def _coordinates(raw: str) -> tuple[float, float]:
    m = _PAIR.fullmatch(raw.strip())
    if not m or not (-90 <= float(m[1]) <= 90 and -180 <= float(m[2]) <= 180):
        raise ValueError(_BAD_COORD)
    return float(m[1]), float(m[2])


def _name_and_point(text: str) -> tuple[str, tuple[float, float] | None]:
    text = " ".join(text.split())
    # A copied address can contain building numbers, e.g. '테헤란로 123, 4층'.
    m = re.search(rf"(?<!\S)({_NUM}\s*,\s*{_NUM})(?!\S)", text)
    if m:
        return (text[:m.start()] + text[m.end():]).strip(), _coordinates(m[1])
    if re.fullmatch(r"[0-9.+,\s-]+", text) and any(char in text for char in "., "):
        return "", _coordinates(text)
    if re.search(rf"^(?:{_NUM}|nan|[-+]?inf)\s*,|,\s*{_NUM}$", text, re.IGNORECASE):
        raise ValueError(_BAD_COORD)
    return text, None


def _split(url: str) -> SplitResult:
    if len(url) > 4096 or re.search(r"[\s\\\x00-\x1f\x7f]|%(?![\da-fA-F]{2})", url):
        raise ValueError(_BAD_LINK)
    try:
        parts = urlsplit(url)
    except ValueError as exc:
        raise ValueError(_BAD_LINK) from exc
    # Match the entire authority, never a suffix or a userinfo-stripped hostname.
    if parts.scheme != "https" or parts.netloc.lower() not in _NAVER | _GOOGLE | _SHORT.keys():
        raise ValueError(_BAD_LINK)
    return parts


def _short_destination(host: str, path: str) -> str | None:
    prefix = "/maps/" if host == "goo.gl" else "/"
    if host not in _SHORT or not re.fullmatch(prefix + r"[a-zA-Z0-9_-]{1,128}/?", path):
        raise ValueError(_BAD_LINK)
    # One fixed-host HEAD, no query, body, cookies, proxy credentials or redirect following.
    conn = HTTPSConnection(host, timeout=2)
    try:
        conn.request("HEAD", path)
        with conn.getresponse() as response:
            if response.status in (301, 302, 303, 307, 308):
                return response.getheader("Location")
    except (OSError, HTTPException):
        return None
    finally:
        conn.close()
    return None


def _map_query(parts: SplitResult, hint: str, address: str) -> PlaceQuery:
    host = parts.netloc.lower()
    path = unquote_plus(parts.path)
    params = dict(parse_qsl(parts.query))
    name = ""
    point = None
    place_id = ""
    if host in _NAVER:
        label = "네이버 지도"
        if m := re.search(r"/(?:place|restaurant|cafe|accommodation|hospital|hairshop|hotel)/(\d+)(?:/|$)", path):
            place_id = m[1]
        elif path == "/local/siteview.naver":
            place_id = params.get("code", "")
        if m := re.search(r"/search/([^/]+)", path):
            name = m[1]
        name = params.get("name") or params.get("placeName") or name or params.get("query", "") or params.get("q", "")
        if {"lat", "lon", "lng"} & params.keys():
            point = _coordinates(f"{params.get('lat', '')},{params.get('lng') or params.get('lon', '')}")
        elif "x" in params or "y" in params:
            point = _coordinates(f"{params.get('y', '')},{params.get('x', '')}")
    elif host in _GOOGLE and (host.startswith("maps.") or path == "/maps" or path.startswith("/maps/")):
        label = "구글 지도"
        place_id = params.get("query_place_id") or params.get("cid", "")
        m = re.search(r"/(?:place|search)/([^/]+)", path)
        term = params.get("query") or params.get("q") or (m[1] if m else "")
        if term.startswith("place_id:"):
            place_id, term = term.removeprefix("place_id:"), ""
        name, point = _name_and_point(term.removeprefix("loc:"))
        # !3d/!4d is the place marker. @ normally describes the viewport and may be offset.
        if m := re.search(r"!3d([^!/]*)!4d([^!/]*)", path):
            point = _coordinates(f"{m[1]},{m[2]}")
        elif point is None and (m := re.search(r"/@([^/]+)", path)):
            point = _coordinates(",".join(m[1].split(",")[:2]))
        elif point is None and params.get("center"):
            point = _coordinates(params["center"])
    else:
        raise ValueError(_BAD_LINK)
    if place_id and not re.fullmatch(r"[A-Za-z0-9_-]{1,80}", place_id):
        raise ValueError(_BAD_LINK)
    if not (place_id or name.strip() or point) or not name.isprintable() or "\ufffd" in name:
        raise ValueError(_BAD_LINK)
    reference = f"{label} 장소 {place_id}" if place_id else label
    return PlaceQuery(hint or name.strip(), *(point or (None, None)), reference, True, address)


def parse_place_query(raw: str) -> PlaceQuery:
    text = raw.strip()
    if not text:
        raise ValueError("장소명, 주소, 좌표 또는 지도 공유 링크를 입력하세요.")
    if len(text) > 4096 or re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", text):
        raise ValueError("장소명이나 지도 링크의 길이와 형식을 확인하세요.")
    links = list(_URL.finditer(text))
    if not links:
        if re.search(r"(?i)^[a-z][a-z0-9+.-]*:|//", text):
            raise ValueError(_BAD_LINK)
        name, point = _name_and_point(text)
        return PlaceQuery(name, *(point or (None, None)))
    if len(links) != 1:
        raise ValueError("지도 링크는 한 번에 하나씩 입력하세요.")
    link = links[0]
    url = link[0]
    parts = _split(url if "://" in url else "https://" + url)
    host = parts.netloc.lower()
    prefix = text[:link.start()].strip()
    caption = prefix or text[link.end():].strip()
    caption = re.sub(r"^\[(?:네이버\s*지도|구글\s*지도|Google Maps)\]", "", caption,
                     flags=re.IGNORECASE).strip()
    lines = [line.strip() for line in caption.splitlines() if line.strip()]
    hint = lines[0] if lines else ""
    address = ""
    # Only the address in a pasted Naver share block belongs to this place.
    # Do not import a note after the URL or a field supplied by a redirect.
    if ((host in _NAVER or host == "naver.me") and re.match(r"^\[네이버\s*지도\]", prefix)
            and len(lines) >= 2 and _NAVER_ADDRESS.match(lines[1])):
        address = lines[1]
        if len(address) > 300 or not address.isprintable():
            raise ValueError("공유 주소는 줄바꿈 없이 300자 이내로 입력하세요.")
    if host not in _SHORT:
        return _map_query(parts, hint, address)
    target = _short_destination(host, parts.path)
    if target:
        try:
            destination = _split(target)
            allowed = _NAVER if host == "naver.me" else _GOOGLE
            if destination.netloc.lower() in allowed:
                return _map_query(destination, hint, address)
        except ValueError:
            pass  # An unrecognized Location must not discard the user's own place name.
    return PlaceQuery(name=hint, reference=f"{_SHORT[host]} 단축 링크", is_link=True, address=address)
