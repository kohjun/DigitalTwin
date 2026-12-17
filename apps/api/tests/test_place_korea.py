"""KorService2 responses and media are synthetic. Never consume a configured account quota."""

import json
import logging

import httpx
import pytest
from edt_api import place_korea
from edt_api.place_drafts import PlaceDraft

SITE = {
    "name": "연습카페 가상점", "address": "서울특별시 중구 연습로 21-2", "floor_label": "1층",
    "category": "cafe", "latitude": 37.55, "longitude": 126.98,
}
PLACE = PlaceDraft(**SITE, width_m=10, depth_m=8)
LISTING = {
    "title": "연습카페(가상점)", "contentid": "123", "addr1": "서울 중구 연습로 21-2 (가상동)",
    "addr2": "1층", "mapx": "126.9801", "mapy": "37.5501", "cpyrhtDivCd": "Type1",
}
PHOTO = {
    "contentid": "123", "originimgurl": "http://tong.visitkorea.or.kr/cms/resource/01/123_image2_1.jpg",
    "imgname": "연습카페 가상점 실내 1층", "cpyrhtDivCd": "Type1",
}


def reply(rows):
    body = {"items": {"item": rows} if rows else "", "totalCount": len(rows)}
    data = {"response": {"header": {"resultCode": "0000"}, "body": body}}
    return httpx.Response(200, headers={"content-type": "application/json;charset=utf-8"},
                          stream=httpx.ByteStream(json.dumps(data).encode()))


@pytest.fixture
def service(monkeypatch):
    monkeypatch.setenv("EDT_TOUR_API_KEY", "sample-key+/=")
    monkeypatch.setattr(place_korea, "search_places", lambda *args: [SITE])
    calls = []

    def setup(places=None, images=None, error=None):
        def send(self, request):
            calls.append(request.url)
            assert request.url.scheme == "https"
            if request.url.host == "apis.data.go.kr":
                assert request.url.params["serviceKey"] == "sample-key+/="
                if error == "timeout":
                    raise httpx.ReadTimeout(str(request.url), request=request)
                if error == "invalid":
                    return httpx.Response(200, headers={"content-type": "application/json"},
                                          stream=httpx.ByteStream(b'{"response":{"header":{"resultCode":"30"}}}'))
                if request.url.path.endswith("/searchKeyword2"):
                    assert request.url.params["keyword"] in (SITE["name"], SITE["name"].replace(" ", ""))
                    return reply(places if places is not None else [LISTING])
                assert request.url.path.endswith("/detailImage2")
                assert request.url.params["imageYN"] == "Y" and request.url.params["contentId"] == "123"
                return reply(images if images is not None else [PHOTO])
            assert request.url.host == "tong.visitkorea.or.kr" and not request.url.query
            if error == "redirect" or request.url.path.endswith("/gone.jpg"):
                return httpx.Response(302, headers={"location": "https://invalid.example/other"})
            headers = {"content-type": "image/jpg", "content-length": "50000000" if error == "large" else "6"}
            return httpx.Response(200, headers=headers, stream=httpx.ByteStream(b"photo!"))

        monkeypatch.setattr(httpx.HTTPTransport, "handle_request", send)
        return calls

    return setup


def test_listing_and_per_image_rights_and_no_secret_in_logs(service, caplog):
    root = PHOTO["originimgurl"].rsplit("/", 1)[0]
    calls = service(images=[
        {**PHOTO, "imgname": "연습카페 가상점_03", "originimgurl": f"{root}/124_image2_1.jpg"},
        PHOTO, PHOTO, {**PHOTO, "originimgurl": f"{root}/gone.jpg"},
    ])
    with caplog.at_level(logging.INFO, logger="httpx"):
        first, second = place_korea.find_media(PLACE)
    assert len(calls) == 5
    assert first.credit.title == PHOTO["imgname"] and second.credit.title.endswith("_03")
    assert first.payload == b"photo!" and first.suffix == ".jpg"
    assert first.credit.url.startswith("https://tong.visitkorea.or.kr/cms/resource/")
    assert first.credit.author == "한국관광공사 TourAPI" and first.credit.license_url.endswith("licenseType1.do")
    assert "sample-key" not in caplog.text and "serviceKey" not in caplog.text
    assert all(key not in str(url) for key in ("37.55", "126.98", "21-2") for url in calls)


def test_no_user_query_forwarding_and_disabled_by_default(service, monkeypatch):
    calls = service()
    for patch in ({"address": ""}, {"name": "내 아파트"}, {"floor_label": "2층"}, {"address": "테스트 123"},
                  {"name": "카페 이름"}, {"latitude": 37.55001}, {"source_label": "사용자 수정"}):
        assert place_korea.find_media(PLACE.model_copy(update=patch)) == []
    monkeypatch.delenv("EDT_TOUR_API_KEY")
    assert place_korea.find_media(PLACE) == []
    assert calls == []


@pytest.mark.parametrize("patch", [
    {"title": "연습카페 다른점"}, {"mapx": "127.98"}, {"mapy": "nan"}, {"addr1": "서울 연습로 21"},
    {"addr1": "서울 연습로 21-20"}, {"addr2": "2층"}, {"addr2": "지하1층"}, {"contentid": "../bad"},
])
def test_branch_and_floor_disagreement_never_requests_photos(service, patch):
    calls = service(places=[{**LISTING, **patch}])
    assert place_korea.find_media(PLACE) == []
    assert len(calls) == 1


def test_ambiguous_tourism_record_is_not_used(service):
    calls = service(places=[LISTING, {**LISTING, "contentid": "456"}])
    assert place_korea.find_media(PLACE) == []
    assert len(calls) == 1


def test_rights_title_and_source_must_apply_to_the_individual_image(service):
    invalid = [
        {"cpyrhtDivCd": "Type3"}, {"cpyrhtDivCd": ""}, {"contentid": "456"},
        {"originimgurl": "https://example.org/cms/resource/22/222.jpg"},
        {"originimgurl": PHOTO["originimgurl"] + "?next=https://example.org"},
        {"originimgurl": PHOTO["originimgurl"].replace("01/", "01/../")},
        {"imgname": "지하1층 실내"}, {"imgname": "2층 내부"}, {"imgname": "카페 외관"}, {"imgname": "메뉴판"},
        {"imgname": "다른 가게 02"}, {"imgname": "카페 내부에서 본 외관"},
    ]
    calls = service(images=[{**PHOTO, **patch} for patch in invalid])
    assert place_korea.find_media(PLACE) == []
    assert len(calls) == 2


@pytest.mark.parametrize("failure", ["timeout", "invalid", "redirect", "large"])
def test_service_errors_preserve_no_key_or_url(service, failure):
    calls = service(error=failure)
    with pytest.raises(OSError) as exc:
        place_korea.find_media(PLACE)
    assert "sample-key" not in str(exc.value)
    assert len(calls) == (1 if failure in {"timeout", "invalid"} else 3)


def test_no_results_and_photo_count_limit(service):
    calls = service(places=[])
    assert place_korea.find_media(PLACE) == [] and len(calls) == 2
    assert calls[-1].params["keyword"] == "연습카페가상점"
    service(images=[{**PHOTO, "originimgurl": PHOTO["originimgurl"].replace("123", str(i))} for i in range(13)])
    assert len(place_korea.find_media(PLACE)) == 8
