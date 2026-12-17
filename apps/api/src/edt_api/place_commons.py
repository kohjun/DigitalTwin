"""Find licensed interior references through the Wikimedia Commons Action API.

Search by public catalogue name and, where available, the catalogue's own coordinates.
Never send the user's link, pin, free text, street address or floor label.
https://www.mediawiki.org/wiki/API:Imageinfo
"""

import json
import math
import os
import re
from dataclasses import dataclass
from html.parser import HTMLParser
from time import monotonic
from urllib.parse import unquote, urlsplit

import httpx

from .brand import SITE_NAME
from .place_index import search_places

_API = "https://commons.wikimedia.org/w/api.php"
_MIB = 1024 * 1024
_MAX_FILES = 8
_MAX_TOTAL = 48 * _MIB
_INTERIORS = (
    "Interiors of cafés in South Korea",
    "Interiors of restaurants in South Korea",
    "Interiors of bookshops in South Korea",
)
_TYPES = {"image/jpeg": ".jpg", "image/png": ".png", "application/pdf": ".pdf", "video/webm": ".webm"}


@dataclass(frozen=True)
class Media:
    kind: str
    title: str
    url: str
    author: str
    license: str
    license_url: str
    payload: bytes
    suffix: str


def _key(value: str) -> str:
    return re.sub(r"[\W_]", "", value.casefold())


# Public aliases. Some reviewed locations have no current listing. Always check
# the licence, author, file identity and floor against live metadata before use.
_ALIASES = (
    (("별마당도서관 코엑스점", "코엑스 별마당도서관", "스타필드 코엑스몰 별마당도서관",
      "Starfield Library COEX", "Starfield Library Seoul"),
     ("영동대로513", "513yeongdongdaero"), ("별마당도서관.jpg", "Starfield Library COEX 20240218.jpg",
        "Seoul, Gangnam District, COEX Mall, Starfield Library.jpg", "Starfield library 4.jpg")),
    (("교보문고 광화문점", "교보문고 광화문", "Kyobo Book Centre Gwanghwamun"),
     ("종로구종로1", "1jongno"), ("Kyobo bookstore, Seoul.jpg",)),
    (("프레퍼스 다이어트 푸드 성신여대점", "프레퍼스 성신여대점", "Preppers Diet Food Sungshin"),
     ("성북구동소문로120", "120dongsomunro"), ()),
    (("슬로우캘리 서면역점", "Slow Cali Seomyeon Station"), ("부산진구서전로9번길20",), ()),
    (("할리스커피 신논현점", "할리스 신논현점", "Hollys Coffee Sinnonhyeon"),
     ("강남구강남대로478",), ("할리스커피 신논현점.jpg",)),
    (("엔제리너스 신정호수점", "엔제리너스커피 신정호수점"),
     ("아산시신정호길3348",), ("엔제리너스 신정호수점 1층 내부.jpg",)),
    (("클라로 청담", "청담 클라로", "Clareau Cheongdam", "Clareau Seoul"),
     ("강남구압구정로60길11",), ("Clareau restaurant interior, windows and group tables.jpg",
        "Clareau restaurant interior, projection screen and group tables.jpg")),
    (("Prague Café Louvre", "프라하 카페 루브르", "카페 루브르 프라하", "Café Louvre Prague",
      "Cafe Louvre Prague", "Prague Cafe Louvre"),
     ("prague", "praha", "프라하"), ()),
    (("빈 카페 첸트랄", "비엔나 카페 첸트랄", "Vienna Café Central", "Café Central Vienna",
      "Vienna Cafe Central", "Cafe Central Vienna"),
     ("vienna", "wien", "빈카페", "비엔나"), ("Cafe central wien vienna philipp von ostau.jpg",)),
    (("차프라 성심성당", "나디아 차프라 성심성당", "Sacred Heart Church Chapra Nadia",
      "Sacred Heart Church Chapra"),
     ("chapranadia", "나디아차프라"), ("Sacred Heart Church interior at Chapra in Nadia District.webm",)),
    (("옥스퍼드 세인트 메리 대학 교회", "University Church of St Mary the Virgin Oxford"),
     ("oxford", "옥스퍼드"), ("Floor plan University Church of St Mary the Virgin (Oxford).png",)),
    (("리토벨 성 필립과 야고보 교회", "Church of Saints Philip and James Litovel"),
     ("litovel", "리토벨"), ("Church of Saints Philip and James (Litovel) floor plan.png",)),
)


# The official branch field often splits a label in the middle of a district
# name. Recover brand + branch spacing for full-text search. English brand-only
# matches must additionally be geotagged at the selected shop.
_BRANDS = {
    "투썸플레이스": "A Twosome Place", "할리스커피": "Hollys Coffee", "스타벅스": "Starbucks",
    "파리바게뜨": "Paris Baguette", "배스킨라빈스": "Baskin Robbins", "이디야커피": "Ediya Coffee",
    "엔제리너스": "Angel-in-us", "교보문고": "Kyobo Book Centre", "영풍문고": "Youngpoong Bookstore",
    "익스첼": "Ixchel", "맥도날드": "McDonald's", "롯데리아": "Lotteria", "버거킹": "Burger King",
    "슬로우캘리": "Slow Cali", "카페베네": "Caffé Bene", "커피빈": "Coffee Bean",
}


@dataclass(frozen=True)
class _Site:
    label: str
    reviewed: tuple[str, ...] = ()
    coords: tuple[float, float] | None = None
    require_geo: bool = False
    category_only: bool = False
    floor: str = ""

    @property
    def brand(self) -> str:
        key = _key(self.label)
        return next((brand for brand in _BRANDS if key.startswith(brand)), "")

    def spellings(self) -> tuple[str, ...]:
        # A trailing "점" is optional in the official shop index. Do not strip
        # it from arbitrary names or use the chain by itself as a site match.
        brand = self.brand
        spellings = [self.label]
        if brand:
            branch = _key(self.label)[len(brand):]
            if branch:
                spellings.append(brand + " " + branch)
            if len(branch) >= 3 and not branch.endswith("점"):
                spellings.append(brand + " " + branch + "점")
        return tuple(dict.fromkeys(spellings))


def _level(text: str) -> str:
    return _key(text).removeprefix("지상").replace("지하", "b").rstrip("층f")


def _identify(name: str, address: str, floor: str) -> _Site | None:
    """Separate catalogue lookups from local comparisons of unverified names."""
    location = re.search(r"\s+((?:지하|[Bb])?\d+층)(?:\s*\d+호)?$", address)
    if location:
        if floor and _level(floor) != _level(location[1]):
            return None
        floor = location[1]
        address = address[:location.start()]
    key, road = _key(name), _key(address)
    if not 3 <= len(key) <= 90 or re.search(
        r"[/@:\\?#&=]|(?:로|길|동)\s*\d+|(?:\d[\s-]*){7}|아파트|빌라|우리\s*집|자택", name
    ):
        return None
    for labels, streets, filenames in _ALIASES:
        matched = any(_key(label) == key for label in labels)
        if road and (labels[0], key) in {
            ("별마당도서관 코엑스점", "별마당도서관"), ("별마당도서관 코엑스점", "starfieldlibrary"),
            ("교보문고 광화문점", "교보문고"), ("클라로 청담", "클라로"),
        } and any(re.search(street + r"(?!\d)", road) for street in streets):
            matched = True
        if matched:
            if road and not any(re.search(street + r"(?!\d)", road) for street in streets):
                return None
            known_level = {"클라로 청담": "2", "프레퍼스 다이어트 푸드 성신여대점": "1",
                           "슬로우캘리 서면역점": "1", "엔제리너스 신정호수점": "1"}.get(labels[0])
            if floor and known_level and _level(floor) != known_level:
                return None
            return _Site(labels[0], filenames, floor=floor)

    # A selected address can disambiguate a shared name. Re-query by address
    # when the chosen branch was beyond the first eight nationwide results.
    exact = [p for p in search_places(name) if _key(p["name"]) == key]
    if not exact and key.endswith("점") and any(
        key.startswith(brand) and len(key) >= len(brand) + 4 for brand in _BRANDS
    ):
        exact = [p for p in search_places(key[:-1]) if _key(p["name"]) == key[:-1]]
    ambiguous = len(exact) > 1
    if road:
        selected = [p for p in exact if _key(p["address"]) == road]
        if not selected:
            selected = [p for p in search_places(name + " " + address)
                        if _key(p["name"]) == key and _key(p["address"]) == road]
            ambiguous = True
        exact = selected
    if floor:
        exact = [p for p in exact if not p["floor_label"] or _level(p["floor_label"]) == _level(floor)]
    if len(exact) != 1:
        # A branch may be missing from the local quarter. Do not disclose its
        # name. Compare it locally with a fixed subset of public interiors.
        if not exact and not road and not floor and len(key) >= 5 and key.endswith("점"):
            return _Site(name, category_only=True)
        return None
    record = exact[0]
    label = record["name"]
    if not re.fullmatch(r"[\w .()·-]{3,90}", label) or re.search(r"(?:로|길|동)\s*\d+|\d{6}", label):
        return None
    lat, lon = record.get("latitude"), record.get("longitude")
    coords = (lat, lon) if lat and lon and 32 <= lat <= 39 and 124 <= lon <= 132 else None
    if ambiguous and (not road or not coords):
        return None
    return _Site(label, coords=coords, require_geo=ambiguous or key in _BRANDS,
                 floor=floor or record["floor_label"])


class _Text(HTMLParser):
    def __init__(self):
        super().__init__()
        self.parts = []

    def handle_data(self, data):
        self.parts.append(data)


def _field(meta: dict, key: str) -> str:
    item = meta.get(key)
    raw = item.get("value") if isinstance(item, dict) else None
    if not isinstance(raw, str):
        return ""
    parser = _Text()
    parser.feed(raw)
    parser.close()
    return " ".join(" ".join(parser.parts).split())


def _license(meta):
    name, url = _field(meta, "LicenseShortName"), _field(meta, "LicenseUrl")
    if _field(meta, "Restrictions"):
        return None
    if match := re.fullmatch(r"CC (BY(?:-SA)?) (2\.0|2\.5|3\.0|4\.0)", name):
        expected = f"https://creativecommons.org/licenses/{match[1].lower()}/{match[2]}/"
    elif match := re.fullmatch(r"CC (BY(?:-SA)?) 2\.0 (?:kr|KR)", name):
        expected = f"https://creativecommons.org/licenses/{match[1].lower()}/2.0/kr/"
    elif name in ("CC0", "CC0 1.0"):
        expected = "https://creativecommons.org/publicdomain/zero/1.0/"
    else:
        return None
    url = re.sub(r"/deed\.[a-z]{2,3}$", "", url.rstrip("/"))
    if url != expected[:-1] and url != expected[:-1].replace("https:", "http:"):
        return None
    return name, expected


def _safe_url(url: str, file: bool) -> bool:
    if not isinstance(url, str) or not url.isprintable() or len(url) > 2048 or "\\" in url:
        return False
    try:
        parsed = urlsplit(url)
    except ValueError:
        return False
    if parsed.scheme != "https" or parsed.fragment or ".." in unquote(parsed.path).split("/"):
        return False
    if file:
        return (parsed.netloc in {"upload.wikimedia.org", "thumb.wikimedia.org"}
                and parsed.path.startswith("/wikipedia/commons/"))
    return parsed.netloc == "commons.wikimedia.org" and parsed.path.startswith("/wiki/File:")


@dataclass
class _Budget:
    """A failed partial download still consumes bytes from this request's allowance."""

    deadline: float
    remaining: int
    attempts: int = 0

    def exhausted(self) -> bool:
        return self.attempts >= 12 or self.remaining <= 0 or monotonic() >= self.deadline


def _read(client, url, deadline, limit, mime, params=None, budget=None):
    remaining = deadline - monotonic()
    if remaining <= 0:
        raise TimeoutError("공개 자료 응답 시간 초과")
    with client.stream("GET", url, params=params, timeout=min(6., remaining)) as response:
        response.raise_for_status()
        if (response.headers.get("content-type", "").split(";")[0].lower() != mime
                or response.headers.get("content-encoding", "identity") != "identity"):
            raise OSError("예상과 다른 공개 자료 형식")
        if int(response.headers.get("content-length", 0)) > limit:
            raise OSError("공개 자료 크기 제한 초과")
        data = bytearray()
        for chunk in response.iter_raw():
            if budget:
                budget.remaining -= len(chunk)
            if monotonic() > deadline:
                raise TimeoutError("공개 자료 응답 시간 초과")
            if len(data) + len(chunk) > limit:
                raise OSError("공개 자료 크기 제한 초과")
            data.extend(chunk)
        if not data:
            raise OSError("공개 자료 응답이 비어 있습니다.")
        return bytes(data)


def _distance(page, site: _Site) -> float | None:
    if not site.coords or not page.get("coordinates"):
        return None
    y, x = site.coords
    point = page["coordinates"][0]
    return 111_195 * math.hypot(point["lat"] - y, (point["lon"] - x) * math.cos(math.radians(y)))


def _named(text: str, name: str) -> bool:
    # Ignore punctuation and word breaks, but not a different prefix or branch.
    pattern = r"[\W_]*".join(_key(name))
    return bool(re.search(r"(?<![^\W_])" + pattern + r"(?=$|[\W_]|실내|내부|전경|의\s)", text.casefold()))


def _match(page, site: _Site):
    title = page.get("title", "").removeprefix("File:")
    if not title or len(title) > 400 or not page.get("imageinfo"):
        return None
    info = page["imageinfo"][0]
    meta, mime = info.get("extmetadata", {}), info.get("mime")
    author, license_info = _field(meta, "Artist"), _license(meta)
    if not author or len(author) > 500 or author.casefold() in {"unknown", "unknown author"}:
        return None
    if not license_info or mime not in _TYPES:
        return None
    description = _field(meta, "ImageDescription")
    context = (title + " " + description).casefold()
    categories = _field(meta, "Categories").split("|")
    if site.reviewed:
        if title not in site.reviewed:
            return None
    else:
        distance = _distance(page, site)
        if distance is not None and not distance <= 75:
            return None
        if site.require_geo and distance is None:
            return None
        # Nearby shops often share a building. A pin with no brand identity
        # is not evidence, and a different named branch is a contradiction.
        if not any(_named(context, label) for label in site.spellings()) and (
            distance is None or distance > 25 or not site.brand
            or not _named(context, _BRANDS[site.brand])
            or re.search(r"[가-힣]{2,}점|\bbranch\b", context)
        ):
            return None
        if re.search(r"외관|외부|간판|입구|외벽|야경|전단지|메뉴판|상품|exterior|outside|fa[cç]ade|"
                     r"entrance|street view|logo\b|close[ -]?up|generated image", context):
            return None
    if re.search(r"평면도|배치도|floor[ _-]?plan", context):
        kind = "plan"
    elif site.reviewed or re.search(r"실내|내부|좌석|interior|inside|indoors|seating area", context) or any(
        category in categories for category in _INTERIORS
    ):
        kind = "video" if mime == "video/webm" else "photo"
    else:
        return None
    if (mime == "application/pdf" and kind != "plan") or (mime == "video/webm" and kind != "video"):
        return None
    if site.floor:
        stated = re.findall(r"(?<!\d)(지하\s*|b)?(\d{1,2})\s*(?:층|f\b|(?:st|nd|rd|th) floor)", context)
        if any(_level(site.floor) != ("b" if basement else "") + number for basement, number in stated):
            return None
        if kind == "plan" and not stated:
            return None
    source = info.get("descriptionurl")
    remote = info.get("thumburl") if kind == "photo" else info.get("url")
    if not _safe_url(source, False) or not _safe_url(remote, True):
        return None
    if unquote(urlsplit(source).path.removeprefix("/wiki/File:")).replace("_", " ") != title:
        return None
    if title.replace(" ", "_") not in unquote(urlsplit(remote).path).split("/"):
        return None
    if kind == "photo" and min(info.get("thumbwidth", 0), info.get("thumbheight", 0)) < 384:
        return None
    limit = {"video": 32, "photo": 16, "plan": 12}[kind] * _MIB
    if kind != "photo" and not 0 < info.get("size", 0) <= limit:
        return None
    return (kind, title, source, author, *license_info), remote, mime, limit


def _queries(site: _Site):
    if site.reviewed:
        yield {"titles": "|".join("File:" + title for title in site.reviewed)}
        return
    if site.category_only:
        yield {"generator": "search", "gsrnamespace": 6, "gsrlimit": 50,
               "gsrsearch": 'incategory:"' + "|".join(_INTERIORS) + '"'}
        return
    if not site.require_geo:
        terms = " OR ".join(f'"{label}"' for label in site.spellings())
        if site.label == "Prague Café Louvre":
            terms += " interior filetype:bitmap"
        yield {"generator": "search", "gsrnamespace": 6, "gsrlimit": 32, "gsrsearch": terms}
    if site.coords:
        lat, lon = site.coords
        yield {"generator": "geosearch", "ggsnamespace": 6, "ggslimit": 32,
               "ggsradius": 75, "ggscoord": f"{lat:.5f}|{lon:.5f}"}


def _pages(client, query, deadline):
    params = {
        "action": "query", "format": "json", "formatversion": 2, "prop": "imageinfo|coordinates",
        "iiprop": "url|mime|size|extmetadata", "iiurlwidth": 1280,
        "iiextmetadatafilter": "Artist|LicenseShortName|LicenseUrl|ImageDescription|Restrictions|Categories",
        **query,
    }
    data = json.loads(_read(client, _API, deadline, _MIB, "application/json", params))
    if "error" in data or "errors" in data or "query" not in data and "batchcomplete" not in data:
        raise OSError("공개 자료 검색을 완료할 수 없습니다.")
    return data.get("query", {}).get("pages", [])[:50]


def find_media(name: str, address: str, floor_label: str) -> list[Media]:
    """Collect several views. Keep successful files if another lookup or download fails."""
    site = _identify(name, address, floor_label)
    if not site:
        return []
    budget = _Budget(monotonic() + 15, _MAX_TOTAL)
    agent = (os.environ.get("EDT_COMMONS_USER_AGENT")
             or f"{SITE_NAME}/1.0 (http://localhost:4310/; Wikimedia license preview)")
    result, seen = [], set()
    error = None
    with httpx.Client(headers={"User-Agent": agent, "Accept-Encoding": "identity"},
                      follow_redirects=False, trust_env=False) as client:
        for query in _queries(site):
            if len(result) >= _MAX_FILES or budget.exhausted():
                break
            try:
                pages = _pages(client, query, budget.deadline)
            except (OSError, httpx.HTTPError, ValueError, KeyError, AttributeError, TypeError, IndexError) as exc:
                error = exc
                if isinstance(exc, httpx.HTTPStatusError) and exc.response.status_code == 429:
                    break
                continue
            matches = []
            for page in pages:
                try:
                    if matched := _match(page, site):
                        matches.append(matched)
                except (ValueError, KeyError, AttributeError, TypeError, IndexError):
                    continue  # A malformed record must not hide other licensed views.
            for fields, remote, mime, limit in sorted(matches, key=lambda m: (m[0][0] == "photo", m[0][1])):
                if len(result) >= _MAX_FILES or budget.exhausted():
                    break
                if fields[2] in seen:
                    continue
                seen.add(fields[2])
                budget.attempts += 1
                try:
                    payload = _read(client, remote, budget.deadline, min(budget.remaining, limit), mime, budget=budget)
                except (OSError, httpx.HTTPError, ValueError) as exc:
                    error = exc
                    if isinstance(exc, httpx.HTTPStatusError) and exc.response.status_code == 429:
                        if result:
                            return result
                        raise OSError("위키미디어 공용 자료 조회 한도를 초과했습니다.") from exc
                else:
                    result.append(Media(*fields, payload, _TYPES[mime]))
    if error and not result:
        raise OSError("위키미디어 공용 자료를 가져올 수 없습니다.") from error
    return result
