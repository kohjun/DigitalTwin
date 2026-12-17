"""Structured constraints shared by conversation, placement and measurement."""

import uuid
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field

Identifier = Annotated[str, Field(min_length=1, max_length=150)]


class EventBrief(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, allow_inf_nan=False)
    purpose: Literal["lecture", "workshop", "banquet", "meeting", "networking", "general"] | None = None
    attendees: int | None = Field(default=None, ge=1, le=1000)
    seats: int | None = Field(default=None, ge=0, le=1000)
    aisle_m: float | None = Field(default=None, ge=0.4, le=20)
    fixed_ids: list[Identifier] = Field(default_factory=list, max_length=200)
    keep_kinds: list[Identifier] = Field(default_factory=list, max_length=24)
    prefer_window: bool = False
    room_id: Identifier | None = None
    route_to: Literal["front", "stage", "counter"] | None = None
    budget_krw: int | None = Field(default=None, ge=0, le=10**12)


class EventRoute(BaseModel):
    label: str
    width_m: float | None = Field(default=None, ge=0)
    bottleneck: tuple[float, float] | None = None
    path: list[tuple[float, float]] = Field(default_factory=list)
    note: str = ""


class EventScenario(BaseModel):
    """User inputs only. Derived measurements must be recomputed against current layout heads."""

    model_config = ConfigDict(extra="forbid")
    base_key: uuid.UUID
    brief: EventBrief


class EventAssessment(BaseModel):
    brief: EventBrief
    seats: int
    accessible: int
    standing: int
    standing_area_m2: float
    furniture: int
    tables: int
    extra_cost_krw: int
    route: EventRoute
    window_seats: int | None
    problems: list[str]
    unverified: list[str]
