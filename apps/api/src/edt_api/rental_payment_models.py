"""Order ledger for a single, quoted rental. These orders never create subscriptions."""

from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import DateTime, ForeignKey, String
from sqlalchemy.orm import Mapped, mapped_column

from .workspace_models import Registry


class RentalPayment(Registry):
    __tablename__ = "gp_rental_payment"

    order_id: Mapped[str] = mapped_column(String(40), primary_key=True)
    rental_id: Mapped[UUID] = mapped_column(ForeignKey("gp_rental.id"), index=True)
    mode: Mapped[str] = mapped_column(String(8))
    merchant: Mapped[str] = mapped_column(String(64))
    amount_krw: Mapped[int]
    state: Mapped[str] = mapped_column(String(12))
    # Reconcile by order ID, matching the payment key without logging or returning it.
    payment_digest: Mapped[str | None] = mapped_column(String(64))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(UTC))
