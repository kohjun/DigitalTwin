"""Ephemeral depth estimates for user-selected photo/video frames."""
from io import BytesIO
from threading import BoundedSemaphore

from fastapi import FastAPI, HTTPException, Response, UploadFile
from PIL import Image, ImageOps

busy = BoundedSemaphore(1)


def analyze(payload: bytes) -> list[list[float]]:
    if len(payload) > 4 * 1024 * 1024:
        raise HTTPException(413, "분석할 사진은 4MB 이하로 줄여 주세요.")
    try:
        with Image.open(BytesIO(payload), formats=("JPEG", "PNG", "WEBP")) as frame:
            if min(frame.size) < 128 or max(frame.size) > 2048:
                raise HTTPException(422, "가로와 세로가 각각 128~2048픽셀인 사진을 사용하세요.")
            image = ImageOps.exif_transpose(frame).convert("RGB")
    except (OSError, ValueError, Image.DecompressionBombError) as error:
        raise HTTPException(422, "이미지를 읽을 수 없습니다. 다른 장면을 선택하세요.") from error
    try:
        from .depth_estimate import estimate

        return estimate(image)
    except ValueError as error:
        raise HTTPException(422, "깊이 차이가 작습니다. 바닥과 벽 모서리가 보이는 장면을 선택하세요.") from error
    except RuntimeError as error:
        raise HTTPException(503, "깊이 분석 모델을 불러오지 못했습니다. 서버 설정을 확인하세요.") from error


def register(app: FastAPI, db_dependency):
    @app.post("/v1/studio/photo-depth")
    def depth(file: UploadFile, response: Response, db: db_dependency) -> list[list[float]]:
        if not busy.acquire(blocking=False):
            raise HTTPException(429, "다른 장면을 분석 중입니다. 잠시 후 다시 시도하세요.")
        try:
            response.headers["Cache-Control"] = "private, no-store"
            return analyze(file.file.read(4 * 1024 * 1024 + 1))
        finally:
            busy.release()
