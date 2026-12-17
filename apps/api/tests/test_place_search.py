from edt_api.main import create_app
from edt_api.place_index import build_index
from edt_api.settings import Settings
from fastapi.testclient import TestClient


def test_discovery_without_team_index_or_database(monkeypatch, tmp_path):
    monkeypatch.delenv("EDT_PLACE_CSV", raising=False)
    monkeypatch.setenv("EDT_PLACE_INDEX", str(tmp_path / "not-installed.sqlite3"))
    app = create_app(Settings(database_url="postgresql+psycopg://localhost:1/unavailable",
                              workspace_required=True, storage_dir=tmp_path))
    with TestClient(app) as client:
        def search(query, status=200):
            response = client.post("/v1/places/search", json={"query": query})
            assert response.status_code == status
            if status == 200:
                assert "no-store" in response.headers["cache-control"]
            return response.json()

        search("     ", 422)
        search("https://example.org/maps?query=서울숲", 422)
        search("37.5,190", 422)
        assert search("찾을 수 없는 개인 공간")["matches"] == []
        opaque = search("https://map.naver.com/p/entry/place/12345")
        assert opaque["is_link"] and opaque["matches"] == [] and not opaque["name"]
        assert "12345" in opaque["reference"]
        room = search("코엑스 301호")["matches"][0]
        assert search("https://www.google.com/maps/search/?api=1&query=코엑스+301호")["matches"][0] == room
        assert room in search("37.511944, 127.058889")["matches"]
        outdoor = search("https://map.naver.com/p/search/서울숲")["matches"][0]
        assert outdoor["category"] == "outdoor" and outdoor["width_m"] is None
        preview = client.post("/v1/places/preview", json={"place": room}).raise_for_status().json()
        assert preview["doc"]["objects"] and not preview["report"]["blocked"]
        assert preview["floor"]["spaces"][0]["source"] == "estimated"


def test_naver_share_prefers_matching_branch_and_preserves_input_address(monkeypatch, tmp_path):
    csv = tmp_path / "branches.csv"
    csv.write_text(
        "상호명,도로명주소,위도,경도\n"
        "연습홀,서울특별시 강남구 시범로 123,37.50,127.1\n"
        "연습홀,서울특별시 강남구 시범로 12-1,37.51,127.2\n"
        "연습홀,서울특별시 강남구 시범로 12,37.52,127.3\n"
        "연습홀,서울특별시 중구 시범로 12,37.53,127.4\n",
        encoding="utf-8",
    )
    db = tmp_path / "places.sqlite3"
    build_index(csv, db)
    monkeypatch.delenv("EDT_PLACE_CSV", raising=False)
    monkeypatch.setenv("EDT_PLACE_INDEX", str(db))
    app = create_app(Settings(database_url="postgresql+psycopg://localhost:1/unavailable",
                              workspace_required=True, storage_dir=tmp_path))
    with TestClient(app) as client:
        def search(query):
            return client.post("/v1/places/search", json={"query": query}).raise_for_status().json()

        block = "[네이버 지도]\n연습홀\n{}\nhttps://map.naver.com/p/entry/place/7711"
        full_address = "서울 강남구 시범로 12 2층 203호"
        specific = search(block.format(full_address))
        assert specific["address"] == full_address and specific["name"] == "연습홀"
        branch, = specific["matches"]
        assert branch["address"] == "서울특별시 강남구 시범로 12"
        assert branch["latitude"] == 37.52

        # Candidates retain their own addresses when no store matches the copied location.
        fallback = search(block.format("서울 종로구 예상길 92"))
        plain = search("연습홀")
        assert len(plain["matches"]) == 4 and not plain["address"]
        assert fallback["matches"] == plain["matches"]
        assert fallback["address"] == "서울 종로구 예상길 92"
        assert fallback["latitude"] is None and fallback["longitude"] is None
        absent = search(block.replace("연습홀", "새 모임장").format(full_address))
        assert not absent["matches"] and absent["address"] == full_address
