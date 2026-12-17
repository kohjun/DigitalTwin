import pytest
from edt_domain.commands import CommandError, UpdateObject, apply_commands
from edt_domain.schema import LayoutDoc, LayoutObject
from edt_domain.simulation_input import default_demand, prepare_for_simulation
from pydantic import ValidationError

SCREEN = {
    "id": "screen-a",
    "type": "screen",
    "label": "빔프로젝터",
    "height_m": 2.1,
    "footprint": {"shape": "rect", "center": [3, 3], "size": [2.2, 0.45]},
}


def update(layout, **kwargs):
    return apply_commands(layout, [UpdateObject(op="update_object", id="screen-a", **kwargs)])


@pytest.mark.parametrize("link", [
    "https://www.youtube.com/watch?list=xyz&v=Abcd-1234_X",
    "https://youtu.be/Abcd-1234_X?si=example",
    "https://www.youtube-nocookie.com/embed/Abcd-1234_X",
    "https://youtube.com/live/Abcd-1234_X",
    "https://m.youtube.com/shorts/Abcd-1234_X",
    "https://example.test:8443/intro.MP4?access=private#t=3",
    "/local/demo.webm",
])
def test_screen_video_update_replace_reload_and_clear(link):
    source = LayoutDoc(schema_version="1", objects=[SCREEN])
    changed = update(source, video_url=f" {link} ")
    saved = LayoutDoc.model_validate_json(changed.model_dump_json())
    assert saved.objects[0].video_url == link
    assert update(saved, color="#ffffff").objects[0].video_url == link
    assert update(saved, video_url="/new.mp4").objects[0].video_url == "/new.mp4"
    assert update(saved, video_url=None).model_dump_json() == source.model_dump_json()
    assert "video_url" not in source.model_dump_json()
    prepared, _, _ = prepare_for_simulation(saved, default_demand("13:00", "14:00", 5))
    assert "video_url" not in prepared.model_dump_json()
    assert saved.objects[0].video_url == link


@pytest.mark.parametrize("link", [
    "javascript:alert(1)", "http://example.test/v.mp4", "file:///demo.mp4", "blob:fake",
    "data:video/mp4;base64,a", "//evil.test/v.mp4", "/\\evil.test/v.mp4", "relative.mp4",
    "https://user:pw@example.test/v.mp4", "https://www.youtube.com@evil.test/video.mp4",
    "https://youtu.be/too-short", "https://youtube.com.evil.test/watch?v=Abcd-1234_X",
    "https://example.test/not.mp4.exe", "https://example.test/\nvideo.mp4", "https://example.test:xyz/file.mp4",
    "https://youtube.com/watch?v=Abcd-1234_X0", "https://youtu.be/Abcd-1234_X/more",
    "https://youtu.be:9999/Abcd-1234_X", "", "/" + "a" * 2048 + ".mp4",
    "/..//evil.test/x.mp4", "/%2e%2E//evil.test/x.mp4",
])
def test_invalid_video_rejected_before_persistence(link):
    with pytest.raises(ValidationError):
        LayoutObject(**SCREEN, video_url=link)
    with pytest.raises(ValidationError):
        UpdateObject(op="update_object", id="screen-a", video_url=link)


def test_preset_replacement_removes_video_from_non_screen_object():
    chair = {**SCREEN, "type": "prop", "model_preset": "chair"}
    plain = LayoutDoc(schema_version="1", objects=[chair])
    with pytest.raises(ValidationError):
        LayoutObject(**chair, video_url="/demo.mp4")
    with pytest.raises(CommandError):
        update(plain, video_url="/demo.mp4")
    screen = update(plain, model_preset="screen", video_url="/demo.mp4")
    assert screen.objects[0].video_url == "/demo.mp4"
    assert update(screen, model_preset="chair") == plain
