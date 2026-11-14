"""보행 엔진 어댑터. 프로젝트에서 jupedsim을 import하는 유일한 파일입니다.

엔진은 "지정한 곳까지 충돌 없이 걷기"만 담당합니다. 대기열과 체류는 행동 레이어가 위치를
직접 지정해 처리하므로, 엔진 내장 대기열의 정원 초과 문제가 생기지 않습니다.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

import jupedsim as jps
from edt_domain.schema import Point
from shapely.geometry import Polygon

ModelName = Literal["cfs", "cfs_v3", "avm"]


@dataclass(frozen=True)
class EngineConfig:
    model: ModelName = "cfs"
    # M0 문 유량 측정으로 정한 값입니다. 근거는 docs/04-simulation-design.md 14절에 있습니다.
    dt_s: float = 0.025
    time_gap_s: float = 0.6
    radius_m: float = 0.2


class Engine:
    def __init__(
        self,
        walkable: Polygon,
        exit_zones: list[Polygon],
        config: EngineConfig | None = None,
        seed: int = 0,
    ):
        config = config or EngineConfig()
        self.config = config
        match config.model:
            case "cfs":
                model = jps.CollisionFreeSpeedModel()
            case "cfs_v3":
                model = jps.CollisionFreeSpeedModelV3()
            case "avm":
                model = jps.AnticipationVelocityModel(rng_seed=seed & 0x7FFFFFFF)
        self._sim = jps.Simulation(model=model, geometry=walkable, dt=config.dt_s)
        self._steer_stage = self._sim.add_direct_steering_stage()
        self._steer_journey = self._sim.add_journey(jps.JourneyDescription([self._steer_stage]))
        self._exits: list[tuple[int, int]] = []
        for zone in exit_zones:
            stage = self._sim.add_exit_stage(list(zone.exterior.coords)[:-1])
            self._exits.append((self._sim.add_journey(jps.JourneyDescription([stage])), stage))

    @property
    def time(self) -> float:
        return self._sim.elapsed_time()

    def _parameters(self, position: Point, speed: float):
        common = {
            "position": position,
            "desired_speed": speed,
            "radius": self.config.radius_m,
            "time_gap": self.config.time_gap_s,
            "journey_id": self._steer_journey,
            "stage_id": self._steer_stage,
        }
        match self.config.model:
            case "cfs":
                return jps.CollisionFreeSpeedModelAgentParameters(**common)
            case "cfs_v3":
                return jps.CollisionFreeSpeedModelV3AgentParameters(**common)
            case "avm":
                return jps.AnticipationVelocityModelAgentParameters(**common)

    def spawn(self, position: Point, speed: float) -> int | None:
        """에이전트를 추가합니다. 위치가 막혀 있으면 None을 돌려줍니다."""
        try:
            return self._sim.add_agent(self._parameters(position, speed))
        except RuntimeError:
            return None

    def send_to(self, agent_id: int, point: Point) -> None:
        self._sim.agent(agent_id).target = point

    def set_speed(self, agent_id: int, speed: float) -> None:
        """원하는 걷기 속도를 바꿉니다(둘러보기와 이동의 속도 차이, docs/05 B4)."""
        self._sim.agent(agent_id).model.desired_speed = speed

    def send_to_exit(self, agent_id: int, exit_index: int) -> None:
        journey, stage = self._exits[exit_index]
        self._sim.switch_agent_journey(agent_id, journey, stage)

    def remove(self, agent_id: int) -> None:
        self._sim.mark_agent_for_removal(agent_id)

    def iterate(self, steps: int) -> None:
        self._sim.iterate(steps)

    def positions(self) -> dict[int, Point]:
        return {a.id: a.position for a in self._sim.agents()}
