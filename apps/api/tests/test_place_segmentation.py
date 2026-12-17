"""Structure and decor masks are optional, local and independent of furniture recognition."""

import hashlib
from io import BytesIO
from types import SimpleNamespace

import numpy as np
import pytest
from edt_api import place_segmentation as segmentation
from PIL import Image


@pytest.mark.parametrize("size", [(16, 8), (8, 16), (4, 2)])
def test_keep_aspect_ratio_then_map_labels_to_full_frame(monkeypatch, size):
    monkeypatch.setattr(segmentation, "_EDGE", 8)
    wide = size[0] > size[1]

    class Session:
        def get_inputs(self):
            return [SimpleNamespace(name="rgb")]

        def run(self, names, inputs):
            tensor = inputs["rgb"]
            assert tensor.shape == (1, 3, 8, 8) and tensor.dtype == np.float32
            assert np.all(np.abs(tensor[0, :, 0, 0]) < .03)  # padding
            assert tensor[0, :, 4, 4].tolist() == pytest.approx([.515 / .229, -.456 / .224, -.406 / .225])
            output = np.zeros((1, 150, 8, 8), dtype=np.float32)
            output[0, 3] = 1
            if wide:
                output[0, 8, 2:4] = 3
                output[0, 14, 4:6] = 3
            else:
                output[0, 8, :, 2:4] = 3
                output[0, 14, :, 4:6] = 3
            return [output]

    monkeypatch.setattr(segmentation, "_session", Session)
    mask = segmentation.segment(Image.new("RGB", size, "red"))
    assert mask.shape == (8, 8) and mask.dtype == np.uint8
    rows = mask if wide else mask.T
    assert np.all(rows[:4] == 8) and np.all(rows[4:] == 14)


def test_discard_uncertain_or_untracked_regions_and_invalid_tensor(monkeypatch):
    monkeypatch.setattr(segmentation, "_EDGE", 3)
    logits = np.zeros((1, 150, 3, 3), dtype=np.float32)
    logits[0, 0, 0] = 5
    logits[0, 3, 1] = 4
    logits[0, 5, 2] = 3
    logits[0, 8, 0, 2] = 5.1  # almost tied with wall
    logits[0, 14, 1, 2] = 4  # tied with floor
    logits[0, 19, 2, 2] = 7  # chair
    assert segmentation._labels(logits).tolist() == [[0, 0, 255], [3, 3, 255], [5, 5, 255]]
    assert segmentation._labels(logits[:, :20]) is None
    logits[0, 8, 1, 1] = np.nan
    assert segmentation._labels(logits) is None


def test_decor_channels_remain_distinct_and_preserve_ade20k_ids(monkeypatch):
    monkeypatch.setattr(segmentation, "_EDGE", 3)
    logits = np.zeros((1, 150, 3, 3), dtype=np.float32)
    for position, channel in enumerate((17, 18, 22, 28, 36, 43, 82, 85, 100)):
        row, col = divmod(position, 3)
        logits[0, channel, row, col] = 3
    mask = segmentation._labels(logits)
    assert mask.dtype == np.uint8
    assert mask.tolist() == [
        [segmentation.PLANT, segmentation.CURTAIN, segmentation.PICTURE],
        [segmentation.RUG, segmentation.LAMP, segmentation.SIGNBOARD],
        [segmentation.LIGHT, segmentation.CHANDELIER, segmentation.POSTER],
    ]
    logits[0, 36, 2, 1] = 2.8  # lamp / chandelier ambiguity
    assert segmentation._labels(logits)[2, 1] == segmentation.OTHER


def test_missing_and_corrupt_models_are_never_downloaded_during_inference(monkeypatch, tmp_path):
    model = tmp_path / "model.onnx"
    monkeypatch.setattr(segmentation, "MODEL", model)
    monkeypatch.setattr(segmentation, "SIZE", 3)
    monkeypatch.setattr("urllib.request.urlopen", lambda *a, **kw: pytest.fail("unexpected download"))
    segmentation._session.cache_clear()
    photo = Image.new("RGB", (256, 128))
    assert segmentation.segment(photo) is None and not model.exists()
    model.write_bytes(b"bad")
    assert segmentation.segment(photo) is None
    with pytest.raises(ValueError, match="checksum"):
        segmentation._install()
    assert model.read_bytes() == b"bad"


def test_failed_inference_degrades_to_no_structural_hint(monkeypatch):
    def unavailable():
        raise RuntimeError("inference unavailable")

    monkeypatch.setattr(segmentation, "_session", unavailable)
    assert segmentation.segment(Image.new("RGB", (256, 128))) is None


def test_explicit_install_checks_size_and_digest_before_accepting_model(monkeypatch, tmp_path):
    model = tmp_path / "model.onnx"
    monkeypatch.setattr(segmentation, "MODEL", model)
    monkeypatch.setattr(segmentation, "SIZE", 4)
    monkeypatch.setattr(segmentation, "SHA256", hashlib.sha256(b"good").hexdigest())
    downloads = iter([b"oversize", b"nope", b"good"])
    monkeypatch.setattr("urllib.request.urlopen", lambda *a, **kw: BytesIO(next(downloads)))
    for message in ("exceeds", "checksum"):
        with pytest.raises(ValueError, match=message):
            segmentation._install()
        assert not model.exists()
    segmentation._install()
    segmentation._install()  # verified files are reused offline
    assert model.read_bytes() == b"good"


@pytest.mark.skipif(not segmentation.MODEL.is_file(), reason="install PP-MobileSeg-Base for the CPU smoke test")
def test_real_local_model_finds_floor_walls_and_ceiling_in_public_hall():
    path = segmentation.REPO_ROOT / "apps/web/public/renders/hotel-banquet/hall-0.webp"
    with Image.open(path) as photo:
        photo.thumbnail((1280, 1280))
        mask = segmentation.segment(photo)
    assert mask.shape == (512, 512) and mask.dtype == np.uint8
    assert np.mean(mask == segmentation.WALL) > .1
    assert np.mean(mask[:160] == segmentation.CEILING) > .2
    assert np.mean(mask[-160:] == segmentation.FLOOR) > .2
