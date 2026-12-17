"""Analyze user-selected media locally. Neither filenames nor payloads enter a snapshot."""

from pathlib import Path

from fastapi import HTTPException, UploadFile

from .place_drafts import Category, PlaceDraft
from .place_reconstruction import _SLOTS, Snapshot, analyze
from .place_resize import room_scale
from .place_sources import Credit, Material, material

_DEFAULT_SIZE = {
    "cafe": (10, 8), "restaurant": (12, 9), "party": (10, 7), "hall": (18, 12),
    "studio": (8, 6), "outdoor": (20, 14), "reading": (10, 8),
}
_MIB = 1024**2


def _materials(files: list[UploadFile], plans: list[UploadFile]) -> list[Material]:
    if not files and not plans:
        raise HTTPException(422, "실내 사진이나 영상, 도면을 첨부하세요.")
    if len(files) + len(plans) > 12:
        raise HTTPException(422, "사진과 영상, 도면을 합쳐 최대 12개까지 첨부하세요.")
    sources = []
    plan_count = video_count = total = 0
    for index, file in enumerate([*plans, *files], 1):
        suffix = Path(file.filename or "").suffix.lower()
        plan = index <= len(plans) or suffix in {".dxf", ".pdf"}
        video = not plan and suffix in {".mp4", ".mov", ".webm"}
        video_count += video
        if video_count > 2:
            raise HTTPException(422, "영상은 최대 2개까지 첨부하세요.")
        plan_count += plan
        if plan_count > 2:
            raise HTTPException(422, "도면은 최대 2개까지 첨부하세요.")
        limit = min((12 if plan else 32 if video else 16) * _MIB, 80 * _MIB - total)
        payload = file.file.read(limit + 1)
        if len(payload) > limit:
            raise HTTPException(413, "사진은 각 16MB, 영상은 각 32MB, 도면은 각 12MB, 전체는 80MB까지 첨부하세요.")
        total += len(payload)
        if plan:
            title = f"첨부 도면 {plan_count}"
        elif video:
            title = f"첨부 영상 {video_count}"
        else:
            title = f"첨부 사진 {index - plan_count - video_count}"
        credit = Credit(kind="plan" if plan else "video" if video else "photo", title=title,
                        author="사용자", license="비공개")
        try:
            sources.append(material(credit, payload, suffix))
        except ValueError as error:
            raise HTTPException(422, f"{title} 파일을 확인하세요. JPG, PNG, WebP, MP4, MOV, WebM, PDF, DXF를 지원합니다.") from error
    return sources


def import_sketch(files: list[UploadFile], plans: list[UploadFile], name: str, category: Category,
                  width_m: float | None, depth_m: float | None) -> Snapshot:
    width, depth = _DEFAULT_SIZE[category]
    place = PlaceDraft(name=name.strip() or "내 공간", category=category,
                       width_m=width_m or width, depth_m=depth_m or depth,
                       source_label="사용자 수정" if width_m and depth_m else "직접 첨부한 자료")
    if not _SLOTS.acquire(blocking=False):
        raise HTTPException(503, "다른 공간을 분석하고 있어요. 잠시 후 다시 시도하세요.")
    try:
        snapshot = analyze(place, _materials(files, plans), private_upload=True)
    except RuntimeError as error:
        raise HTTPException(503, "사진 인식 모델을 사용할 수 없습니다. 도면으로 다시 시도하세요.") from error
    except (OSError, ValueError) as error:
        raise HTTPException(422, "첨부 자료를 읽을 수 없습니다. 다른 사진이나 도면을 선택하세요.") from error
    finally:
        _SLOTS.release()
    if snapshot.evidence.status != "applied":
        raise HTTPException(422, "공간을 확인할 수 없습니다. 벽과 바닥이 보이는 실내 사진이나 선명한 도면을 첨부하세요.")
    # The plan reader handles its own units. Keep user measurements on indoor
    # photographs even if perspective correction changed the initial aspect.
    if ((width_m or depth_m) and category != "outdoor"
            and not any(s.kind == "plan" for s in snapshot.evidence.sources)):
        scale = room_scale(snapshot, width_m, depth_m)
        geometry, doc = scale.resize(snapshot)
        snapshot = Snapshot(
            geometry=geometry, doc=doc, evidence=scale.evidence(snapshot.evidence, width_m, depth_m),
            place=place.model_copy(update={"width_m": scale.width, "depth_m": scale.depth}),
        )
    return snapshot
