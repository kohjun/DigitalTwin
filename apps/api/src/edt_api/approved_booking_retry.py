"""Keep an approved installation and its new booking atomic on network retries."""

import hashlib
import json
import uuid

from fastapi import HTTPException
from pydantic import BaseModel
from sqlalchemy import text
from sqlalchemy.orm import Session

from .event_models import BookingCopyReceipt, Event


def payload_digest(body: BaseModel) -> str:
    data = body.model_dump(mode="json", exclude={"copy_request_id"}, exclude_none=True)
    canonical = json.dumps(data, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def replayed_booking(db: Session, request_id: uuid.UUID, body: BaseModel) -> Event | None:
    workspace_id = db.info.get("workspace_id")
    if workspace_id is None:
        raise HTTPException(401, "워크스페이스에 로그인한 뒤 확정안을 가져오세요")
    # Hold the same lock through validation, event and receipt insertion, and commit.
    key = f"booking-copy:{workspace_id}:{request_id}"
    db.execute(text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"), {"key": key})
    receipt = db.get(BookingCopyReceipt, request_id)
    if receipt is None:
        return None
    if receipt.payload_digest != payload_digest(body):
        raise HTTPException(409, "이미 다른 예약 내용으로 처리한 요청입니다. 새 예약으로 시작하세요.")
    return receipt.event


def record_booking_copy(db: Session, request_id: uuid.UUID, body: BaseModel, event: Event) -> None:
    db.add(BookingCopyReceipt(request_id=request_id, payload_digest=payload_digest(body), event=event))
