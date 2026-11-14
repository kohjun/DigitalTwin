"""파일 저장소. M1은 로컬 폴더를 쓰고, 배포 시 S3 호환 저장소로 교체합니다."""

from __future__ import annotations

import hashlib
import shutil
from pathlib import Path
from typing import BinaryIO

CHUNK_BYTES = 1024 * 1024


class TooLarge(Exception):
    pass


class LocalStorage:
    def __init__(self, root: Path):
        self.root = root

    def path(self, key: str) -> Path:
        resolved = (self.root / key).resolve()
        if not resolved.is_relative_to(self.root.resolve()):
            raise ValueError("저장소 밖 경로입니다")
        return resolved

    def save_stream(self, key: str, stream: BinaryIO, limit_bytes: int) -> tuple[int, str]:
        """스트림을 저장하고 크기와 SHA-256을 돌려줍니다. 제한을 넘으면 파일을 남기지 않습니다."""
        target = self.path(key)
        target.parent.mkdir(parents=True, exist_ok=True)
        digest = hashlib.sha256()
        size = 0
        try:
            with target.open("wb") as out:
                while chunk := stream.read(CHUNK_BYTES):
                    size += len(chunk)
                    if size > limit_bytes:
                        raise TooLarge
                    digest.update(chunk)
                    out.write(chunk)
        except TooLarge:
            target.unlink(missing_ok=True)
            raise
        return size, digest.hexdigest()

    def remove_tree(self, key: str) -> None:
        shutil.rmtree(self.path(key), ignore_errors=True)

    def write_bytes(self, key: str, data: bytes) -> None:
        target = self.path(key)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
