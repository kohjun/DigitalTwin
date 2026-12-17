from zipfile import ZipFile

import pytest
from edt_api import place_index
from edt_api.place_index import build_index, search_places

HEADER = "상호명,지점명,도로명주소,지번주소,위도,경도,층정보,상권업종소분류명,상권업종대분류명,법정동명\n"
CAFE = "가상커피,역앞점,연습시 서쪽로 8,,37.501,127.00,2,카페,음식,연습동\n"
HALL = "연습홀,,연습시 동쪽길 12,,37.505,127.00,3층,예식장,시설관리,연습동\n"


@pytest.fixture(autouse=True)
def isolated(monkeypatch, tmp_path):
    monkeypatch.setenv("EDT_PLACE_INDEX", str(tmp_path / "places.sqlite3"))
    monkeypatch.delenv("EDT_PLACE_CSV", raising=False)
    yield
    place_index._csv_index.cache_clear()


def test_verified_site_has_distinct_room_dimensions_and_site_coordinates():
    site = search_places("COEX")[0]
    room, = search_places("코엑스 301호")
    assert site["name"] == "코엑스" and "width_m" not in site
    assert room["floor_label"] == "3층" and (room["width_m"], room["depth_m"]) == (12.7, 17.9)
    assert room["latitude"] == site["latitude"] and "대표 좌표" in room["source_label"]
    assert search_places("코엑스301호") == search_places("COEX301") == [room]
    assert search_places("서울시 강남구 영동대로 513")[0] == site
    assert "킨텍스" in search_places("kintex")[0]["name"]
    assert search_places("서울숲")[0]["category"] == "outdoor"
    assert search_places("동대문 디자인 플라자") == search_places("ddp")
    assert search_places("아무 결과도 없을 때") == []


def test_official_zip_one_file_per_region_can_be_searched_offline(tmp_path):
    archive = tmp_path / "release.zip"
    with ZipFile(archive, "w") as data:
        data.writestr("시도별/연습.csv", (HEADER + CAFE).encode("utf-8-sig"))
        data.writestr("다른시도.csv", HEADER + HALL + CAFE)
        data.writestr("필드설명.pdf", b"")
    assert build_index(archive, tmp_path / "places.sqlite3") == 3
    archive.unlink()
    match, = search_places("연습동 카페")
    assert match == {
        "name": "가상커피 역앞점", "address": "연습시 서쪽로 8", "latitude": 37.501, "longitude": 127.,
        "floor_label": "2층", "source_label": "소상공인시장진흥공단 상가(상권)정보", "category": "cafe",
    }
    assert search_places("서쪽로 8") == search_places("가상 커피") == [match]
    assert search_places("가상커피역앞점") == [match]
    assert search_places("서쪽로 33") == []
    assert search_places("가상커피 OR 1=1") == []
    assert search_places("역앞 연습홀") == []
    assert search_places("동쪽길")[0]["floor_label"] == "3층"


def test_location_matches_within_one_km_by_distance_and_filters_name(monkeypatch, tmp_path):
    places = tmp_path / "시범.csv"
    places.write_text(HEADER + HALL + CAFE, encoding="utf-8")
    monkeypatch.setenv("EDT_PLACE_CSV", str(places))
    close = search_places("", 37.5, 127.)
    assert [p["name"] for p in close] == ["가상커피 역앞점", "연습홀"]
    assert search_places("연습홀", 37.5, 127.) == close[1:]
    assert search_places("", 37.494, 127.) == close[:1]
    assert search_places("", 37.48, 127.) == []
    assert search_places("킨텍스", 37.48, 127.) == []


def test_csv_directory_bad_records_optional_fields_and_reload(monkeypatch, tmp_path):
    places = tmp_path / "일부.csv"
    places.write_text(
        "상호명,지번주소,위도,경도\n"
        '"모임, 파티룸",가상동 1,37,127\n'
        "모임2,가상동 2,,127\n모임3,가상동 3,nan,127\n모임4,가상동 4,127,37\n"
        "모임5,가상동 5,inf,127\n모임6,가상동 6,37,\n모임7,가상동 7\n",
        encoding="utf-8",
    )
    monkeypatch.setenv("EDT_PLACE_CSV", str(tmp_path))
    match, = search_places("모임")
    assert match["category"] == "party" and match["floor_label"] == ""
    assert match["address"] == "가상동 1"
    (tmp_path / "두번째.csv").write_text(HEADER + HALL, encoding="utf-8")
    assert search_places("연습홀")[0]["address"] == "연습시 동쪽길 12"
    places.write_text(HEADER + CAFE, encoding="utf-8")
    assert search_places("모임") == []
    assert search_places("역앞점")[0]["category"] == "cafe"


def test_rejected_refresh_keeps_previous_index_and_limits_results(tmp_path, monkeypatch):
    source, index = tmp_path / "data.csv", tmp_path / "places.sqlite3"
    source.write_text(HEADER + "".join(CAFE.replace("역앞점", f"역앞{i}점") for i in range(12)), encoding="utf-8")
    build_index(source, index)
    source.write_text("invalid\n", encoding="utf-8")
    with pytest.raises(ValueError, match="위도"):
        build_index(source, index)
    monkeypatch.setattr(place_index, "_MAX_BYTES", 4)
    with pytest.raises(ValueError, match="크기"):
        build_index(source, index)
    assert len(search_places("역앞")) == 8
    monkeypatch.setenv("EDT_PLACE_CSV", str(source))
    assert search_places("역앞") == []
    assert search_places("킨텍스")[0]["name"] == "킨텍스 제1전시장"


@pytest.mark.parametrize("args", [
    ("",), ("***",), ("*" * 230,), ("코엑스", 37.), ("", 127., 37.),
    ("", float("nan"), 127.), ("", 37., float("inf")),
])
def test_invalid_input_cannot_return_unrelated_matches(args):
    assert search_places(*args) == []
