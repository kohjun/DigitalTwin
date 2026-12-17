"""Build a field handoff from the two archived inputs used in an operations study."""

from collections import Counter

from edt_domain.geometry import footprint_polygon
from edt_domain.schema import Bin, Footprint, LayoutDoc, OpenService, PolygonFootprint
from edt_domain.simulation_input import SimulationInput
from pydantic import BaseModel

from .operations_study import OperationsOption, OperationsStudy


class SheetShift(BaseModel):
    role: str
    station: str
    start: str
    end: str
    count: int


class SheetCounter(BaseModel):
    station: str
    units: int
    previous_units: int


class SheetMove(BaseModel):
    object_id: str
    label: str
    from_m: tuple[float, float]
    to_m: tuple[float, float]


class SheetMetrics(BaseModel):
    wait_s: float | None
    queue_peak: float | None
    density: float | None

    @classmethod
    def from_option(cls, option: OperationsOption):
        return cls(wait_s=option.wait_s, queue_peak=option.queue_peak, density=option.density)


class OperationsSheet(BaseModel):
    participants: int
    staff_count: int
    gate_open: str
    official_start: str
    arrivals: list[Bin]
    departures: list[Bin]
    staff_shifts: list[SheetShift]
    reception: list[SheetCounter]
    furniture_moves: list[SheetMove]
    baseline_metrics: SheetMetrics
    selected_metrics: SheetMetrics
    selection_detail: str
    comparison_note: str


ROLE_NAMES = {
    "guide": "안내",
    "reception": "접수",
    "food": "식음료",
    "stage": "무대",
    "booth": "부스",
    "photo_zone": "포토존",
    "gate": "입장",
    "service": "현장 운영",
}


def _station_labels(layout: LayoutDoc) -> dict[str, str]:
    label_counts = Counter(item.label for item in layout.objects)
    return {o.id: o.label if label_counts[o.label] == 1 else f"{o.label} ({o.id})" for o in layout.objects}


def _staff_shifts(layout: LayoutDoc, stations: dict[str, str]) -> list[SheetShift]:
    shifts: Counter[tuple[str, str, str, str]] = Counter()
    for person in layout.staff:
        station = stations.get(person.assigned_object)
        if station is None:
            x, y = person.position
            station = f"지정 위치 ({x:g}, {y:g})m"
        role = ROLE_NAMES.get(person.role, person.role)
        shifts[(person.shift.start, person.shift.end, station, role)] += 1
    return [
        SheetShift(role=role, station=station, start=start, end=end, count=n)
        for (start, end, station, role), n in sorted(shifts.items())
    ]


def _center(footprint: Footprint) -> tuple[float, float]:
    if isinstance(footprint, PolygonFootprint):
        point = footprint_polygon(footprint).centroid
        return round(point.x, 3), round(point.y, 3)
    return tuple(round(value, 3) for value in footprint.center)


def build_operations_sheet(
    baseline: SimulationInput,
    selected: SimulationInput,
    *,
    study: OperationsStudy,
    option: OperationsOption,
) -> OperationsSheet:
    before = {o.id: o for o in baseline.layout.objects}
    stations = _station_labels(selected.layout)
    reception, moves = [], []
    for item in selected.layout.objects:
        prior = before.get(item.id)
        service = item.service
        if item.type == "reception" and service is not None and not isinstance(service, OpenService):
            old_service = prior.service if prior else None
            old_units = old_service.units if old_service and not isinstance(old_service, OpenService) else 0
            reception.append(
                SheetCounter(station=stations[item.id], units=service.units, previous_units=old_units)
            )
        if prior and item.footprint != prior.footprint:
            origin, target = _center(prior.footprint), _center(item.footprint)
            if origin != target:
                moves.append(SheetMove(object_id=item.id, label=item.label, from_m=origin, to_m=target))
    baseline_option = next(o for o in study.options if o.key == "baseline")
    demand = selected.demand
    return OperationsSheet(
        participants=demand.total_participants,
        staff_count=len(selected.layout.staff),
        gate_open=demand.arrival.gate_open,
        official_start=demand.arrival.official_start,
        arrivals=sorted(demand.arrival.bins, key=lambda b: (b.start, b.end)),
        departures=sorted(demand.departure.bins, key=lambda b: (b.start, b.end)),
        staff_shifts=_staff_shifts(selected.layout, stations),
        reception=reception,
        furniture_moves=moves,
        baseline_metrics=SheetMetrics.from_option(baseline_option),
        selected_metrics=SheetMetrics.from_option(option),
        selection_detail=option.detail,
        comparison_note=study.headline,
    )
