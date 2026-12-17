"""시뮬레이션 1회 실행. 1초 행동 틱과 보행 엔진 스텝을 번갈아 수행합니다."""

from __future__ import annotations

import hashlib
import json
import math
import time
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np
from edt_domain.compiler import CompiledSpace, CompileError, compile_space
from edt_domain.geometry import queue_positions
from edt_domain.schema import (
    GATHER_DEFAULT_MIN,
    DemandPlan,
    LayoutDoc,
    OpenService,
    Point,
    VenueGeometry,
    clock_to_s,
)
from edt_domain.zones import resolve_zones
from shapely import contains_xy
from shapely.geometry import LineString, Polygon
from shapely.ops import unary_union

from .bottleneck import find_bottlenecks
from .demand import build_agents
from .density import DensityGrid, compute_density
from .engine import Engine, EngineConfig
from .full_event import FullEvent
from .model import Agent, State
from .perception import VisibilityIndex
from .social import GroupSocial
from .stations import OpenStation, QueuedStation, Station, build_stations
from .zones import zone_counts, zone_summary

# 현장 측정 간격(5분)에 맞춰 시계열을 남깁니다.
SERIES_STEP_S = 300
# 타임라인: 세션 끝나기 이 시간 전까지 들어온 사람만 새로 초대합니다.
LATE_JOIN_CUTOFF_S = 300.0
# 시간대별 혼잡 지도(docs/05 B1): 지도 칸 크기, 저장할 최소 밀도, "붐빔" 기준(명/㎡), 세션 종료 후 보는 시간
SLOT_CELL_M = 1.0
SLOT_MIN_DENSITY = 0.2
SLOT_CROWDED_PM2 = 1.0
AFTER_SESSION_WINDOW_S = 600.0
# 머무는 시간이 정해진 사람은 떠나기 이만큼 전부터는 새로 둘러보지 않습니다.
EXPLORE_STOP_BEFORE_S = 120.0
# 먹거리·휴게 수요를 받는 시설 유형
FOOD_TYPES = frozenset({"food", "rest_area"})
# 정원 초과로 서서 보는 사람은 시설에서 가까운 빈 자리 중 이만큼에서 고릅니다.
OVERFLOW_NEAREST_POINTS = 6
STUCK_AFTER_S = 120.0
ABANDON_AFTER_S = 600.0
STUCK_MOVE_M = 0.1
NULL_COORD = -32768

# 정지한 사람은 엔진에서 절대 비켜주지 않으므로 실제의 "지나갈게요"를 짧은 이동으로 표현합니다.
SQUEEZE_AFTER_S = 5.0
SQUEEZE_NEIGHBOR_M = 0.9
SQUEEZE_DISTANCES_M = (0.8, 1.2, 1.6)
SQUEEZE_ANGLES_DEG = (0, 20, -20, 40, -40, 60, -60, 80, -80)
SQUEEZE_CLEARANCE_M = 0.45
SQUEEZE_MIN_GAIN_M = 0.2
DEADLOCK_AFTER_S = 20.0
ESCAPE_DIRECTIONS = 12

MOVING_STATES = (State.WALKING, State.TO_SERVICE, State.EXITING, State.TO_SEAT, State.CIRCULATING)
LEAVABLE_STATES = (State.WALKING, State.QUEUED, State.LINGERING, State.DECIDING)
STANDING_STATES = (State.QUEUED, State.IN_SERVICE, State.LINGERING, State.STANDING, State.TALKING)


@dataclass(frozen=True)
class Case:
    venue: VenueGeometry
    layout: LayoutDoc
    demand: DemandPlan

    @classmethod
    def load(cls, directory: Path | str) -> Case:
        root = Path(directory)
        read = lambda name: json.loads((root / name).read_text(encoding="utf-8"))
        return cls(
            venue=VenueGeometry.model_validate(read("venue.json")),
            layout=LayoutDoc.model_validate(read("layout.json")),
            demand=DemandPlan.model_validate(read("demand.json")),
        )


@dataclass(frozen=True)
class BehaviorParams:
    """다음 목적지 선택 계수. 초기값이며 M5 현장 데이터로 보정합니다."""

    beta_travel_per_s: float = 0.02
    beta_queue_per_s: float = 0.005
    linger_min_s: float = 30.0
    linger_max_s: float = 60.0


@dataclass(frozen=True)
class RunOptions:
    seed: int = 1
    engine: EngineConfig = field(default_factory=EngineConfig)
    behavior: BehaviorParams = field(default_factory=BehaviorParams)
    tick_s: float = 1.0
    max_s: float | None = None
    wall_limit_s: float | None = None


class RunTimedOut(Exception):
    pass


@dataclass
class RunResult:
    summary: dict
    positions: np.ndarray
    states: np.ndarray
    tick_s: float
    space: CompiledSpace
    stuck_log: list[dict] = field(default_factory=list)
    density: DensityGrid | None = None
    conversations: list[dict] = field(default_factory=list)
    event_intervals: list[dict] = field(default_factory=list)
    event_chats: list[dict] = field(default_factory=list)


def _clock_text(seconds: float) -> str:
    minutes = int(seconds // 60) % (24 * 60)
    return f"{minutes // 60:02d}:{minutes % 60:02d}"


class Run:
    def __init__(self, case: Case, options: RunOptions | None = None):
        options = options or RunOptions()
        self.case = case
        self.options = options
        self.space = compile_space(case.venue, case.layout)
        if not self.space.ok:
            raise CompileError(self.space.errors)

        self.rng = np.random.default_rng(options.seed)
        self.t0 = clock_to_s(case.demand.arrival.gate_open)
        discovery = case.demand.discovery
        self.discovery = discovery if discovery is not None and discovery.enabled else None
        discoverable = (
            frozenset(o.id for o in case.layout.objects if o.type in self.discovery.types and o.service is not None) if self.discovery else frozenset()
        )
        self.agents = build_agents(case.demand, self.rng, self.t0, discoverable)
        self.outside = deque(self.agents)
        self.active: list[Agent] = []

        self.entries = [p for p in self.space.portals if p.is_entry]
        zones = [z for p in self.space.portals if p.is_exit for z in p.exit_zones]
        self.exit_centers = [z.centroid.coords[0] for z in zones]
        self.engine = Engine(self.space.walkable, zones, options.engine, options.seed)
        self.stations: dict[str, Station] = build_stations(
            case.layout, self.space.clear, self, self.t0,
            mandatory_ids=frozenset(case.demand.itinerary.prefix + case.demand.itinerary.suffix),
        )
        self.view: VisibilityIndex | None = None
        self.attract: dict[str, float] = {}
        if self.discovery:
            d = self.discovery
            self.view = VisibilityIndex(case.venue, case.layout, self.space.walkable, sorted(discoverable), d.view_range_m, d.eye_height_m)
            self.view_cos = math.cos(math.radians(min(d.view_angle_deg, 359.0) / 2))
            # 정면 폭 3m를 기준으로 넓은 부스는 더 눈에 띕니다(0.5–1.5배).
            self.attract = {o.id: min(1.5, max(0.5, o.footprint.size[0] / 3.0)) for o in case.layout.objects if o.id in discoverable and hasattr(o.footprint, "size")}
        self.previous_positions: dict[int, Point] = {}
        # 일행: 첫 사람이 리더. 따라가는 사람은 리더가 고른 곳을 고르고 리더를 따라 둘러보며 함께 나갑니다.
        self.leaders: dict[int, Agent] = {}
        for agent in self.agents:
            self.leaders.setdefault(agent.group_id, agent)
        self._spread: list[float] = []
        self.linger_points = self._linger_points(48)
        self.rest_stations = [o.id for o in case.layout.objects if o.type == "rest_area" and o.id in self.stations]
        self.reception_ids = frozenset(o.id for o in case.layout.objects if o.type == "reception")
        self.food_stations = [o.id for o in case.layout.objects if o.type in FOOD_TYPES and o.id in self.stations]
        labels = {o.id: o.label for o in case.layout.objects}
        self.programs = []
        for p in case.demand.programs:
            station = self.stations.get(p.object_id)
            if station is None:
                continue
            start, end = clock_to_s(p.start) - self.t0, clock_to_s(p.end) - self.t0
            gather = (p.gather_min if p.gather_min is not None else GATHER_DEFAULT_MIN[p.kind]) * 60
            capacity = p.capacity
            if isinstance(station, OpenStation):
                capacity = min(p.capacity or len(station.slots), len(station.slots))
                station.open_for_session(max(0.0, start - gather), end)
            self.programs.append(
                {
                    "key": f"{p.object_id}@{p.start}",
                    "title": p.title or labels.get(p.object_id, p.object_id),
                    "station": p.object_id,
                    "clock": (p.start, p.end),
                    "start": start,
                    "end": end,
                    "gather_at": max(0.0, start - gather),
                    "attendance": p.attendance,
                    "capacity": capacity,
                    "overflow": p.overflow,
                    "after_food": p.after_food,
                    "invited": 0,
                    "turned_away": 0,
                    "overflow_count": 0,
                    "after_food_count": 0,
                    "at_start": None,
                    "peak": 0,
                }
            )
        self.agenda = sorted(self.programs, key=lambda p: (p["start"], p["key"]))
        self.breaks = [
            {
                "label": b.label,
                "clock": (b.start, b.end),
                "start": clock_to_s(b.start) - self.t0,
                "end": clock_to_s(b.end) - self.t0,
                "share": b.share,
                "fired": False,
                "sent": 0,
                "food_peak": 0,
            }
            for b in case.demand.breaks
        ]

        self.current_positions: dict[int, Point] = {}
        self.stuck_log: list[dict] = []
        self.entered_count = 0
        self._series_entered: list[int] = []
        self._series_queues: dict[str, list[int]] = {sid: [] for sid in self.stations}
        self._frames_xy: list[np.ndarray] = []
        self._frames_state: list[np.ndarray] = []
        self.social = GroupSocial(self)
        self.guides = [
            (s.position, clock_to_s(s.shift.start) - self.t0, clock_to_s(s.shift.end) - self.t0)
            for s in case.layout.staff if s.role == "guide"
        ]
        self.guided_changes = 0
        self.crowd_changes = 0
        self.event: FullEvent | None = None
        itinerary = case.demand.itinerary
        if itinerary.event_minutes:
            if (itinerary.free_visit or itinerary.suffix or case.demand.programs or case.demand.breaks
                    or not set(itinerary.prefix) <= self.reception_ids):
                raise ValueError("착석 리허설은 접수 이후의 별도 방문 일정과 함께 사용할 수 없습니다.")
            self.event = FullEvent(self, max(clock_to_s(b.end) - self.t0 for b in case.demand.departure.bins))

    # 시설이 호출하는 Context ----------------------------------------------------

    def position(self, agent: Agent) -> Point:
        return self.current_positions[agent.engine_id]

    def send(self, agent: Agent, point: Point) -> None:
        if agent.target != point:
            agent.target = point
            self.engine.send_to(agent.engine_id, point)

    def finished(self, agent: Agent, t: float) -> None:
        if agent.station is not None:
            agent.last_station = agent.station.id
            agent.done.add(agent.station.id)
            until = agent.program_until.pop(agent.station.id, None)
            if until is not None and t >= until - 1.0:
                agent.sessions_attended += 1
            elif agent.station.id not in self.reception_ids:
                agent.visits += 1
            if until is not None and t >= until - 1.0:
                # 세션이 끝나 나왔습니다. 일부는 바로 먹거리·휴게로 갑니다.
                program = next((p for p in self.programs if p["station"] == agent.station.id and p["end"] == until), None)
                if program and program["after_food"] > 0 and float(self.rng.random()) < program["after_food"] and self._send_to_food(agent, t):
                    program["after_food_count"] += 1
        agent.station = None
        agent.state = State.DECIDING

    # 실행 -----------------------------------------------------------------------

    def run(self, on_progress: Callable[[float], None] | None = None) -> RunResult:
        """on_progress에는 0에서 1 사이의 진행률이 전달됩니다."""
        options = self.options
        steps = max(1, round(options.tick_s / options.engine.dt_s))
        last_departure = max(clock_to_s(b.end) - self.t0 for b in self.case.demand.departure.bins)
        max_s = options.max_s if options.max_s is not None else (
            last_departure + (self.event.duration if self.event else 0) + 3600.0
        )

        started = time.perf_counter()
        self._record()
        self._sample_series()
        next_sample = float(SERIES_STEP_S)
        t = 0.0
        while t < max_s and (self.outside or self.active):
            self.engine.iterate(steps)
            t = self.engine.time
            self.current_positions = self.engine.positions()
            self._collect_exited(t)
            self._spawn_due(t)
            self._fire_programs(t)
            for station in self.stations.values():
                station.tick(t)
            if self.view is not None:
                self._perceive(t)
            self._update_agents(t)
            self._record()
            if t >= next_sample - 1e-6:
                self._sample_series()
                next_sample += SERIES_STEP_S
            if on_progress is not None:
                on_progress(min(1.0, t / max_s))
            if options.wall_limit_s is not None and time.perf_counter() - started > options.wall_limit_s:
                raise RunTimedOut(f"실행 시간이 제한 {options.wall_limit_s:.0f}초를 넘었습니다")
        return self._result(t, time.perf_counter() - started)

    def _collect_exited(self, t: float) -> None:
        for agent in self.active:
            if agent.state != State.SEATED and agent.engine_id not in self.current_positions:
                agent.state = State.GONE
                agent.exited_s = t
        self.active = [a for a in self.active if a.state is not State.GONE]

    def _spawn_due(self, t: float) -> None:
        """도착 순서대로 입장시킵니다. 막히면 입구 밖에서 다음 틱까지 기다립니다."""
        # Decisions run after spawning. Count this tick's arrivals before admitting the next guest.
        reserved: dict[str, int] = {}
        while self.outside and self.outside[0].arrival_s <= t:
            agent = self.outside[0]
            first = self.stations[agent.route[0]] if agent.route else None
            if isinstance(first, QueuedStation) and first.on_full == "wait_outside" and first.is_open(t):
                key = agent.route[0]
                pending = reserved.get(key, 0)
                if len(first.line) + len(first.inbound) + pending >= len(first.slots):
                    return
                reserved[key] = pending + 1
            if not self._place(agent):
                return
            self.outside.popleft()
            agent.entered_s = t
            self.entered_count += 1
            agent.state = State.DECIDING
            agent.anchor = self.current_positions[agent.engine_id]
            agent.anchor_t = t
            self.active.append(agent)
            for program in self.agenda:
                # 짧은 프로그램도 시작 전에는 초대합니다. 집결과 입장이 같은 틱이어도 한 번만 등록합니다.
                if t < max(program["start"], program["end"] - LATE_JOIN_CUTOFF_S):
                    self._plan(agent, program)
            for window in self.breaks:
                if window["start"] <= t < window["end"] and float(self.rng.random()) < window["share"] and self._send_to_food(agent, t):
                    window["sent"] += 1

    def _fire_programs(self, t: float) -> None:
        """세션 시작·최대 인원을 기록하고 휴식 시간에는 일부를 먹거리·휴게로 보냅니다."""
        for program in self.programs:
            if program["start"] <= t <= program["end"]:
                present = self._attendees_present(program)
                program["peak"] = max(program["peak"], present)
                if program["at_start"] is None:
                    program["at_start"] = present
        for window in self.breaks:
            if not window["fired"] and t >= window["start"]:
                window["fired"] = True
                for agent in self.active:
                    if agent.state is not State.EXITING and float(self.rng.random()) < window["share"] and self._send_to_food(agent, t):
                        window["sent"] += 1
            if window["start"] <= t <= window["end"] and self.food_stations:
                load = sum(self.stations[s].observed_count() for s in self.food_stations)
                window["food_peak"] = max(window["food_peak"], load)

    def _stand_near(self, agent: Agent, station: Station, until: float) -> None:
        anchor = station.anchor
        nearest = sorted(self.linger_points, key=lambda p: math.dist(p, anchor))[:OVERFLOW_NEAREST_POINTS]
        agent.state = State.LINGERING
        agent.ready_at = until
        self.send(agent, nearest[int(self.rng.integers(len(nearest)))])

    def _slot_definitions(self) -> list[dict]:
        """타임라인에서 "어디가 막히나"를 물을 시간대: 세션 집결, 세션 종료 직후, 휴식, 도착 피크, 퇴장 피크."""
        origin = self.t0
        window = lambda a, b: (a, b)
        slots: list[dict] = []
        for p in self.programs:
            slots.append({"key": f"gather:{p['key']}", "label": f"{p['title']} 집결", "kind": "gather", "span": window(p["gather_at"], p["start"])})
            slots.append({"key": f"after:{p['key']}", "label": f"{p['title']} 종료 직후", "kind": "after", "span": window(p["end"], p["end"] + AFTER_SESSION_WINDOW_S)})
        for b in self.breaks:
            slots.append({"key": f"break:{b['label']}@{b['clock'][0]}", "label": b["label"], "kind": "break", "span": window(b["start"], b["end"])})
        arrival = max(self.case.demand.arrival.bins, key=lambda b: b.count)
        slots.append({"key": "arrival_peak", "label": "도착 피크", "kind": "arrival", "span": window(clock_to_s(arrival.start) - origin, clock_to_s(arrival.end) - origin)})
        departure = max(self.case.demand.departure.bins, key=lambda b: b.count)
        slots.append({"key": "departure_peak", "label": "퇴장 피크", "kind": "departure", "span": window(clock_to_s(departure.start) - origin, clock_to_s(departure.end) - origin)})
        return [s for s in slots if s["span"][1] > s["span"][0]]

    def _slot_maps(self, density: DensityGrid) -> dict:
        """슬롯마다 칸별 최대 밀도(30초 평균 중 가장 붐빈 순간)를 1m 칸으로 줄여 듬성하게 저장합니다."""
        values = density.values
        frames, ny, nx = values.shape
        pad_y, pad_x = ny % 2, nx % 2
        out_ny, out_nx = (ny + pad_y) // 2, (nx + pad_x) // 2
        rows = []
        for slot in self._slot_definitions():
            first = max(0, int(slot["span"][0] // density.frame_s))
            last = min(frames, math.ceil(slot["span"][1] / density.frame_s))
            if last <= first:
                continue
            peak = values[first:last].max(axis=0)
            if pad_y or pad_x:
                peak = np.pad(peak, ((0, pad_y), (0, pad_x)))
            coarse = peak.reshape(out_ny, 2, out_nx, 2).max(axis=(1, 3))
            ys, xs = np.nonzero(coarse >= SLOT_MIN_DENSITY)
            rows.append(
                {
                    "key": slot["key"],
                    "label": slot["label"],
                    "kind": slot["kind"],
                    "start": _clock_text(self.t0 + slot["span"][0]),
                    "end": _clock_text(self.t0 + slot["span"][1]),
                    "peak_pm2": round(float(coarse.max()), 2),
                    "crowded_cells": int((coarse >= SLOT_CROWDED_PM2).sum()),
                    "cells": [[int(x), int(y), round(float(coarse[y, x]), 2)] for x, y in zip(xs, ys, strict=True)],
                }
            )
        return {"origin": [round(density.origin[0], 2), round(density.origin[1], 2)], "cell_m": SLOT_CELL_M, "nx": out_nx, "ny": out_ny, "rows": rows}

    def _profile_rows(self) -> dict[str, dict]:
        """참가자 유형별 입장 인원, 평균 체류(분), 1인 평균 방문 시설 수, 세션 참석 비율."""
        rows: dict[str, dict] = {}
        for profile in self.case.demand.profiles:
            members = [a for a in self.agents if a.profile_id == profile.id and a.entered_s is not None]
            stays = [(a.exited_s - a.entered_s) / 60 for a in members if a.exited_s is not None]
            rows[profile.id] = {
                "label": profile.label or profile.id,
                "entered": len(members),
                "stay_mean_min": round(float(np.mean(stays)), 1) if stays else None,
                "visits_mean": round(float(np.mean([a.visits for a in members])), 2) if members else None,
                "session_share": round(sum(1 for a in members if a.sessions_attended > 0) / len(members), 3) if members else None,
            }
        return rows

    def _attendees_committed(self, program: dict) -> int:
        """정원 판정용: 자리를 예약하고 오는 중인 참석자까지 셉니다."""
        station = self.stations[program["station"]]
        if isinstance(station, OpenStation):
            return sum(1 for agent in station.taken if agent.program_until.get(program["station"]) == program["end"])
        return station.observed_count()

    def _attendees_present(self, program: dict) -> int:
        """세션 참석자 중 지금 시설 안에 있는 사람. 지나가다 들른 관람객은 세지 않습니다."""
        station = self.stations[program["station"]]
        if isinstance(station, OpenStation):
            return sum(1 for agent in station.leaving_at if agent.program_until.get(program["station"]) == program["end"])
        return station.observed_count()

    def _plan(self, agent: Agent, program: dict) -> None:
        """이 세션에 갈지 봅니다. 보통은 참가자를 만들 때(개인 일정) 정해 두고, 아니면 여기서 한 번만 정합니다."""
        key = program["key"]
        if key not in agent.programs_seen:
            agent.programs_seen.add(key)
            if float(self.rng.random()) < program["attendance"]:
                agent.planned.add(key)
        if key in agent.planned and key not in agent.pending_programs:
            agent.pending_programs.add(key)
            program["invited"] += 1
            # 자유 방문으로 먼저 들어가면 같은 장소의 집결과 정원 검사를 건너뛰게 됩니다.
            if program["station"] in agent.wishes:
                agent.wishes.remove(program["station"])

    def _join_program(self, agent: Agent, t: float) -> bool:
        """접수를 마친 뒤 시작 순서대로 참석합니다. 다음 집결이 현재 세션의 종료 시각을 바꾸지 않습니다."""
        for program in self.agenda:
            key = program["key"]
            if key not in agent.pending_programs or t < program["gather_at"]:
                continue
            agent.pending_programs.remove(key)
            if t >= program["end"]:
                continue
            station = self.stations[program["station"]]
            if program["capacity"] is not None and self._attendees_committed(program) >= program["capacity"]:
                if program["overflow"] == "leave":
                    program["turned_away"] += 1
                    continue
                program["overflow_count"] += 1
                self._stand_near(agent, station, program["end"] + float(self.rng.uniform(0.0, 60.0)))
                return True
            if station.is_open(t) and station.has_room():
                agent.program_until[station.id] = program["end"]
                self._enter(agent, station, t)
                return True
            agent.pending_programs.add(key)
            self._stand_near(agent, station, min(t + 30.0, program["end"]))
            return True
        return False

    def _send_to_food(self, agent: Agent, t: float) -> bool:
        """열려 있는 먹거리·휴게 시설 하나를 골라 다음 목적지로 넣습니다."""
        options = [s for s in self.food_stations if self.stations[s].is_open(t) and s not in agent.route]
        if not options or agent.engine_id not in self.current_positions:
            return False
        # 입장 시 지정된 필수 접수·안내는 휴식보다 먼저 처리합니다.
        agent.route.append(self._choose(agent, options, t))
        return True

    def _place(self, agent: Agent) -> bool:
        start = int(self.rng.integers(len(self.entries)))
        for i in range(len(self.entries)):
            for point in self.entries[(start + i) % len(self.entries)].spawn_points:
                agent_id = self.engine.spawn(point, agent.speed)
                if agent_id is not None:
                    agent.engine_id = agent_id
                    agent.target = point
                    self.current_positions[agent_id] = point
                    return True
        return False

    def _leader_of(self, agent: Agent) -> Agent | None:
        leader = self.leaders.get(agent.group_id)
        return None if leader is None or leader is agent else leader

    def _pace(self, agent: Agent, browsing: bool) -> None:
        """둘러볼 때는 천천히, 목적지로 갈 때는 평소 속도로 걷습니다."""
        if agent.browsing == browsing or agent.engine_id is None or agent.engine_id not in self.current_positions:
            return
        agent.browsing = browsing
        self.engine.set_speed(agent.engine_id, agent.speed * (agent.browse_factor if browsing else 1.0))

    def _update_agents(self, t: float) -> None:
        if self.event:
            self.event.advance(t)
        if int(t) % 10 == 0:
            self._sample_spread()
        for agent in self.active:
            if self.event and agent in self.event.assigned:
                self._watch_stuck(agent, t)
                continue
            leader = self._leader_of(agent)
            if leader is not None and leader.state in (State.EXITING, State.GONE) and agent.state in LEAVABLE_STATES and agent.station is None:
                # 리더가 나가면 일행도 함께 나갑니다.
                self._go_exit(agent)
                continue
            if t >= agent.departure_s and agent.state in LEAVABLE_STATES:
                self._go_exit(agent)
            elif agent.state is State.DECIDING or (agent.state is State.LINGERING and t >= agent.ready_at):
                self._decide(agent, t)
            self._watch_stuck(agent, t)
        self.active = [a for a in self.active if a.state is not State.GONE]

    # 행동 -----------------------------------------------------------------------

    def _after_service(self, agent: Agent) -> None:
        """방금 이용한 시설을 기준으로 재방문과 휴식을 정합니다."""
        finished = agent.last_station
        agent.last_station = None
        if finished is None:
            return
        if finished in agent.free_visits and finished not in agent.revisited and float(self.rng.random()) < agent.revisit_probability:
            agent.revisited.add(finished)
            agent.wishes.append(finished)
        if self.rest_stations and finished not in self.rest_stations and float(self.rng.random()) < agent.rest_probability:
            agent.route.insert(0, self.rest_stations[int(self.rng.integers(len(self.rest_stations)))])

    def _decide(self, agent: Agent, t: float) -> None:
        agent.exploring = False
        self._after_service(agent)
        if agent.pending_programs and not agent.route and self._join_program(agent, t):
            return
        if self.social.pause(agent, t):
            return
        leader = self._leader_of(agent)
        if leader is not None and not agent.route and leader.state not in (State.OUTSIDE,) and leader.engine_id in self.current_positions:
            self._follow(agent, leader, t)
            return
        while agent.route:
            station = self.stations[agent.route[0]]
            if station.is_open(t) and station.has_room():
                agent.route.pop(0)
                self._enter(agent, station, t)
                return
            if station.opens_later(t) and not station.is_open(t):
                self._linger(agent, t)
                return
            if station.is_open(t) and self._still_patient(agent, t):
                self._linger(agent, t)
                return
            agent.route.pop(0)

        available = [
            s
            for s in agent.wishes
            if self.stations[s].is_open(t) and self.stations[s].has_room() and self.stations[s].expected_wait() <= agent.patience_s
        ]
        leader = self._leader_of(agent)
        if available and leader is not None and leader.station is not None and leader.station.id in available:
            # 리더가 들어간 곳을 일행도 고릅니다.
            choice = leader.station.id
            agent.wishes.remove(choice)
            self._enter(agent, self.stations[choice], t)
            return
        if available:
            choice = self._choose(agent, available, t)
            agent.wishes.remove(choice)
            self._enter(agent, self.stations[choice], t)
            return
        if any(self.stations[s].opens_later(t) and not self.stations[s].is_open(t) for s in agent.wishes):
            self._linger(agent, t)
            return
        full = [s for s in agent.wishes if self.stations[s].is_open(t)]
        for sid in full:
            if sid not in agent.balked:
                agent.balked.add(sid)
                self.stations[sid].stats.balks += 1
        if full and self._still_patient(agent, t):
            self._linger(agent, t)
            return
        if agent.pending_programs:
            # 가기로 한 세션이 남았습니다. 나가지 않고 둘러보며 기다립니다.
            self._linger(agent, t)
            return
        if self.view is not None and t < agent.departure_s and self._explore(agent, t):
            return
        self._go_exit(agent)

    # 시야 기반 발견 ---------------------------------------------------------------

    def _perceive(self, t: float) -> None:
        """걷는 사람이 처음 본 부스마다 멈춰 볼지, 들어갈지 정합니다(노출 → 멈춤 → 방문 깔때기)."""
        d = self.discovery
        moving = (State.WALKING, State.LINGERING, State.DECIDING)
        for agent in self.active:
            if agent.state not in moving or agent.engine_id not in self.current_positions:
                continue
            position = self.current_positions[agent.engine_id]
            previous = self.previous_positions.get(agent.engine_id)
            if previous is not None:
                dx, dy = position[0] - previous[0], position[1] - previous[1]
                step = math.hypot(dx, dy)
                if step > 0.05:
                    agent.heading = (dx / step, dy / step)
            for seen in self.view.seen_from(position):
                sid = seen.station_id
                if sid in agent.exposed or sid not in agent.interest:
                    continue
                if agent.heading is not None and agent.heading[0] * seen.ux + agent.heading[1] * seen.uy < self.view_cos:
                    continue
                agent.exposed.add(sid)
                stats = self.stations[sid].stats
                stats.exposed += 1
                if float(self.rng.random()) >= d.stop_base * self.attract.get(sid, 1.0):
                    continue
                stats.stopped += 1
                if float(self.rng.random()) < min(1.0, agent.interest[sid] / d.stop_base):
                    stats.interested += 1
                    if sid not in agent.wishes and sid not in agent.route:
                        agent.wishes.append(sid)
                        agent.free_visits = agent.free_visits | {sid}
                self._glance(agent, t)
        self.previous_positions = dict(self.current_positions)

    def _glance(self, agent: Agent, t: float) -> None:
        """둘러보던 사람은 그 자리에서 몇 초 멈춰 봅니다. 목적지로 가는 중이거나 줄을 선 사람은 멈추지 않습니다."""
        if agent.station is not None or not (agent.exploring or agent.state is State.DECIDING):
            return
        d = self.discovery
        agent.state = State.LINGERING
        agent.ready_at = t + float(self.rng.uniform(d.glance_min_s, max(d.glance_min_s, d.glance_max_s)))
        self.send(agent, self.position(agent))

    def _explore(self, agent: Agent, t: float) -> bool:
        """근처 통로를 임의로 거닐며 둘러봅니다. 어디에 무슨 부스가 있는지는 모르므로 특정 부스를 찾아가지 않습니다.

        사람마다 거니는 횟수(browse_legs)가 정해져 있고, 관심 부스를 모두 봤거나 횟수를 다 쓰면 False입니다.
        """
        d = self.discovery
        if not any(s not in agent.exposed for s in agent.interest):
            return False
        if agent.budgeted:
            # 머무는 시간이 정해진 사람은 시간이 남는 동안 계속 둘러봅니다.
            if t > agent.departure_s - EXPLORE_STOP_BEFORE_S:
                return False
        else:
            if agent.explore_left is None:
                agent.explore_left = int(self.rng.integers(d.browse_legs_min, d.browse_legs_max + 1))
            if agent.explore_left <= 0:
                return False
            agent.explore_left -= 1
        position = self.position(agent)
        leader = self._leader_of(agent)
        if leader is not None and leader.exploring and leader.target is not None:
            # 일행은 리더가 가는 곳으로 따라갑니다.
            point = leader.target
        else:
            # 무작위 후보 셋 중 가장 가까운 곳으로 갑니다(멀리 건너뛰지 않고 이어서 훑는 경향).
            picks = [self.linger_points[int(self.rng.integers(len(self.linger_points)))] for _ in range(3)]
            point = min(picks, key=lambda p: math.dist(position, p))
        agent.state = State.LINGERING
        agent.exploring = True
        self._pace(agent, True)
        agent.ready_at = t + math.dist(position, point) / max(agent.speed * agent.browse_factor, 0.3) + 5.0
        self.send(agent, point)
        return True

    def _follow(self, agent: Agent, leader: Agent, t: float) -> None:
        """일행은 리더를 따릅니다: 리더가 들어간 시설에 함께 들어가고, 그 밖에는 리더 곁에 머뭅니다."""
        station = leader.station
        if (
            station is not None and station.id not in leader.program_until
            and station.id not in agent.done and station.id not in agent.balked
            and station.is_open(t) and station.has_room() and station.expected_wait() <= agent.patience_s
        ):
            if station.id in agent.wishes:
                agent.wishes.remove(station.id)
            self._enter(agent, station, t)
            return
        target = leader.target if leader.exploring and leader.target is not None else self.current_positions[leader.engine_id]
        agent.state = State.LINGERING
        agent.ready_at = t + float(self.rng.uniform(4.0, 8.0))
        self._pace(agent, leader.browsing)
        self.send(agent, self.social.companion_target(agent, leader, target, t))

    def _sample_spread(self) -> None:
        """일행이 리더에게서 얼마나 떨어져 있는지 10초마다 표본으로 남깁니다(응집 지표)."""
        for agent in self.active:
            leader = self._leader_of(agent)
            if leader is None or agent.engine_id not in self.current_positions or leader.engine_id not in self.current_positions:
                continue
            if agent.state in (State.EXITING, State.GONE) or leader.state in (State.EXITING, State.GONE):
                continue
            self._spread.append(math.dist(self.current_positions[agent.engine_id], self.current_positions[leader.engine_id]))

    def _choose(self, agent: Agent, options: list[str], t: float) -> str:
        """이동 시간과 예상 대기를 고려한 다항 로짓 선택."""
        behavior = self.options.behavior
        position = self.position(agent)
        # 같은 선호 표본을 유지한 채 혼잡 정보와 안내가 결정을 바꾼 경우만 센다.
        travel = [math.dist(position, self.stations[s].anchor) / agent.speed for s in options]
        wait = [self.stations[s].expected_wait() for s in options]
        base = [float(self.rng.gumbel()) - behavior.beta_travel_per_s * seconds for seconds in travel]
        if len(options) == 1:
            return options[0]
        load = []
        for sid in options:
            station = self.stations[sid]
            occupied = len(station.taken) if isinstance(station, OpenStation) else len(station.line) + len(station.inbound)
            load.append(occupied / max(1, len(station.slots)))
        # 대기 추정치가 없는 개방형 공간도 정원의 65%를 넘으면 다른 후보에 무게를 둔다.
        utility = [value - behavior.beta_queue_per_s * delay - 4 * max(0, ratio - 0.65)
                   for value, delay, ratio in zip(base, wait, load, strict=True)]
        choice = int(np.argmax(utility))
        # 근무 중인 안내원이 6m 안에 있고, 벽을 사이에 두지 않은 경우에만 안내한다.
        if wait[choice] >= 45 and any(
            start <= t < end and math.dist(pos, position) <= 6
            and (pos == position or self.space.walkable.covers(LineString([position, pos])))
            for pos, start, end in self.guides
        ):
            costs = [delay + walk for delay, walk in zip(wait, travel, strict=True)]
            alternatives = (i for i, ratio in enumerate(load) if ratio < 0.85)
            better = min(alternatives, key=costs.__getitem__, default=choice)
            if costs[better] + 30 <= costs[choice]:
                self.guided_changes += 1
                return options[better]
        if choice != int(np.argmax(base)):
            self.crowd_changes += 1
        return options[choice]

    def _enter(self, agent: Agent, station: Station, t: float) -> None:
        self._pace(agent, False)
        agent.station = station
        agent.waiting_since = None
        station.reserve(agent, t)

    def _still_patient(self, agent: Agent, t: float) -> bool:
        if agent.waiting_since is None:
            agent.waiting_since = t
        return t - agent.waiting_since < agent.patience_s

    def _linger(self, agent: Agent, t: float) -> None:
        behavior = self.options.behavior
        agent.state = State.LINGERING
        agent.ready_at = t + float(self.rng.uniform(behavior.linger_min_s, behavior.linger_max_s))
        for p in self.agenda:
            if p["key"] in agent.pending_programs and p["gather_at"] > t:
                agent.ready_at = min(agent.ready_at, p["gather_at"])
        self.send(agent, self.linger_points[int(self.rng.integers(len(self.linger_points)))])

    def _go_exit(self, agent: Agent) -> None:
        self._pace(agent, False)
        if agent.station is not None:
            agent.station.leave(agent)
            agent.station = None
        position = self.position(agent)
        nearest = min(range(len(self.exit_centers)), key=lambda i: (math.dist(position, self.exit_centers[i]), i))
        agent.state = State.EXITING
        agent.target = None
        agent.exit_index = nearest
        self.engine.send_to_exit(agent.engine_id, nearest)

    def _goal(self, agent: Agent) -> Point:
        return self.exit_centers[agent.exit_index] if agent.state is State.EXITING else agent.target

    def _blocked_by_standing(self, agent: Agent, position: Point) -> bool:
        """진행 방향 앞쪽 가까이에 멈춰 선 사람이 있는지 확인합니다."""
        goal = self._goal(agent)
        for other in self.active:
            if other is agent or other.state not in STANDING_STATES:
                continue
            q = self.position(other)
            if math.dist(position, q) > SQUEEZE_NEIGHBOR_M:
                continue
            if (q[0] - position[0]) * (goal[0] - position[0]) + (q[1] - position[1]) * (goal[1] - position[1]) > 0:
                return True
        return False

    def _squeeze_past(self, agent: Agent, position: Point, t: float) -> bool:
        """막고 선 사람을 지나 목표에 가까운 빈 자리로 옮깁니다. 벽은 넘지 않습니다."""
        goal = self._goal(agent)
        to_goal = math.dist(position, goal)
        heading = math.atan2(goal[1] - position[1], goal[0] - position[0])
        others = self._neighbors(agent, position)
        candidates: list[tuple[float, Point]] = []
        for distance in SQUEEZE_DISTANCES_M:
            for angle in SQUEEZE_ANGLES_DEG:
                bearing = heading + math.radians(angle)
                p = (position[0] + distance * math.cos(bearing), position[1] + distance * math.sin(bearing))
                gain = to_goal - math.dist(p, goal)
                if gain >= SQUEEZE_MIN_GAIN_M and self._free_spot(position, p, others):
                    candidates.append((-gain, p))
        return self._hop(agent, [p for _, p in sorted(candidates)], t)

    def _break_deadlock(self, agent: Agent, position: Point, t: float) -> bool:
        """정면으로 마주치거나 시설 옆면에 갇혀 멈춘 경우 가장 넓은 빈 자리로 비켜납니다. 엔진이 경로를 다시 잡습니다."""
        others = self._neighbors(agent, position)
        goal = self._goal(agent)
        candidates: list[tuple[float, float, Point]] = []
        for distance in SQUEEZE_DISTANCES_M:
            for step in range(ESCAPE_DIRECTIONS):
                bearing = 2 * math.pi * step / ESCAPE_DIRECTIONS
                p = (position[0] + distance * math.cos(bearing), position[1] + distance * math.sin(bearing))
                if self._free_spot(position, p, others):
                    clearance = min((math.dist(p, q) for q in others), default=3.0)
                    candidates.append((-round(clearance, 1), math.dist(p, goal), p))
        return self._hop(agent, [p for *_, p in sorted(candidates)], t)

    def _neighbors(self, agent: Agent, position: Point) -> list[Point]:
        return [
            self.position(o)
            for o in self.active
            if o is not agent and o.engine_id in self.current_positions and math.dist(position, self.position(o)) < 3.0
        ]

    def _free_spot(self, position: Point, p: Point, others: list[Point]) -> bool:
        """빈 자리이고 벽이나 시설을 넘지 않는 위치인지 확인합니다."""
        if not contains_xy(self.space.clear, *p) or any(math.dist(p, q) < SQUEEZE_CLEARANCE_M for q in others):
            return False
        return self.space.walkable.covers(LineString([position, p]))

    def _hop(self, agent: Agent, points: list[Point], t: float) -> bool:
        for point in points:
            new_id = self.engine.spawn(point, agent.speed)
            if new_id is None:
                continue
            self.engine.remove(agent.engine_id)
            del self.current_positions[agent.engine_id]
            agent.engine_id = new_id
            self.current_positions[new_id] = point
            if agent.state is State.EXITING:
                self.engine.send_to_exit(new_id, agent.exit_index)
            else:
                self.engine.send_to(new_id, agent.target)
            agent.anchor, agent.anchor_t = point, t
            agent.squeezes += 1
            return True
        return False

    def _watch_stuck(self, agent: Agent, t: float) -> None:
        if agent.state is State.GONE or agent.engine_id not in self.current_positions:
            return
        position = self.position(agent)
        if agent.state not in MOVING_STATES or math.dist(position, agent.anchor) >= STUCK_MOVE_M:
            agent.anchor, agent.anchor_t = position, t
            return
        elapsed = t - agent.anchor_t
        if (
            elapsed >= SQUEEZE_AFTER_S
            and self._blocked_by_standing(agent, position)
            and self._squeeze_past(agent, position, t)
        ):
            return
        if elapsed >= DEADLOCK_AFTER_S and self._break_deadlock(agent, position, t):
            return
        if elapsed >= STUCK_AFTER_S and not agent.was_stuck:
            agent.was_stuck = True
            self.stuck_log.append(
                {
                    "t": t,
                    "agent": agent.index,
                    "state": agent.state.name,
                    "position": position,
                    "target": agent.target,
                    "station": agent.station.id if agent.station else None,
                }
            )
        if elapsed >= ABANDON_AFTER_S:
            if agent.station is not None:
                agent.station.leave(agent)
                agent.station = None
            agent.abandoned = True
            agent.state = State.GONE
            self.engine.remove(agent.engine_id)

    # 기록 -----------------------------------------------------------------------

    def _linger_points(self, count: int) -> list[Point]:
        """줄이나 서비스 위치를 막지 않는 빈 자리. 시설이 꽉 찼거나 닫혀 있을 때 머무릅니다."""
        floor = self.case.venue.floors[0]
        largest = max((Polygon(s.boundary) for s in floor.spaces), key=lambda p: p.area)
        blocked = []
        for obj in self.case.layout.objects:
            if obj.service is None:
                continue
            if isinstance(obj.service, OpenService):
                blocked.append(Polygon(obj.service.area))
            else:
                line = LineString([obj.service.access_point, *queue_positions(obj.service.queue)])
                blocked.append(line.buffer(1.2))
        region = largest.intersection(self.space.clear.buffer(-0.5))
        if blocked:
            free = region.difference(unary_union(blocked))
            # 시설이 빽빽하면 빈 자리가 없을 수 있으므로 그때는 시설 주변도 허용합니다.
            region = free if free.area >= 1.0 else region
        if region.is_empty:
            region = self.space.clear
        minx, miny, maxx, maxy = region.bounds
        points: list[Point] = []
        while len(points) < count:
            x = float(self.rng.uniform(minx, maxx))
            y = float(self.rng.uniform(miny, maxy))
            if contains_xy(region, x, y):
                points.append((x, y))
        return points

    def _waiting_areas(self):
        """줄과 관람 구역은 사람이 머무는 곳이라 병목 탐지에서 뺍니다."""
        areas = []
        for obj in self.case.layout.objects:
            if isinstance(obj.service, OpenService):
                areas.append(Polygon(obj.service.area))
            elif obj.service is not None:
                areas.append(LineString([obj.service.access_point, *queue_positions(obj.service.queue)]).buffer(0.8))
        return unary_union(areas) if areas else None

    def _sample_series(self) -> None:
        self._series_entered.append(self.entered_count)
        for sid, station in self.stations.items():
            self._series_queues[sid].append(station.observed_count())

    def _record(self) -> None:
        count = len(self.agents)
        xy = np.full((count, 2), NULL_COORD, dtype=np.int16)
        states = np.full(count, int(State.OUTSIDE), dtype=np.uint8)
        for agent in self.agents:
            if agent.state is State.GONE:
                states[agent.index] = int(State.GONE)
            elif agent.state is State.SEATED:
                x, y = self.event.assigned[agent].seat
                xy[agent.index] = (round(x * 100), round(y * 100))
                states[agent.index] = int(agent.state)
            elif agent.state is not State.OUTSIDE and agent.engine_id in self.current_positions:
                x, y = self.current_positions[agent.engine_id]
                xy[agent.index] = (round(x * 100), round(y * 100))
                states[agent.index] = int(agent.state)
        self._frames_xy.append(xy)
        self._frames_state.append(states)

    def _result(self, t: float, wall_s: float) -> RunResult:
        positions = np.stack(self._frames_xy)
        states = np.stack(self._frames_state)
        digest = hashlib.sha256(positions.tobytes() + states.tobytes()).hexdigest()

        entered = [a for a in self.agents if a.entered_s is not None]
        exited = [a for a in entered if a.exited_s is not None]
        abandoned = [a for a in entered if a.abandoned]
        stuck = [a for a in entered if a.was_stuck]
        entry_waits = [a.entered_s - a.arrival_s for a in entered]

        placed = positions[..., 0] != NULL_COORD
        # Furniture is outside the walking mesh. Its seated occupants still appear
        # in playback and zone counts, but do not occupy walking space.
        pedestrians = positions
        if self.event:
            pedestrians = positions.copy()
            pedestrians[states == State.SEATED] = NULL_COORD
        walking_area = pedestrians[..., 0] != NULL_COORD
        # 재생 좌표가 cm로 반올림되므로 그만큼의 허용치를 둡니다.
        outside = int((~contains_xy(self.space.walkable.buffer(0.02), pedestrians[..., 0][walking_area] / 100.0, pedestrians[..., 1][walking_area] / 100.0)).sum())
        density = compute_density(pedestrians, self.options.tick_s, self.space.walkable, NULL_COORD)
        bottlenecks = find_bottlenecks(
            pedestrians,
            states,
            np.array([a.speed for a in self.agents]),
            tuple(int(s) for s in MOVING_STATES),
            self.options.tick_s,
            density,
            self._waiting_areas(),
            NULL_COORD,
        )
        zones = resolve_zones(self.case.venue, self.case.layout, self.space.walkable)
        counts = zone_counts(positions, zones, NULL_COORD)
        zone_rows = zone_summary(counts, zones, placed.any(axis=1), self.options.tick_s)
        step_frames = round(SERIES_STEP_S / self.options.tick_s)
        last_frame = positions.shape[0] - 1
        zone_series = {
            zid: [int(c[min(k * step_frames, last_frame)]) for k in range(len(self._series_entered))] for zid, c in counts.items()
        }
        all_waits = [w for station in self.stations.values() for w in station.stats.waits]
        last_departure = max(clock_to_s(b.end) - self.t0 for b in self.case.demand.departure.bins)
        last_exit = max((a.exited_s for a in entered if a.exited_s is not None), default=0.0)
        entered_times = [a.entered_s for a in entered]

        stations = {}
        for sid, station in self.stations.items():
            stats = station.stats
            stations[sid] = {
                "label": stats.label,
                "kind": station.kind,
                "joined": stats.joined,
                "queue_join_mean_s": round(stats.queue_join_elapsed_total_s / stats.joined, 1)
                if isinstance(station, QueuedStation) and stats.joined else None,
                "served": stats.served,
                "balks": stats.balks,
                "reneged": stats.reneged,
                "reneged_wait_mean_s": round(sum(stats.reneged_waits) / stats.reneged, 1) if stats.reneged else None,
                "board_timeouts": stats.board_timeouts,
                "queue_peak": stats.queue_peak,
                "exposed": stats.exposed if sid in self.attract else None,
                "stopped": stats.stopped if sid in self.attract else None,
                "interested": stats.interested if sid in self.attract else None,
                "visible_cells": self.view.visible_cells(sid) if self.view is not None and sid in self.attract else None,
                "wait_mean_s": round(float(np.mean(stats.waits)), 1) if stats.waits else None,
                "wait_max_s": round(float(np.max(stats.waits)), 1) if stats.waits else None,
                "wait_p90_s": round(float(np.percentile(stats.waits, 90)), 1) if stats.waits else None,
                "utilization": round(stats.busy_s / max(1.0, station.capacity_seconds(t)), 3),
            }

        summary = {
            "participants": len(self.agents),
            "entered": len(entered),
            "exited": len(exited),
            "abandoned": len(abandoned),
            "still_inside": len(entered) - len(exited) - len(abandoned),
            "still_outside": len(self.agents) - len(entered),
            "stuck": len(stuck),
            "stuck_ratio": round(len(stuck) / max(1, len(entered)), 4),
            "squeezes": sum(a.squeezes for a in entered),
            "outside_walkable_samples": outside,
            "wait_mean_s": round(float(np.mean(all_waits)), 1) if all_waits else 0.0,
            "queue_peak_max": max((s.stats.queue_peak for s in self.stations.values() if isinstance(s, QueuedStation)), default=0),
            **self.social.metrics(),
            "crowd_changes": self.crowd_changes,
            "guided_changes": self.guided_changes,
            "reneged_total": sum(s.stats.reneged for s in self.stations.values()),
            "balks_total": sum(s.stats.balks for s in self.stations.values()),
            "entry_complete_95_s": round(float(np.percentile(entered_times, 95)), 1) if entered_times else None,
            "exit_complete_s": round(max(0.0, last_exit - last_departure), 1),
            "bottleneck_count": len(bottlenecks),
            "bottlenecks": bottlenecks,
            "completion_ratio": round(len(exited) / max(1, len(self.agents)), 4),
            "peak_density_pm2": round(density.peak, 2),
            "peak_density_time_s": density.peak_time_s,
            "entry_complete_s": max((a.entered_s for a in entered), default=None),
            "entry_wait_mean_s": round(float(np.mean(entry_waits)), 1) if entry_waits else None,
            "last_exit_s": max((a.exited_s for a in exited), default=None),
            "simulated_s": t,
            "wall_s": round(wall_s, 2),
            "seed": self.options.seed,
            "model": self.options.engine.model,
            "dt_s": self.options.engine.dt_s,
            "trajectory_sha256": digest,
            "stations": stations,
            "slots": self._slot_maps(density),
            "profiles": self._profile_rows(),
            "group_spread_m": round(float(np.mean(self._spread)), 2) if self._spread else None,
            "group_spread_p90_m": round(float(np.percentile(self._spread, 90)), 2) if self._spread else None,
            "sessions": [
                {
                    "key": p["key"],
                    "title": p["title"],
                    "object_id": p["station"],
                    "start": p["clock"][0],
                    "end": p["clock"][1],
                    "capacity": p["capacity"],
                    "invited": p["invited"],
                    "at_start": p["at_start"] or 0,
                    "peak_present": p["peak"],
                    "overflow": p["overflow_count"],
                    "turned_away": p["turned_away"],
                    "after_food": p["after_food_count"],
                }
                for p in self.programs
            ],
            "breaks": [
                {"label": b["label"], "start": b["clock"][0], "end": b["clock"][1], "sent": b["sent"], "food_peak": b["food_peak"]}
                for b in self.breaks
            ],
            "zones": zone_rows,
            "series": {
                "origin": self.case.demand.arrival.gate_open,
                "step_s": SERIES_STEP_S,
                "entered": self._series_entered,
                "queues": self._series_queues,
                "zones": zone_series,
            },
        }
        if self.event:
            summary["event"] = self.event.finish(t, len(exited), last_exit)
            summary["exit_complete_s"] = summary["event"]["cleared_s"]
        return RunResult(summary, positions, states, self.options.tick_s, self.space, self.stuck_log,
                         density, self.social.events, self.event.intervals if self.event else [],
                         self.event.chats if self.event else [])


def simulate(
    case: Case, options: RunOptions | None = None, on_progress: Callable[[float], None] | None = None
) -> RunResult:
    return Run(case, options).run(on_progress)
