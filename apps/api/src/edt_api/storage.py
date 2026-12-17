"""파일 저장소. M1은 로컬 폴더를 쓰고, 배포 시 S3 호환 저장소로 교체합니다."""

from __future__ import annotations

import hashlib
import os
import shutil
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from tempfile import NamedTemporaryFile
from typing import BinaryIO

from sqlalchemy.orm import Session

CHUNK_BYTES = 1024 * 1024


def workspace_key(db: Session, relative: str) -> str:
    workspace_id = db.info.get("workspace_id")
    return f"workspaces/{workspace_id}/{relative}" if workspace_id else relative


class TooLarge(Exception):
    pass


@contextmanager
def _atomic_writer(target: Path) -> Iterator[BinaryIO]:
    target.parent.mkdir(parents=True, exist_ok=True)
    pending_path = None
    try:
        with NamedTemporaryFile(mode="wb", dir=target.parent, prefix=".pending-", delete=False) as out:
            pending_path = Path(out.name)
            yield out
            out.flush()
            os.fsync(out.fileno())
        pending_path.replace(target)
    except BaseException:
        if pending_path is not None:
            pending_path.unlink(missing_ok=True)
        raise


class LocalStorage:
    def __init__(self, root: Path):
        self.root = root

    def path(self, key: str) -> Path:
        resolved = (self.root / key).resolve()
        if not resolved.is_relative_to(self.root.resolve()):
            raise ValueError("저장소 밖 경로입니다")
        return resolved

    def save_stream(self, key: str, stream: BinaryIO, limit_bytes: int) -> tuple[int, str]:
        """수신이 끝난 파일을 게시하고 크기와 SHA-256을 돌려줍니다."""
        digest = hashlib.sha256()
        size = 0
        with _atomic_writer(self.path(key)) as out:
            while chunk := stream.read(CHUNK_BYTES):
                size += len(chunk)
                if size > limit_bytes:
                    raise TooLarge
                digest.update(chunk)
                out.write(chunk)
        return size, digest.hexdigest()

    def remove_tree(self, key: str) -> None:
        shutil.rmtree(self.path(key), ignore_errors=True)

    def write_bytes(self, key: str, data: bytes) -> None:
        with _atomic_writer(self.path(key)) as out:
            out.write(data)

    def read_verified(self, key: str, expected_sha256: str) -> bytes:
        payload = self.path(key).read_bytes()
        if hashlib.sha256(payload).hexdigest() != expected_sha256:
            raise ValueError("실행 입력 파일이 저장된 해시와 일치하지 않습니다.")
        return payload
