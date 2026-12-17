"""Photo/video analysis is local; model files and sample media are never test downloads."""

import math
import shutil
import subprocess
from io import BytesIO

import numpy as np
import pytest
from edt_api import place_vision as vision
from PIL import Image


def _photo(fmt="JPEG", size=(640, 360)):
    image = Image.new("RGB", size, "#d1b37c")
    image.paste("#432916", (0, int(.8 * size[1]), *size))
    output = BytesIO()
    image.save(output, format=fmt)
    return output.getvalue()


def _output():
    data = np.zeros((8400, 85), dtype=np.float32)
    # Two adjacent candidates for the same chair, a farther table, a person and a padded region.
    for col, row, label, conf in ((20, 31, 56, .9), (21, 31, 56, .8), (57, 20, 60, .7),
                                  (40, 29, 0, .99), (40, 68, 59, .95), (60, 35, 56, .31)):
        item = data[row * 80 + col]
        item[:5] = (0, 0, math.log(10), math.log(10), .9)
        item[label + 5] = conf
    return data


@pytest.mark.parametrize("fmt", ["JPEG", "WEBP", "PNG"])
def test_local_detection_unpads_filters_and_samples_the_right_surfaces(monkeypatch, tmp_path, fmt):
    class Session:
        def run(self, names, inputs):
            batch = inputs["images"]
            assert batch.shape == (1, 3, 640, 640) and batch.dtype == np.float32
            assert batch[0, 0, 0, 0] < batch[0, 2, 0, 0]  # BGR
            assert np.all(batch[:, :, 360:] == 114)
            return [_output()[None]]

    monkeypatch.setattr(vision, "_session", Session)
    monkeypatch.setattr(vision.depth_estimate, "MODEL", tmp_path / "no-depth-model")
    scene = vision.analyze(_photo(fmt), "." + fmt)
    assert scene.frame_count == 1 and scene.aspect is None
    assert [o.kind for o in scene.items] == ["chair", "table"]
    chair, table = scene.items
    assert chair.confidence == .81 and chair.x < table.x and 0 <= chair.y < table.y <= 1
    if fmt == "PNG":
        assert chair.color == scene.wall_color == "#d1b37c"
        assert scene.floor_color == "#432916"


def test_nearer_subject_at_the_same_image_height_is_placed_closer(monkeypatch, tmp_path):
    depth = np.ones((72, 96))
    depth[:, 48:] = .1
    monkeypatch.setattr(vision.depth_estimate, "MODEL", tmp_path / "mock")
    vision.depth_estimate.MODEL.touch()
    monkeypatch.setattr(vision.depth_estimate, "estimate", lambda frame: depth)
    boxes = [vision._Box("chair", .8, .1, .3, .3, .8), vision._Box("chair", .7, .6, .3, .8, .8)]
    monkeypatch.setattr(vision, "_detect", lambda image: boxes)
    first, second = vision.analyze(_photo(), "jpg").items
    assert first.y < second.y


def test_counter_needs_a_clear_panel_and_other_interior_objects():
    gray = np.full((300, 500), 145, dtype=np.uint8)
    gray[158:197:2, :330] = 230
    gray[210:, :330] = 42
    plant = vision.Detection("plant", .42, .3, .85, "#118833", (.36, .51, .48, .65))
    chairs = [vision.Detection("chair", x, .5, .9, "#886644", (x-.05, .5, x+.05, .8))
              for x in (.8, .92)]
    assert vision._counter_hint(gray, chairs) is None
    assert vision._counter_hint(gray, [plant]) is None
    hint = vision._counter_hint(gray, [plant, *chairs])
    assert hint and hint.kind == "counter_hint" and .26 < hint.x < .4
    gray[214::2, :330] = 225
    assert vision._counter_hint(gray, [plant, *chairs]) is None


def test_aspect_requires_a_focal_length_and_consistent_rear_wall():
    image = Image.new("RGB", (640, 360))
    depth = np.full((72, 96), .5)
    assert vision._aspect(depth, 24, image) is None
    depth[:, 16:80] = .1
    assert vision._aspect(depth, None, image) is None
    assert vision._aspect(depth, 24, image) == pytest.approx(1.05)
    depth[20:41:4, :40] = .9
    assert vision._aspect(depth, 24, image) is None


def test_bookcase_needs_both_repeated_shelves_and_book_spines_in_adjacent_strips():
    panel = np.full((512, 768, 3), 180, dtype=np.uint8)
    panel[:, :320] = (146, 92, 52)
    for row in range(20, 490, 24):
        panel[row:row + 4, :320] = (50, 24, 3)
    assert not vision._bookcases(Image.fromarray(panel))
    for row in range(20, 490, 24):
        panel[row - 14:row, :320:4] = 245
        panel[row - 14:row, 1:320:4] = 25
    hints = vision._bookcases(Image.fromarray(panel))
    assert len(hints) == 2
    assert all(o.kind == "bookcase" and o.color == "#925c34" for o in hints)
    assert all(0 < o.x < .5 and .8 < o.y < 1 for o in hints)
    # Mirroring the same image should put the shelves on the opposite side.
    mirrored = vision._bookcases(Image.fromarray(panel[:, ::-1]))
    assert len(mirrored) == len(hints) and all(o.x > .5 for o in mirrored)
    panel[:, 64:] = 180
    assert not vision._bookcases(Image.fromarray(panel))


def test_choose_one_view_and_never_sum_repeat_detections(monkeypatch, tmp_path):
    frames = [Image.new("RGB", (640, 360), color) for color in ("red", "green", "blue")]
    monkeypatch.setattr(vision, "_video", lambda payload, ext: frames)
    monkeypatch.setattr(vision.depth_estimate, "MODEL", tmp_path / "no-depth-model")
    chair = vision._Box("chair", .9, .1, .2, .3, .8)
    table = vision._Box("table", .8, .5, .3, .9, .9)
    monkeypatch.setattr(vision, "_detect", lambda frame: [chair, table] if frame is frames[1] else [chair])
    scene = vision.analyze(b"video", "mp4")
    assert [item.kind for item in scene.items] == ["chair", "table"]
    assert scene.frame_count == 3 and scene.floor_color == "#008000"


def test_static_clip_skips_duplicate_inference(monkeypatch):
    frame = Image.new("RGB", (320, 240), "white")
    monkeypatch.setattr(vision, "_video", lambda payload, suffix: [frame, frame.copy(), frame.copy()])
    detections = []
    monkeypatch.setattr(vision, "_detect", lambda image: detections.append(image) or [])
    scene = vision.analyze(b"clip", ".webm")
    assert scene.frame_count == 3 and not scene.alternatives
    assert len(detections) == 1


@pytest.mark.parametrize(("duration", "expected"), [
    (b"42", 42), (b"320", 320), (b"N/A", None), (b"nan", None), (b"1e20", None),
])
def test_sample_across_video_and_fallback_for_missing_metadata(monkeypatch, tmp_path, duration, expected):
    monkeypatch.setattr(vision.shutil, "which", lambda name: "ffprobe")

    def probe(args, **kwargs):
        assert args[args.index("-protocol_whitelist") + 1] == "file"
        assert kwargs["timeout"] == 3
        return subprocess.CompletedProcess(args, 0, stdout=duration)

    monkeypatch.setattr(vision.subprocess, "run", probe)
    seconds = vision._duration(tmp_path / "example.webm", ["-f", "matroska"])
    assert seconds == expected
    windows = list(vision._windows(seconds))
    if expected == 320:
        assert windows == [(i * 60, 20, 6) for i in range(6)]
    else:
        assert windows == [(0, expected or 120, 36)]


def test_video_windows_share_a_single_decode_deadline(monkeypatch):
    monkeypatch.setattr(vision.shutil, "which", lambda name: "ffmpeg")
    monkeypatch.setattr(vision, "_duration", lambda source, demux: 320)
    times = iter([0, 0, 6, 13, 16])
    monkeypatch.setattr(vision, "monotonic", lambda: next(times))
    timeouts = []

    def decode(args, **kwargs):
        assert args[args.index("-protocol_whitelist") + 1] == "file"
        assert args[args.index("-enable_drefs") + 1] == "0"
        assert args[args.index("-max_pixels") + 1] == "16777216"
        assert args[args.index("-frames:v") + 1] == "6"
        timeouts.append(kwargs["timeout"])

    monkeypatch.setattr(vision.subprocess, "run", decode)
    with pytest.raises(ValueError) as error:
        vision._video(b"video", "mov")
    assert isinstance(error.value.__cause__, subprocess.TimeoutExpired)
    assert timeouts == [15, 9, 2]


def test_keyframes_prefer_sharp_distinct_views_over_exposure_changes_or_blur(tmp_path):
    y, x = np.indices((180, 320))
    sharp = np.full((180, 320, 3), 195, dtype=np.uint8)
    sharp[(x//11 + y//14) % 2 == 1] = (85, 63, 51)
    blurred = Image.fromarray(sharp).resize((12, 8)).resize((320, 180), Image.Resampling.BILINEAR)
    inputs = [blurred, Image.fromarray(sharp), Image.fromarray(sharp + 8),
              Image.fromarray(np.roll(sharp, 1, axis=1)), Image.new("RGB", (320, 180))]
    for i in range(7):
        view = sharp.copy()
        view[:, i*40:i*40+75] = (20, 60, 160)
        inputs.append(Image.fromarray(view))
    candidates = []
    for i, frame in enumerate(inputs):
        path = tmp_path / f"{i:02d}.ppm"
        frame.save(path)
        candidates.append(vision._candidate(path))
    selected = vision._keyframes(candidates)
    indices = [candidates.index(view) for view in selected]
    assert len(indices) == 6 and indices == sorted(indices)
    assert len(set(indices) & {1, 2, 3}) == 1
    assert 0 not in indices and 4 not in indices


def test_fast_pan_in_the_middle_does_not_crowd_out_other_views(tmp_path):
    candidates = []
    for i in range(36):
        # Six very distinct frames in quick succession between two static views.
        value = min(7, max(0, i-14))
        rgb = [(value >> bit & 1) * 200 for bit in range(3)]
        thumbnail = np.full((14, 20, 3), rgb, dtype=np.float32)
        candidates.append(vision._Candidate(tmp_path / f"{i:02d}.ppm", thumbnail, 1. if 0 < value < 7 else .6))
    selected = vision._keyframes(candidates)
    assert len(selected) == 6
    assert selected[0] in candidates[:15] and selected[-1] in candidates[21:]


def test_reject_bad_media_before_running_detection(monkeypatch):
    monkeypatch.setattr(vision, "_detect", lambda image: pytest.fail("unexpected inference"))
    for payload, suffix in ((b"", "jpeg"), (b"malformed", ".jpg"), (_photo(), "png"),
                            (_photo(size=(127, 140)), ".jpg"), (b"image", "svg"),
                            (b"x" * (16 * 1024**2 + 1), "jpeg"), (b"x" * (32 * 1024**2 + 1), "mp4")):
        with pytest.raises(ValueError):
            vision.analyze(payload, suffix)
    monkeypatch.setattr(vision.shutil, "which", lambda name: None)
    with pytest.raises(RuntimeError, match="FFmpeg"):
        vision.analyze(b"no decoder", "webm")


def test_bad_local_model_is_not_loaded_or_replaced(monkeypatch, tmp_path):
    model = tmp_path / "model.onnx"
    model.write_bytes(b"wrong model")
    monkeypatch.setattr(vision, "MODEL", model)
    vision._session.cache_clear()
    with pytest.raises(RuntimeError, match="YOLOX"):
        vision.analyze(_photo(), "jpg")
    with pytest.raises(ValueError, match="checksum"):
        vision._install()
    assert model.read_bytes() == b"wrong model"


@pytest.mark.skipif(not shutil.which("ffmpeg"), reason="needs local FFmpeg")
def test_local_video_reader_collapses_static_views_and_rejects_non_video(tmp_path):
    with pytest.raises(ValueError):
        vision.analyze(_photo(), "mov")
    path = tmp_path / "sample.mp4"
    subprocess.run([
        "ffmpeg", "-nostdin", "-v", "error", "-f", "lavfi", "-i", "color=blue:size=256x144:rate=2",
        "-t", "15", "-c:v", "mpeg4", str(path),
    ], check=True, timeout=15)
    frames = vision._video(path.read_bytes(), "mp4")
    assert len(frames) == 1 and frames[0].size == (960, 540)


@pytest.mark.skipif(not shutil.which("ffmpeg") or not shutil.which("ffprobe"), reason="needs local FFmpeg")
def test_local_video_reader_keeps_new_views_beyond_two_minutes(tmp_path):
    path = tmp_path / "late.mp4"
    colors = ["red", "green", "yellow", "purple", "cyan", "blue"]
    pixels = b"".join(Image.new("RGB", (192, 128), color).tobytes()*30 for color in colors)
    subprocess.run([
        "ffmpeg", "-nostdin", "-v", "error", "-r", "1", "-f", "rawvideo", "-pix_fmt", "rgb24",
        "-s", "192x128", "-i", "pipe:0", "-c:v", "mpeg4", str(path),
    ], input=pixels, check=True, timeout=15)
    frames = vision._video(path.read_bytes(), "mp4")
    assert len(frames) == 6
    for frame, color in zip(frames, colors, strict=True):
        assert frame.getpixel((10, 10)) == pytest.approx(Image.new("RGB", (1, 1), color).getpixel((0, 0)), abs=8)


@pytest.mark.skipif(not vision.MODEL.is_file(), reason="install the pinned YOLOX-M model for the CPU smoke test")
def test_real_local_model_on_the_public_banquet_example():
    path = vision.REPO_ROOT / "apps/web/public/renders/hotel-banquet/hall-0.webp"
    scene = vision.analyze(path.read_bytes(), ".webp")
    assert sum(o.kind == "table" for o in scene.items) == 2
    assert sum(o.kind == "chair" for o in scene.items) >= 4
    assert all(0 <= o.x <= 1 and 0 <= o.y <= 1 and .35 <= o.confidence <= 1 for o in scene.items)
