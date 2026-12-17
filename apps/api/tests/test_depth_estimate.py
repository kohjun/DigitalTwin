from types import SimpleNamespace

import numpy as np
import pytest
from edt_api import depth_estimate as depth
from PIL import Image


def gradient():
    return Image.fromarray(np.tile(np.arange(192, dtype=np.uint8), (144, 1)))


def fake_model(monkeypatch, result):
    def run(_, inputs):
        tensor = inputs["pixel_values"]
        assert tensor.dtype == np.float32 and tensor.shape == (1, 3, 392, 518)
        return [result]

    session = SimpleNamespace(run=run, get_inputs=lambda: [SimpleNamespace(name="pixel_values")])
    monkeypatch.setattr(depth, "_session", lambda: session)


def test_grid_is_normalized_with_original_orientation(monkeypatch):
    fake_model(monkeypatch, np.linspace(0, 10, 392 * 518).reshape(1, 392, 518))
    grid = np.array(depth.estimate(gradient()))
    assert grid.shape == (72, 96)
    assert grid.min() == 0 and grid.max() == 1
    assert grid[4, 35] < grid[35, 35] < grid[66, 35]


def test_reject_blank_before_inference(monkeypatch):
    monkeypatch.setattr(depth, "_session", lambda: pytest.fail("unnecessary model load"))
    with pytest.raises(ValueError, match="거리 차이"):
        depth.estimate(Image.new("RGB", (640, 480), "#6c7680"))


@pytest.mark.parametrize("value", [np.nan, np.inf, 1.0])
def test_reject_invalid_or_uniform_predictions(monkeypatch, value):
    fake_model(monkeypatch, np.full((1, 90, 120), value))
    with pytest.raises(ValueError, match="거리 차이"):
        depth.estimate(gradient())


def test_missing_model_never_initiates_download(monkeypatch, tmp_path):
    monkeypatch.setattr(depth, "MODEL", tmp_path / "missing.onnx")
    depth._session.cache_clear()
    with pytest.raises(RuntimeError, match="모델 설치"):
        depth.estimate(gradient())


def test_hotel_reference_with_installed_model():
    hall = depth.REPO_ROOT / "apps/web/public/renders/hotel-banquet/hall-0.webp"
    if not depth.MODEL.is_file() or not hall.is_file():
        pytest.skip("requires an installed model and the hotel reference render")
    with Image.open(hall) as image:
        grid = np.array(depth.estimate(image))
    assert grid.shape == (72, 96)
    assert grid[-10:].mean() > grid[18:35, 38:61].mean()
