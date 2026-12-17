"""No tests access a map service, even for short links."""

from unittest.mock import MagicMock

import pytest
from edt_api import place_links
from edt_api.place_links import PlaceQuery, parse_place_query


@pytest.fixture(autouse=True)
def connection(monkeypatch):
    fake = MagicMock()
    monkeypatch.setattr(place_links, "HTTPSConnection", fake)
    return fake


@pytest.mark.parametrize(("raw", "expected"), [
    ("  조인어스   파티룸  ", PlaceQuery("조인어스 파티룸")),
    ("서울시 강남구 테헤란로 123, 4층", PlaceQuery("서울시 강남구 테헤란로 123, 4층")),
    ("37.5555, 126.9", PlaceQuery("", 37.5555, 126.9)),
    ("-90 -180", PlaceQuery("", -90, -180)),
    ("행사장 90,180", PlaceQuery("행사장", 90, 180)),
    ("0,0", PlaceQuery("", 0, 0)),
    ("37.5,127.1 연회장", PlaceQuery("연회장", 37.5, 127.1)),
    ("https://map.naver.com/p/entry/place/123?c=15.0,0,0,0,dh",
     PlaceQuery("", None, None, "네이버 지도 장소 123", True)),
    ("https://map.naver.com/p/search/조인어스%20홀/place/8506",
     PlaceQuery("조인어스 홀", None, None, "네이버 지도 장소 8506", True)),
    ("[네이버 지도]\n조인어스\n서울 송파구\nhttps://m.place.naver.com/restaurant/321/home",
     PlaceQuery("조인어스", None, None, "네이버 지도 장소 321", True, "서울 송파구")),
    ("[네이버지도]\r\n가든 홀\r\n\r\n경기 고양시 시범로 1-2, 3층\r\nhttps://map.naver.com/p/entry/place/42",
     PlaceQuery("가든 홀", reference="네이버 지도 장소 42", is_link=True, address="경기 고양시 시범로 1-2, 3층")),
    ("[네이버 지도]\n가든 홀\n영업시간 09:00\nhttps://map.naver.com/p/entry/place/42",
     PlaceQuery("가든 홀", reference="네이버 지도 장소 42", is_link=True)),
    ("[네이버 지도]\n가든 홀\nhttps://map.naver.com/p/entry/place/42\n서울 중구 다른길 3",
     PlaceQuery("가든 홀", reference="네이버 지도 장소 42", is_link=True)),
    ("[네이버 지도]\n가든 홀\n서울 중구 다른길 3\nhttps://maps.google.com/?q=다른곳",
     PlaceQuery("가든 홀", reference="구글 지도", is_link=True)),
    ("place.naver.com/place/32?x=126.6&y=37.1",
     PlaceQuery("", 37.1, 126.6, "네이버 지도 장소 32", True)),
    ("https://map.naver.com/local/siteview.naver?code=40239",
     PlaceQuery("", None, None, "네이버 지도 장소 40239", True)),
    ("https://map.naver.com/p/entry/place/56?lat=0&lon=0&name=카페",
     PlaceQuery("카페", 0, 0, "네이버 지도 장소 56", True)),
    ("https://www.google.com/maps/place/Party+Hall/@37,126,17z/data=!4m2!3d37.5!4d127.1!16sg",
     PlaceQuery("Party Hall", 37.5, 127.1, "구글 지도", True)),
    ("https://maps.google.co.kr/?q=37.123%2C%20127.456",
     PlaceQuery("", 37.123, 127.456, "구글 지도", True)),
    ("https://www.google.co.kr/maps/@37.45,126.92,17z",
     PlaceQuery("", 37.45, 126.92, "구글 지도", True)),
    ("https://google.com/maps/search/?api=1&query=%EC%84%9C%EC%9A%B8&query_place_id=ABC",
     PlaceQuery("서울", None, None, "구글 지도 장소 ABC", True)),
    ("https://google.com/maps/place/37.1,126.7/@37.5,127.9,13z",
     PlaceQuery("", 37.1, 126.7, "구글 지도", True)),
])
def test_direct_query_never_connects(raw, expected, connection):
    assert parse_place_query(raw) == expected
    connection.assert_not_called()


@pytest.mark.parametrize("raw", [
    "", "   ", "91,127", "-91,0", "37,180.1", "37,-181", "nan,0", "37.1,abc", "37.1,", "37,2,1",
    "https://maps.google.com/?q=0,181", "https://www.google.com/maps/@90.001,127,18z",
    "https://map.naver.com/p/entry/place/123?x=200&y=10", "https://example.com/location",
    "https://maps.app.goo.gl.evil.example/ABC", "https://naver.me@127.0.0.1/long",
    "https://user@naver.me/abc", "https://naver.me:8080/ab", "https://goo.gl/url",
    "https://naver.me/a/b", "https://naver.me/a%2fb", "https://naver.me/%0d%0a", "https://naver.me/",
    "file:///tmp/a", "ftp://map.naver.com/p/entry/place/123", "http://naver.me/test",
    "https://www.google.com/search?q=cafe", "https://maps.app.goo.gl/a https://naver.me/b",
    "https://map.naver.com/p/entry/place/33?lat=10", "https://maps.google.com/?q=Zero%00",
    "https://maps.google.com/?q=Name&query_place_id=%0D", "https://map.naver.com/p/search/%zz",
    "a" * 4097, "\x00장소",
    "[네이버 지도]\n가든 홀\n서울 " + "긴" * 300 + "\nhttps://naver.me/aBc",
])
def test_invalid_values_rejected_without_network(raw, connection):
    with pytest.raises(ValueError, match="[가-힣]"):
        parse_place_query(raw)
    connection.assert_not_called()


@pytest.mark.parametrize(("host", "path", "target", "name"), [
    ("naver.me", "/Axyz9", "https://map.naver.com/p/search/파티룸/place/12", "파티룸"),
    ("maps.app.goo.gl", "/Bxyz8", "https://maps.google.com/?q=테라스", "테라스"),
    ("goo.gl", "/maps/Bxyz8", "https://www.google.com/maps/place/야외+정원", "야외 정원"),
])
def test_short_link_only_requests_redirect_header(host, path, target, name, connection):
    response = connection.return_value.getresponse.return_value.__enter__.return_value
    response.status = 302
    response.getheader.return_value = target
    assert parse_place_query(f"https://{host}{path}?share=secret#tracking").name == name
    connection.assert_called_once_with(host, timeout=2)
    connection.return_value.request.assert_called_once_with("HEAD", path)
    connection.return_value.close.assert_called_once()
    response.getheader.assert_called_once_with("Location")
    response.read.assert_not_called()


@pytest.mark.parametrize("target", [
    None, "https://127.0.0.1/q", "https://naver.me/again", "https://maps.app.goo.gl/other",
    "https://google.com/maps/place/다른곳", "https://map.naver.com:443@localhost/search/different",
])
def test_unusable_short_destination_preserves_user_hint(target, connection):
    response = connection.return_value.getresponse.return_value.__enter__.return_value
    response.status = 301
    response.getheader.return_value = target
    result = parse_place_query("[네이버지도]\n가든 홀\n서울 강남구 1층\nhttps://naver.me/A1")
    assert result == PlaceQuery(name="가든 홀", reference="네이버 지도 단축 링크",
                                is_link=True, address="서울 강남구 1층")
    connection.assert_called_once()
    connection.return_value.request.assert_called_once_with("HEAD", "/A1")


def test_short_link_timeout_returns_unresolved_place(connection):
    connection.return_value.request.side_effect = TimeoutError
    assert parse_place_query("https://maps.app.goo.gl/opaque") == PlaceQuery(
        reference="구글 지도 단축 링크", is_link=True)
    connection.return_value.close.assert_called_once()


def test_shared_address_survives_short_link_redirect(connection):
    response = connection.return_value.getresponse.return_value.__enter__.return_value
    response.status = 302
    response.getheader.return_value = "https://map.naver.com/p/entry/place/23?address=다른주소"
    query = parse_place_query("[네이버 지도]\n가든 홀\n서울 성동구 새길 1\nhttps://naver.me/abc")
    assert query == PlaceQuery("가든 홀", reference="네이버 지도 장소 23", is_link=True, address="서울 성동구 새길 1")
