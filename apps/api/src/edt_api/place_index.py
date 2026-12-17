"""Local Korean business search using public place attributes and select published room sizes.

Source: https://www.data.go.kr/data/15083033/fileData.do (소상공인시장진흥공단, 이용허락범위 제한 없음).
Run python -m edt_api.place_index <quarterly ZIP, CSV or directory> [index.sqlite3].
No user queries or coordinates leave the server.
"""

import argparse
import csv
import io
import logging
import math
import os
import re
import sqlite3
import unicodedata
from contextlib import closing
from functools import lru_cache
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Lock
from zipfile import BadZipFile, ZipFile

from .settings import REPO_ROOT

DEFAULT_INDEX = REPO_ROOT / "var" / "places" / "korea.sqlite3"
_SOURCE = "소상공인시장진흥공단 상가(상권)정보"
_MAX_BYTES = 3 * 1024**3
_MAX_FILES = 64
_MAX_ROWS = 4_000_000
_NONWORD = re.compile(r"[\W_]+")
_log = logging.getLogger(__name__)
_cache_lock = Lock()


def _key(text: str) -> str:
    return _NONWORD.sub("", unicodedata.normalize("NFKC", text).casefold())


def _pairs(word: str):
    # Korean names and districts are frequently only two characters long.
    return (word[i:i + 2] for i in range(len(word) - 1))


def _template(name, industry, group):
    if "파티" in name or "파티룸" in industry:
        return "party"
    if "도서관" in name or "서점" in industry or "교보문고" in name:
        return "reading"
    if "카페" in industry or "카페" in name or "커피" in name or industry in {"제과점", "빵/도넛"}:
        return "cafe"
    if "캠핑장" in industry or "야영장" in industry:
        return "outdoor"
    if group == "음식" or "음식" in industry or "식당" in name:
        return "restaurant"
    if any(tag in name for tag in ("웨딩", "컨벤션", "연회", "호텔", "예식장", "공연장")):
        return "hall"
    return "studio"


def _rows(stream):
    def bounded_lines():
        with io.TextIOWrapper(stream, encoding="utf-8-sig", newline="") as text:
            while line := text.readline(32769):
                if len(line) > 32768:
                    raise ValueError("상가정보 CSV 한 행이 너무 깁니다.")
                yield line

    reader = csv.reader(bounded_lines(), strict=True)
    fields = {name.strip(): i for i, name in enumerate(next(reader, []))}
    if not {"상호명", "위도", "경도"} <= fields.keys() or not {"도로명주소", "지번주소"} & fields.keys():
        raise ValueError("상가정보 CSV의 상호명, 주소, 위도, 경도 열을 확인하세요.")
    name, branch, road, plot, floor, lat, lon, industry, group, district = (
        fields.get(key, -1) for key in (
            "상호명", "지점명", "도로명주소", "지번주소", "층정보", "위도", "경도",
            "상권업종소분류명", "상권업종대분류명", "법정동명",
        )
    )
    for line in reader:
        if len(line) != len(fields) or not line or not line[name].strip():
            continue
        line.append("")  # absent optional columns use -1
        try:
            y, x = float(line[lat]), float(line[lon])
        except ValueError:
            continue
        if not (32 <= y <= 39 and 124 <= x <= 132):
            continue
        label = line[name].strip()
        if line[branch].strip() and line[branch].strip() not in label:
            label += " " + line[branch].strip()
        addr = line[road].strip() or line[plot].strip()
        level = line[floor].strip()
        if level.isdecimal():
            level += "층"
        if not addr or len(label) > 200 or len(addr) > 300 or len(level) > 40:
            continue
        if not (label + addr + level).isprintable() or len(line[district]) > 64:
            continue
        category = _template(label, line[industry], line[group])
        search = " ".join((_key(label), _key(addr), _key(line[district]), _key(line[industry][:40])))
        yield label, addr, category, y, x, level, search


def _read(source: Path):
    if source.suffix.lower() == ".zip" and source.is_file():
        with ZipFile(source) as archive:
            files = [f for f in archive.infolist() if f.filename.lower().endswith(".csv")]
            if not 0 < len(files) <= _MAX_FILES or sum(f.file_size for f in files) > _MAX_BYTES:
                raise ValueError("ZIP의 CSV 파일 수 또는 압축 해제 크기를 확인하세요.")
            for member in files:
                with archive.open(member) as stream:
                    yield from _rows(stream)
    else:
        paths = sorted(source.glob("*.csv")) if source.is_dir() else [source]
        if not 0 < len(paths) <= _MAX_FILES or sum(p.stat().st_size for p in paths) > _MAX_BYTES:
            raise ValueError("CSV 파일 수 또는 크기를 확인하세요.")
        for path in paths:
            if not path.is_file() or path.suffix.lower() != ".csv":
                raise ValueError("상가정보 CSV를 지정하세요.")
            with path.open("rb") as stream:
                yield from _rows(stream)


def build_index(source: Path, target: Path) -> int:
    """Stream the official release once. Publish only a complete, searchable index."""
    if target.suffix.lower() != ".sqlite3":
        raise ValueError("출력 파일은 .sqlite3 확장자를 사용하세요.")
    target.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=target.parent) as scratch:
        staging = Path(scratch) / "places.sqlite3"
        with closing(sqlite3.connect(staging)) as db:
            db.executescript("""
                CREATE TABLE places(name, address, category, latitude REAL, longitude REAL, floor, search);
                CREATE VIRTUAL TABLE words USING fts5(pairs, content='', columnsize=0, detail=none);
            """)
            count = 0
            for count, row in enumerate(_read(source), 1):
                if count > _MAX_ROWS:
                    raise ValueError("상가정보 행 수를 확인하세요.")
                db.execute("INSERT INTO places VALUES(?,?,?,?,?,?,?)", row)
                terms = " ".join(pair for word in row[-1].split() for pair in _pairs(word))
                db.execute("INSERT INTO words(rowid,pairs) VALUES(?,?)", (count, terms))
            if not count:
                raise ValueError("검색할 수 있는 상가정보가 없습니다.")
            db.execute("CREATE INDEX nearby ON places(latitude, longitude)")
            db.commit()
        staging.replace(target)
        return count


# Representative site coordinates from Wikidata (CC0, Q ids below). Room dimensions are
# the venue's listed usable spans, not wall geometry. No photos or room plans are copied.
# https://business.coex.co.kr/meeting-room/conference-room-3f/
# https://business.coex.co.kr/meeting-room/conference-room-4f/
_SITES = (
    ("킨텍스 제1전시장", "경기도 고양시 일산서구 킨텍스로 217-60", "hall", 37.668889, 126.745556, "KINTEX", 484665),
    ("코엑스", "서울특별시 강남구 영동대로 513", "hall", 37.511944, 127.058889, "COEX", 490387),
    ("서울숲", "서울특별시 성동구 뚝섬로 273", "outdoor", 37.544625, 127.039844, "Seoul Forest", 483014),
    ("동대문디자인플라자", "서울특별시 중구 을지로 281", "hall", 37.5669, 127.0094, "DDP", 5295847),
    ("세종문화회관", "서울특별시 종로구 세종대로 175", "hall", 37.5725, 126.9756, "Sejong Center", 496974),
    ("벡스코", "부산광역시 해운대구 APEC로 55", "hall", 35.169135, 129.136288, "BEXCO", 626126),
    ("올림픽공원", "서울특별시 송파구 올림픽로 424", "outdoor", 37.520278, 127.1225, "Olympic Park", 486694),
)


def _sites():
    from .place_sources import LIBRARY

    for name, address, category, lat, lon, alias, qid in _SITES:
        site = {"name": name, "address": address, "category": category, "latitude": lat, "longitude": lon,
                "floor_label": "", "source_label": f"위키데이터 Q{qid} · 단지 대표 좌표"}
        yield site, alias
        if name == "코엑스":
            yield {
                **site, "name": LIBRARY, "category": "reading",
                "source_label": "스타필드 코엑스몰 · 단지 대표 좌표(위키데이터) · 열람 구역 추정",
            }, "Starfield Library COEX 코엑스 별마당도서관"
            for room, w, d in [(300, 14., 18.), (301, 12.7, 17.9), (402, 16.9, 16.5), (403, 8., 16.)]:
                yield {
                    **site, "name": f"코엑스 컨퍼런스룸(남) {room}호", "floor_label": f"{room // 100}층",
                    "width_m": w, "depth_m": d,
                    "source_label": "코엑스 공개 실사용 규격 · 단지 대표 좌표(위키데이터)",
                }, f"{alias}{room}호 코엑스{room}호"


@lru_cache(maxsize=1)
def _csv_index(source: Path, generation: tuple):
    folder = TemporaryDirectory(prefix="groundplan-places-", ignore_cleanup_errors=True)
    db = Path(folder.name) / "places.sqlite3"
    build_index(source, db)
    return db, folder


def _index():
    if csv_path := os.getenv("EDT_PLACE_CSV"):
        source = Path(csv_path)
        files = sorted(source.glob("*.csv")) if source.is_dir() else [source]
        if len(files) > _MAX_FILES:
            raise ValueError("CSV 파일 수를 확인하세요.")
        generation = tuple((p.name, p.stat().st_mtime_ns, p.stat().st_size) for p in files)
        with _cache_lock:
            return _csv_index(source, generation)
    return Path(os.getenv("EDT_PLACE_INDEX") or DEFAULT_INDEX), None


def _businesses(words: list[str], lat: float | None, lon: float | None):
    path, _cache = _index()
    if not path.is_file():
        return
    # Match bigrams in the inverted index, then verify whole terms against the original
    # normalized text. Bind every value, and keep punctuation out of FTS syntax.
    pairs = {f'"{pair}"' for word in words for pair in _pairs(word)}
    table, clauses, args = "places", [], []
    order = ""
    if lat is not None:
        # Bound the candidate set around the pin. The caller checks the final distance.
        clauses.append("latitude BETWEEN ? AND ? AND longitude BETWEEN ? AND ?")
        args.extend((lat - .0091, lat + .0091, lon - .012, lon + .012))
        order = " ORDER BY (latitude-?)*(latitude-?) + (longitude-?)*(longitude-?)*?"
    elif pairs:
        table = "words JOIN places ON places.rowid = words.rowid"
        clauses.append("words MATCH ?")
        args.append(" ".join(sorted(pairs)))
    else:
        return
    for word in words:
        clauses.append("instr(search, ?)")
        args.append(word)
    if lat is not None:
        args.extend((lat, lat, lon, lon, math.cos(math.radians(lat))**2))
    # On a crowded city block, shortlist the nearest rows in the coordinate index
    # before fetching full business records.
    shortlist = "SELECT places.rowid FROM " + table + " WHERE " + " AND ".join(clauses) + order
    sql = ("SELECT name,address,category,latitude,longitude,floor FROM places "
           "WHERE rowid IN (" + shortlist + " LIMIT 200)")
    with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)) as db:
        for name, address, category, y, x, floor in db.execute(sql, args):
            yield {"name": name, "address": address, "category": category, "latitude": y, "longitude": x,
                   "floor_label": floor, "source_label": _SOURCE}


def search_places(query: str, latitude: float | None = None, longitude: float | None = None) -> list[dict]:
    """Return up to eight textual matches, restricted to 1 km when a pin is supplied."""
    if len(query) > 200 or (latitude is None) != (longitude is None):
        return []
    if latitude is not None and not (31 < latitude < 40 and 123 < longitude < 133):
        return []
    words = [w for part in query.split() if (w := _key(part))]
    if not words and (query.strip() or latitude is None):
        return []
    if len(words) > 1 and words[0] in {"서울시", "인천시", "부산시", "대전시", "대구시", "울산시"}:
        words[0] = words[0][:2]
    joined = "".join(words)
    candidates = []
    for place, alias in _sites():
        searchable = " ".join(map(_key, (place["name"], alias, place["address"])))
        if all(w in searchable for w in words):
            candidates.append(place)
    try:
        candidates.extend(_businesses(words, latitude, longitude))
    except (BadZipFile, csv.Error, OSError, ValueError, sqlite3.Error):
        _log.exception("상가정보 색인을 확인하세요.")

    ranked = []
    for place in candidates:
        distance = 0
        if latitude is not None:
            dx = (place["longitude"] - longitude) * math.cos(math.radians(latitude))
            distance = 111_195 * math.hypot(dx, place["latitude"] - latitude)
            if distance > 1000:
                continue
        name = _key(place["name"])
        rank = (distance, place["source_label"] == _SOURCE, name != joined,
                not name.startswith(joined), joined not in name, len(name))
        ranked.append((rank, place))
    seen, results = set(), []
    for _, place in sorted(ranked, key=lambda item: item[0]):
        ident = (place["name"], place["address"], place["floor_label"])
        if ident not in seen:
            results.append(place)
            seen.add(ident)
            if len(results) == 8:
                break
    return results


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("target", nargs="?", type=Path, default=DEFAULT_INDEX)
    args = parser.parse_args()
    print(f"{build_index(args.source, args.target):,}개 장소 · {args.target}")
