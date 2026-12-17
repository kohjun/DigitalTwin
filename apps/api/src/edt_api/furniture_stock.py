"""Count physical units across selected designs using workspace furniture identities."""

import uuid
from collections import Counter, defaultdict
from datetime import time
from typing import Annotated, Literal

from edt_domain.schema import LayoutDoc
from fastapi import FastAPI, HTTPException, Query, Response
from pydantic import BaseModel, Field
from sqlalchemy import delete, func, select, text
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session, aliased

from .event_models import BookingReservation, BookingReservationFloor, Event, Layout
from .layout_scope import FloorChoice, LayoutPin, SelectedFloor, floor_options, preview_pins, read_floor, read_scope
from .models import FurnitureStock, VenueAsset, VenueVersion


class StockValue(BaseModel):
    label: str = Field(min_length=1, max_length=200)
    quantity: int | None = Field(ge=0, le=2_147_483_647, strict=True)
    revision: int = Field(ge=0)


class StockLine(StockValue):
    model_key: str
    required: int


class SupplyLine(BaseModel):
    label: str
    required: int
    shortfall: int


class BookingStockRow(BaseModel):
    model_key: str
    label: str
    required: int
    quantity: int | None
    stock_revision: int
    reserved_elsewhere: int
    reserved_before: int
    available: int | None
    shortfall: int | None


class BookingStockReport(BaseModel):
    version: int
    reserved_layout_id: uuid.UUID | None
    reserved_revision: int | None
    selected_scope: list[FloorChoice]
    reserved_scope: list[FloorChoice]
    options: list[FloorChoice]
    rows: list[BookingStockRow]


class BookingStockChange(BaseModel):
    action: Literal["reserve", "release"]
    expected_version: int = Field(ge=0, strict=True)
    additional_layouts: list[LayoutPin] = Field(default_factory=list)


def count_stock(db: Session, docs: list[LayoutDoc], *, members: dict[str, list[str]] | None = None) -> list[StockLine]:
    if not db.info.get("workspace_id"):
        return []
    objects = [item for doc in docs for item in doc.objects]
    ids = set()
    for item in objects:
        if item.model_asset_id:
            try:
                ids.add(uuid.UUID(item.model_asset_id))
            except ValueError:
                continue
    assets = {str(a.id): a for a in db.scalars(select(VenueAsset).where(
        VenueAsset.id.in_(ids), VenueAsset.kind == "prop_glb"))} if ids else {}
    counts: Counter[str] = Counter()
    names = {}
    for item in objects:
        if item.model_asset_id:
            asset = assets.get(item.model_asset_id.lower())
            if asset is None:
                continue
            spec = asset.meta.get("team_copy") or asset.meta.get("team_catalog") or {}
            key = "asset:" + str(spec.get("source_asset_id", asset.id))
            name = spec.get("spec", {}).get("name") or asset.meta.get("filename") or item.label
        elif item.model_preset:
            key, name = "preset:" + item.model_preset, item.label
        else:
            continue
        counts[key] += 1
        if members is not None:
            members.setdefault(key, []).append(item.id)
        names.setdefault(key, name or key.partition(":")[2])
    if not counts:
        return []
    records = {r.model_key: r for r in db.scalars(select(FurnitureStock).where(FurnitureStock.model_key.in_(counts)))}
    rows = []
    for key, required in counts.items():
        record = records.get(key)
        rows.append(StockLine(model_key=key, label=record.label if record else names[key][:200],
                              required=required, quantity=record.quantity if record else None,
                              revision=record.revision if record else 0))
    return rows


def peak_units(changes: dict[time, Counter[str]]) -> Counter[str]:
    # Apply all arrivals and departures at the same instant together. Consecutive
    # bookings can reuse a chair even if both overlap the booking being inspected.
    in_use: Counter[str] = Counter()
    peak: Counter[str] = Counter()
    for instant in sorted(changes):
        for key, change in changes[instant].items():
            in_use[key] += change
            peak[key] = max(peak[key], in_use[key])
    return peak


def overlapping_demand(db: Session, event: Event, keys: set[str]) -> tuple[Counter[str], Counter[str]]:
    own = aliased(BookingReservation)
    windows = db.execute(select(Event.starts_at, Event.ends_at, BookingReservation.quantities,
                                BookingReservation.allocation_order, own.allocation_order)
                         .select_from(Event).join(BookingReservation, BookingReservation.event_id == Event.id)
                         .outerjoin(own, (own.event_id == event.id) & own.active.is_(True))
                         .where(Event.id != event.id, BookingReservation.active.is_(True),
                                Event.event_date == event.event_date, Event.starts_at < event.ends_at,
                                Event.ends_at > event.starts_at))
    all_changes: dict[time, Counter[str]] = defaultdict(Counter)
    earlier_changes: dict[time, Counter[str]] = defaultdict(Counter)
    for starts, ends, counts, rank, own_rank in windows:
        start, end = max(starts, event.starts_at), min(ends, event.ends_at)
        for key in keys.intersection(counts):
            all_changes[start][key] += counts[key]
            all_changes[end][key] -= counts[key]
            if own_rank is None or rank < own_rank:
                earlier_changes[start][key] += counts[key]
                earlier_changes[end][key] -= counts[key]
    return peak_units(all_changes), peak_units(earlier_changes)


def booking_stock_rows(db: Session, stock: list[StockLine], event: Event | None) -> list[BookingStockRow]:
    other, earlier = overlapping_demand(db, event, {r.model_key for r in stock}) if event is not None and stock else (Counter(), Counter())
    rows = []
    for row in stock:
        prior = earlier[row.model_key]
        available = None if row.quantity is None else max(0, row.quantity - prior)
        rows.append(BookingStockRow(model_key=row.model_key, label=row.label, required=row.required,
                                    quantity=row.quantity, stock_revision=row.revision, reserved_elsewhere=other[row.model_key],
                                    reserved_before=prior, available=available,
                                    shortfall=None if available is None else max(0, row.required - available)))
    return rows


def supply_for_stock(db: Session, stock: list[StockLine], event: Event | None = None) -> list[SupplyLine]:
    return [SupplyLine(label=r.label, required=r.required, shortfall=r.shortfall)
            for r in booking_stock_rows(db, stock, event) if r.shortfall is not None]


def shared_supply(db: Session, docs: list[LayoutDoc], event: Event | None = None) -> list[SupplyLine]:
    return supply_for_stock(db, count_stock(db, docs), event)


def reservation_pins(db: Session, reservation: BookingReservation | None) -> list[LayoutPin]:
    if reservation is None or not reservation.active:
        return []
    extras = db.execute(select(BookingReservationFloor.layout_id, BookingReservationFloor.revision)
        .where(BookingReservationFloor.event_id == reservation.event_id).order_by(BookingReservationFloor.position))
    return [LayoutPin(layout_id=reservation.layout_id, revision=reservation.revision),
            *(LayoutPin(layout_id=key, revision=number) for key, number in extras)]


def booking_scope(db: Session, layout: Layout, number: int, additional: list[LayoutPin]) -> list[SelectedFloor]:
    rows = read_scope(db, read_floor(db, layout, number), additional)
    floor_ids = {row.floor.id for row in rows}
    if len(floor_ids) != len(rows) or len({row.layout.id for row in rows}) != len(rows):
        raise HTTPException(422, "같은 층에서는 한 배치안만 선택하세요")
    if not floor_ids.issubset(floor.id for floor in rows[0].geometry.floors):
        raise HTTPException(422, "기준 배치 버전에 없는 층은 함께 배정할 수 없습니다")
    return rows


def register(app: FastAPI, db_dependency):
    path = "/v1/layouts/{layout_id}/revisions/{number}/booking-stock"

    def booking_layout(db: Session, layout_id: uuid.UUID) -> Layout:
        if not db.info.get("workspace_id"):
            raise HTTPException(401, "예약별 집기 배분을 확인하려면 팀에 로그인하세요")
        layout = db.get(Layout, layout_id)
        if layout is None:
            raise HTTPException(404, "해당 배치를 찾을 수 없습니다")
        if layout.event_id is None:
            raise HTTPException(422, "예약에 연결된 배치에서 집기를 배분할 수 있습니다")
        return layout

    def report(db: Session, reservation: BookingReservation | None, selected: list[SelectedFloor],
               stock: list[StockLine], pins: list[LayoutPin]) -> BookingStockReport:
        base = selected[0]
        choices = [row.choice() for row in selected]
        selected_by_pin = {(c.layout_id, c.revision): c for c in choices}
        reserved = [selected_by_pin.get((p.layout_id, p.revision)) or read_floor(db, db.get(Layout, p.layout_id), p.revision).choice()
                    for p in pins]
        return BookingStockReport(version=reservation.version if reservation else 0,
                                  reserved_layout_id=reserved[0].layout_id if reserved else None,
                                  reserved_revision=reserved[0].revision if reserved else None,
                                  selected_scope=choices, reserved_scope=reserved,
                                  options=floor_options(db, base, {floor.id for floor in base.geometry.floors}),
                                  rows=booking_stock_rows(db, stock, base.layout.event))

    @app.get(path)
    def get_booking_stock(layout_id: uuid.UUID, number: int, response: Response, db: db_dependency,
                          include: Annotated[list[str] | None, Query()] = None, use_reserved: bool = False) -> BookingStockReport:
        # Pin, stock and overlapping events must come from the same instant even
        # while another operator replaces a booking or edits the team inventory.
        db.execute(text("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY"))
        layout = booking_layout(db, layout_id)
        if include and use_reserved:
            raise HTTPException(422, "저장된 배정과 직접 선택한 층은 함께 요청할 수 없습니다")
        selected = booking_scope(db, layout, number, preview_pins(include or []))
        reservation = db.get(BookingReservation, layout.event_id)
        pins = reservation_pins(db, reservation)
        if use_reserved and pins:
            anchor, *extras = pins
            selected = booking_scope(db, db.get(Layout, anchor.layout_id), anchor.revision, extras)
        response.headers["Cache-Control"] = "private, no-store"
        stock = count_stock(db, [row.doc for row in selected])
        return report(db, reservation, selected, stock, pins)

    @app.put(path)
    def change_booking_stock(layout_id: uuid.UUID, number: int, body: BookingStockChange,
                             response: Response, db: db_dependency) -> BookingStockReport:
        layout = booking_layout(db, layout_id)
        event = layout.event
        # Serialize bookings on the same team's calendar day, including two distinct
        # events that both try to use the remaining stock at the same time.
        lock = f"booking-stock:{db.info['workspace_id']}:{event.event_date}"
        db.execute(text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"), {"key": lock})
        db.get(VenueVersion, layout.venue_version_id, with_for_update={"read": True})
        reservation = db.get(BookingReservation, event.id)
        version = reservation.version if reservation else 0
        reserve = body.action == "reserve"
        pins = reservation_pins(db, reservation)
        selected = booking_scope(db, layout, number, body.additional_layouts)
        same_anchor = reservation is not None and (reservation.layout_id, reservation.revision) == (layout_id, number)
        same_scope = {(p.layout_id, p.revision) for p in pins} == {(r.layout.id, r.number) for r in selected}
        same_state = same_scope if reserve else same_anchor and not reservation.active
        if body.expected_version != version and not (same_state and body.expected_version == version - 1):
            raise HTTPException(409, "집기 배분이 변경되었습니다. 새로고침 후 다시 확인하세요")
        if not reserve and reservation and (not same_anchor or (pins and body.additional_layouts and not same_scope)):
            raise HTTPException(409, "현재 배분한 배치 버전을 확인한 뒤 해제하세요")
        if reserve and len(pins) > 1 and "additional_layouts" not in body.model_fields_set:
            raise HTTPException(409, "이미 여러 층이 배정돼 있습니다. 함께 배정할 층을 확인한 뒤 교체하세요")
        stock = count_stock(db, [row.doc for row in selected])
        if reserve and not stock and not same_state:
            raise HTTPException(422, "배분할 집기가 없습니다. 카탈로그 가구나 팀 모델이 있는 배치를 선택하세요")
        if not same_state and (reserve or reservation is not None):
            if reserve and (reservation is None or not reservation.active):
                # Same-day allocations already hold the calendar lock. Keep the
                # last rank on release so rebooking always goes to the end.
                last = db.scalar(select(func.max(BookingReservation.allocation_order)).join(Event, BookingReservation.event_id == Event.id)
                                 .where(Event.event_date == event.event_date))
                if reservation is None:
                    reservation = BookingReservation(event_id=event.id)
                    db.add(reservation)
                reservation.allocation_order = (last or 0) + 1
            reservation.layout_id = layout_id
            reservation.revision = number
            reservation.active = reserve
            reservation.version = version + 1
            # Freeze model identities and physical unit counts, including currently
            # untracked items. Later inventory registration can still account for them.
            reservation.quantities = {row.model_key: row.required for row in stock} if reserve else {}
            db.flush()
            db.execute(delete(BookingReservationFloor).where(BookingReservationFloor.event_id == event.id))
            if reserve:
                db.add_all(BookingReservationFloor(event_id=event.id, layout_id=row.layout.id, revision=row.number, position=i)
                           for i, row in enumerate(selected[1:], start=1))
        result = report(db, reservation, selected, stock, reservation_pins(db, reservation))
        db.commit()
        response.headers["Cache-Control"] = "private, no-store"
        return result

    @app.put("/v1/furniture-stock/{model_key}")
    def save(model_key: str, body: StockValue, db: db_dependency) -> StockValue:
        if not db.info.get("workspace_id"):
            raise HTTPException(401, "팀 보유 수량을 저장하려면 로그인하세요")
        prefix, _, value = model_key.partition(":")
        if not value or len(value) > 200 or prefix not in {"asset", "preset"}:
            raise HTTPException(422, "가구 모델을 확인하세요")
        if prefix == "asset":
            try:
                asset = db.get(VenueAsset, uuid.UUID(value))
            except ValueError:
                asset = None
            if not asset or asset.kind != "prop_glb" or str(asset.id) != value or "team_copy" in asset.meta:
                raise HTTPException(404, "팀에서 사용할 수 있는 가구 원본을 찾을 수 없습니다")
        # A blank count means untracked. Retain the row/version after clearing it
        # so that a stale editor cannot resurrect an earlier count.
        db.execute(insert(FurnitureStock).values(model_key=model_key, label=body.label, quantity=None, revision=0)
                   .on_conflict_do_nothing(index_elements=["model_key"]))
        item = db.get(FurnitureStock, model_key, with_for_update=True)
        if item.revision != body.revision and (item.quantity != body.quantity or item.label != body.label):
            raise HTTPException(409, "다른 팀원이 보유 수량을 수정했습니다. 새로고침 후 다시 확인하세요")
        if (item.quantity, item.label) != (body.quantity, body.label):
            item.quantity, item.label = body.quantity, body.label
            item.revision += 1
        db.commit()
        return StockValue(label=item.label, quantity=item.quantity, revision=item.revision)
