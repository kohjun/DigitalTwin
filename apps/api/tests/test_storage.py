import hashlib
from pathlib import Path
from unittest.mock import Mock

import pytest
from edt_api.storage import LocalStorage, TooLarge


@pytest.mark.parametrize("existing", [False, True])
@pytest.mark.parametrize("failure", ["disconnect", "limit"])
def test_incomplete_upload_keeps_last_published_file(tmp_path, existing, failure):
    storage = LocalStorage(tmp_path)
    target = storage.path("workspace/model.glb")
    if existing:
        storage.write_bytes("workspace/model.glb", b"prior model")

    stream = Mock()
    next_read = BrokenPipeError("disconnected") if failure == "disconnect" else b"more"
    stream.read.side_effect = [b"first", next_read]
    with pytest.raises(BrokenPipeError if failure == "disconnect" else TooLarge):
        storage.save_stream("workspace/model.glb", stream, limit_bytes=5)

    if existing:
        assert target.read_bytes() == b"prior model"
    assert set(target.parent.iterdir()) == ({target} if existing else set())


def test_reader_sees_old_model_until_replacement_is_complete(tmp_path):
    storage = LocalStorage(tmp_path)
    key = "workspace/model.glb"
    storage.write_bytes(key, b"prior model")
    target = storage.path(key)

    def chunks():
        yield b"new "
        assert target.read_bytes() == b"prior model"
        yield b"model"
        assert target.read_bytes() == b"prior model"
        yield b""

    stream = Mock()
    stream.read.side_effect = chunks()
    size, digest = storage.save_stream(key, stream, limit_bytes=9)
    assert (size, digest) == (9, hashlib.sha256(b"new model").hexdigest())
    assert target.read_bytes() == b"new model"
    assert set(target.parent.iterdir()) == {target}


def test_failed_compiled_model_replacement_preserves_existing_model(tmp_path, monkeypatch):
    storage = LocalStorage(tmp_path)
    key = "versions/compiled.glb"
    storage.write_bytes(key, b"prior model")
    target = storage.path(key)

    def reject_replace(self, destination):
        assert destination == target
        assert self.read_bytes() == b"rebuilt model"
        raise PermissionError("destination busy")

    monkeypatch.setattr(Path, "replace", reject_replace)
    with pytest.raises(PermissionError, match="destination busy"):
        storage.write_bytes(key, b"rebuilt model")
    assert target.read_bytes() == b"prior model"
    assert set(target.parent.iterdir()) == {target}
