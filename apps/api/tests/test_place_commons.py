"""No external calls. Exercise Commons search, filtering and bounded transport."""

import json
from urllib.parse import quote

import httpx
import pytest
from edt_api import place_commons as commons

SITE = "별마당도서관 코엑스점"
ADDR = "서울특별시 강남구 영동대로 513"
PUBLIC_NAME = "가상카페 강남연습점"
PUBLIC_ADDR = "서울특별시 강남구 연습로 123"
SAMPLE = {"name": PUBLIC_NAME, "address": PUBLIC_ADDR, "floor_label": "3층"}


def page(title="별마당도서관.jpg", mime="image/jpeg", description="Starfield Library at COEX (2nd floor)"):
    encoded = quote(title.replace(" ", "_"))
    source = "https://commons.wikimedia.org/wiki/File:" + encoded
    media = "https://upload.wikimedia.org/wikipedia/commons/a/ab/" + encoded
    info = {
        "descriptionurl": source, "url": media, "mime": mime, "size": 128,
        "thumburl": "https://thumb.wikimedia.org/wikipedia/commons/thumb/a/ab/"
                    + encoded + "/1280px-" + encoded,
        "thumbwidth": 1280, "thumbheight": 960,
        "extmetadata": {
            "Artist": {"value": '<a href="https://example.org">홍 &amp; 김</a>'},
            "ImageDescription": {"value": description},
            "LicenseShortName": {"value": "CC BY-SA 4.0"},
            "LicenseUrl": {"value": "https://creativecommons.org/licenses/by-sa/4.0"},
        },
    }
    return {"title": "File:" + title, "imageinfo": [info]}


@pytest.fixture
def api(monkeypatch):
    trace = []
    monkeypatch.setattr(commons, "search_places", lambda name: [SAMPLE] if name == PUBLIC_NAME else [])
    client = httpx.Client

    def setup(pages, status=200, size=10, failed=False):
        def send(request):
            trace.append(request)
            if failed:
                raise httpx.ReadTimeout("no response", request=request)
            if request.url.host == "commons.wikimedia.org":
                result = {"query": {"pages": pages}} if pages is not None else {"error": {"code": "timeout"}}
                return httpx.Response(status, headers={"content-type": "application/json"},
                                      stream=httpx.ByteStream(json.dumps(result).encode()))
            assert request.url.host in {"upload.wikimedia.org", "thumb.wikimedia.org"}
            mime = {"webm": "video/webm", "png": "image/png", "pdf": "application/pdf"}.get(
                request.url.path.split(".")[-1], "image/jpeg")
            return httpx.Response(200, headers={"content-type": mime, "content-length": str(size)},
                                  stream=httpx.ByteStream(b"media-test"))

        def factory(**kwargs):
            assert not kwargs["follow_redirects"] and not kwargs["trust_env"]
            return client(transport=httpx.MockTransport(send), **kwargs)

        monkeypatch.setattr(commons.httpx, "Client", factory)
        return trace

    return setup


def test_coex_credit_and_same_floor_only(api):
    calls = api([page()])
    item, = commons.find_media(SITE, ADDR, "2층")
    assert item.author == "홍 & 김" and item.license == "CC BY-SA 4.0"
    assert item.license_url == "https://creativecommons.org/licenses/by-sa/4.0/"
    assert item.url.startswith("https://commons.wikimedia.org/wiki/File:")
    assert item.payload == b"media-test" and item.suffix == ".jpg" and item.kind == "photo"
    assert len(calls) == 2
    assert commons.find_media(SITE, ADDR, "지하2층") == []
    assert len(calls) == 3


@pytest.mark.parametrize(("name", "title", "mime", "kind"), [
    ("차프라 성심성당", "Sacred Heart Church interior at Chapra in Nadia District.webm", "video/webm", "video"),
    ("옥스퍼드 세인트 메리 대학 교회", "Floor plan University Church of St Mary the Virgin (Oxford).png",
     "image/png", "plan"),
    ("리토벨 성 필립과 야고보 교회", "Church of Saints Philip and James (Litovel) floor plan.png",
     "image/png", "plan"),
])
def test_reviewed_plan_and_video_require_the_exact_source(api, name, title, mime, kind):
    calls = api([page(title, mime, ""), page("Unrelated interior.webm", "video/webm", "")])
    assert commons.find_media(name, "서울특별시 강남구", "") == []
    assert not calls
    item, = commons.find_media(name, "", "")
    assert calls[0].url.params["titles"] == "File:" + title
    assert item.kind == kind and item.title == title
    assert "thumb" not in calls[1].url.path and len(calls) == 2
    if kind == "plan":
        assert commons.find_media(name, "", "2층") == []


def test_public_business_name_only_filter_exteriors_and_unrelated_media(api):
    calls = api([
        page("다른지점.jpg", description="가상카페 서울역점 내부"),
        page("건물.jpg", description=PUBLIC_NAME + " 입구에서 촬영한 외관"),
        page("간판.jpg", description=PUBLIC_NAME),
        page("사진.jpg", description=PUBLIC_NAME + " 내부 전경"),
        page("구조.png", "image/png", PUBLIC_NAME + " 3층 평면도"),
        page("영상.webm", "video/webm", PUBLIC_NAME + " 3층 실내"),
    ])
    found = commons.find_media(PUBLIC_NAME, PUBLIC_ADDR, "3층")
    assert {(m.kind, m.suffix) for m in found} == {("photo", ".jpg"), ("plan", ".png"), ("video", ".webm")}
    assert len(calls) == 4
    assert calls[0].url.params["gsrsearch"] == f'"{PUBLIC_NAME}"'
    assert all("연습로" not in str(r.url.params.items()) and "3층" not in str(r.url.params.items()) for r in calls)


def test_cafe_alias_uses_live_search_and_does_not_pin_a_filename(api):
    p = page("Prague Café Louvre Interior 8.jpg", description="Café Louvre in Prague")
    metadata = p["imageinfo"][0]["extmetadata"]
    metadata["LicenseShortName"]["value"] = "CC0"
    metadata["LicenseUrl"]["value"] = "http://creativecommons.org/publicdomain/zero/1.0/deed.en"
    calls = api([p, page("Another café in Prague.jpg", description="Interior")])
    result, = commons.find_media("프라하 카페 루브르", "", "")
    assert result.title == "Prague Café Louvre Interior 8.jpg"
    assert result.license_url == "https://creativecommons.org/publicdomain/zero/1.0/"
    assert "Prague Café Louvre" in calls[0].url.params["gsrsearch"]


@pytest.mark.parametrize(("name", "address"), [
    ("별마당도서관", "경기도 수원시 장안구"), (SITE, "서울특별시 강남구 영동대로 5130"),
    ("37.1234, 127.5678", ""), ("우리 집", "자택"), (PUBLIC_NAME, "다른 지점 주소"),
    ("https://not-commons.example/test", ""), ("홍길동의 회의실", ""),
])
def test_private_text_and_mismatching_branches_never_leave_the_server(api, name, address):
    calls = api([page()])
    assert not commons.find_media(name, address, "")
    assert calls == []


@pytest.mark.parametrize(("key", "value"), [
    ("Artist", ""), ("LicenseShortName", "CC BY-NC 4.0"), ("LicenseShortName", "CC BY-ND 4.0"),
    ("LicenseUrl", "https://creativecommons.org.evil.test/licenses/by-sa/4.0"),
    ("LicenseUrl", "https://creativecommons.org/licenses/by/4.0/"), ("Restrictions", "trademark"),
])
def test_incomplete_or_inconsistent_rights_prevent_download(api, key, value):
    p = page()
    p["imageinfo"][0]["extmetadata"][key] = {"value": value}
    calls = api([p])
    assert not commons.find_media(SITE, ADDR, "")
    assert len(calls) == 1


@pytest.mark.parametrize("url", [
    "http://upload.wikimedia.org/wikipedia/commons/별마당도서관.jpg",
    "https://upload.wikimedia.org@bad.example/wikipedia/commons/별마당도서관.jpg",
    "https://upload.wikimedia.org/wikipedia/commons/%2e%2e/별마당도서관.jpg",
    "https://thumb.wikimedia.org/wikipedia/commons/thumb/a/ab/different.jpg",
])
def test_media_download_is_restricted_to_the_exact_file_on_fixed_hosts(api, url):
    p = page()
    p["imageinfo"][0]["thumburl"] = url
    calls = api([p])
    assert not commons.find_media(SITE, ADDR, "")
    assert len(calls) == 1


@pytest.mark.parametrize("error", [{"status": 302}, {"status": 429}, {"failed": True}, {"size": 16 * 1024**2 + 1}])
def test_network_failure_and_size_limit_are_distinct_from_zero_results(api, error):
    api([page()], **error)
    with pytest.raises(OSError):
        commons.find_media(SITE, ADDR, "")


def test_api_level_errors_and_valid_empty_search(api):
    api(None)
    with pytest.raises(OSError):
        commons.find_media(SITE, ADDR, "")
    api([])
    assert commons.find_media(SITE, ADDR, "") == []


def _korean(item, license_name="CC BY-SA 2.0 kr", code="by-sa"):
    meta = item["imageinfo"][0]["extmetadata"]
    meta["LicenseShortName"] = {"value": license_name}
    meta["LicenseUrl"] = {"value": f"https://creativecommons.org/licenses/{code}/2.0/kr/deed.ko"}
    return item


def test_branch_spacing_korean_license_venue_category_and_deduplication(api, monkeypatch):
    record = {"name": "투썸플레이스청원오창 호수공원점", "address": "충청북도 청주시 청원구 오창읍 과학산업2로 373",
              "latitude": 36.7155828173999, "longitude": 127.422576796223, "floor_label": ""}
    monkeypatch.setattr(commons, "search_places", lambda _: [record])
    photos = [_korean(page(f"투썸플레이스 청원오창호수공원점 {i}.jpg", description="A Twosome Place in Cheongju."))
              for i in range(1, 4)]
    for item in photos:
        item["imageinfo"][0]["extmetadata"]["Categories"] = {"value": "Interiors of cafés in South Korea"}
    calls = api([*photos, photos[0], page("투썸플레이스 청주점 내부.jpg"), page("상품.jpg")])
    result = commons.find_media(record["name"], record["address"], "")
    assert len(result) == 3
    assert all(item.license_url == "https://creativecommons.org/licenses/by-sa/2.0/kr/" for item in result)
    assert len(calls) == 5
    assert '"투썸플레이스 청원오창호수공원점"' in calls[0].url.params["gsrsearch"]
    assert calls[-1].url.params["ggscoord"] == "36.71558|127.42258"
    assert all("과학산업" not in str(r.url.params.items()) for r in calls)


def test_unlisted_branch_reads_a_fixed_category_privately_and_checks_the_entire_label(api):
    calls = api([page("프렌즈식당 남산점 실내.jpg"), page("프렌즈식당 남산점별관 실내.jpg"),
                 page("다른프렌즈식당 남산점 내부.jpg"), page("프렌즈식당 남산점 간판.jpg")])
    found, = commons.find_media("프렌즈식당 남산점", "", "")
    assert found.title == "프렌즈식당 남산점 실내.jpg"
    assert calls[0].url.params["gsrsearch"].startswith('incategory:"Interiors')
    assert "프렌즈식당" not in str(calls[0].url.params.items())


def test_korean_licenses_must_match_exactly_and_unsupported_floor_skips_discovery(api):
    name = "프레퍼스 다이어트 푸드 성신여대점"
    calls = api([
        _korean(page(name + " 내부 1.jpg", description="Interior"), "CC BY 2.0 kr", "by"),
        _korean(page(name + " 내부 2.jpg"), "CC BY 2.0 kr", "by-sa"),
        _korean(page(name + " 내부 3.jpg"), "CC BY-NC 2.0 kr", "by-nc"),
        _korean(page(name + " 내부 4.jpg"), "CC BY-SA 2.0", "by-sa"),
    ])
    assert commons.find_media(name, "서울 성북구 동소문로 120", "2층") == []
    assert commons.find_media(name, "서울 성북구 동소문로 120 2층", "") == []
    assert not calls
    found, = commons.find_media("프레퍼스 성신여대점", "서울 성북구 동소문로 120 1층 103호", "1층")
    assert found.license_url == "https://creativecommons.org/licenses/by/2.0/kr/"


def test_ambiguous_branch_needs_accurate_location_and_matching_name(api, monkeypatch):
    same = {**SAMPLE, "latitude": 37.5, "longitude": 127.1}
    other = {**same, "address": "대구광역시 중구 연습로 100", "latitude": 35.9, "longitude": 128.6}
    monkeypatch.setattr(commons, "search_places", lambda _: [same, other])
    pin = {"coordinates": [{"lat": 37.5002, "lon": 127.1}]}
    calls = api([
        page(PUBLIC_NAME + " 내부 1.jpg", description=""),
        {**page(PUBLIC_NAME + " 내부 2.jpg", description=""), **pin},
        {**page(PUBLIC_NAME + " 내부 3.jpg", description=""), "coordinates": [{"lat": 35.9, "lon": 128.6}]},
        {**page("같은 건물 다른 점포 내부.jpg", description=""), **pin},
        {**page(PUBLIC_NAME + " 내부 4.jpg", description="지하 3층"), **pin},
    ])
    assert commons.find_media(PUBLIC_NAME, "", "") == []
    assert not calls
    item, = commons.find_media(PUBLIC_NAME, PUBLIC_ADDR, "3층")
    assert item.title == PUBLIC_NAME + " 내부 2.jpg"
    assert calls[0].url.params["generator"] == "geosearch" and len(calls) == 2


def test_nearby_english_brand_requires_a_pin_but_rejects_different_branches(api, monkeypatch):
    record = {**SAMPLE, "name": "스타벅스 가상시청점", "latitude": 37.5, "longitude": 127.1}
    monkeypatch.setattr(commons, "search_places", lambda _: [record])
    pin = {"coordinates": [{"lat": 37.5001, "lon": 127.1}]}
    api([page("Starbucks interior 1.jpg", description=""),
         {**page("Starbucks interior 2.jpg", description=""), **pin},
         {**page("Starbucks interior 3.jpg", description="Gangnam branch"), **pin},
         {**page("Starbucks interior 4.jpg", description="다른지점"), **pin},
         {**page("Starbucks interior 5.jpg", description=""), "coordinates": [{"lat": 37.5005, "lon": 127.1}]}])
    item, = commons.find_media(record["name"], PUBLIC_ADDR, "")
    assert item.title == "Starbucks interior 2.jpg"


def test_transport_limits_all_views_and_skips_a_corrupt_record(api, monkeypatch):
    photos = [page(f"{PUBLIC_NAME} 실내 {i}.jpg", description="") for i in range(10)]
    calls = api([{"title": None}, *photos])
    assert len(commons.find_media(PUBLIC_NAME, PUBLIC_ADDR, "")) == 8
    assert len(calls) == 9
    monkeypatch.setattr(commons, "_MAX_TOTAL", 20)
    assert len(commons.find_media(PUBLIC_NAME, PUBLIC_ADDR, "")) == 2


def test_more_than_one_licensed_view_and_smaller_archive_photos(api):
    photo = page("할리스커피 신논현점.jpg", description="Interior of Hollys Coffee")
    photo["imageinfo"][0].update(thumbwidth=495, thumbheight=537)
    api([photo])
    assert len(commons.find_media("할리스 신논현점", "", "")) == 1
    api([page(), page("Starfield library 4.jpg"), page("Starfield Library Suwon.jpg")])
    assert len(commons.find_media(SITE, ADDR, "2층")) == 2


def test_branch_suffix_can_be_missing_from_public_index(api, monkeypatch):
    record = {**SAMPLE, "name": "스타벅스 연습광장DT"}
    monkeypatch.setattr(commons, "search_places", lambda name: [record] if name == "스타벅스연습광장dt" else [])
    calls = api([page("스타벅스 연습광장DT점 내부.jpg", description=""),
                 page("스타벅스 연습광장DT점 상품.jpg", description=""),
                 page("스타벅스 연습광장점 내부.jpg", description="")])
    item, = commons.find_media("스타벅스 연습광장DT점", PUBLIC_ADDR, "3층")
    assert item.title == "스타벅스 연습광장DT점 내부.jpg"
    assert '"스타벅스 연습광장dt점"' in calls[0].url.params["gsrsearch"]


def test_preserve_success_when_another_file_exceeds_its_byte_limit(api, monkeypatch):
    api([page(), page("Starfield library 4.jpg")])
    reader = commons._read

    def partial(client, url, *args, **kwargs):
        if "Starfield_library_4" in url:
            raise OSError("크기 제한 초과")
        return reader(client, url, *args, **kwargs)

    monkeypatch.setattr(commons, "_read", partial)
    photo, = commons.find_media(SITE, ADDR, "2층")
    assert photo.title == "별마당도서관.jpg"
