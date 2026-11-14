"""엔진 검증용 시나리오. 테스트와 모델 비교 스크립트가 함께 사용합니다."""

from __future__ import annotations

import math

import numpy as np
from shapely.geometry import box
from shapely.ops import unary_union

from .engine import Engine, EngineConfig

# Seyfried et al. (2009)의 실측 1.61-2.31과, 같은 논문이 인용한 공학 추정식 1.2-1.6을 합친 범위(명/m/초).
PUBLISHED_SPECIFIC_FLOW = (1.2, 2.3)
TIME_LIMIT_S = 180.0


def specific_flow(width: float, config: EngineConfig, people: int, seed: int) -> float:
    """문을 통과하는 10%-90% 구간의 단위 유량. 제한 시간 안에 전원 통과하지 못하면 nan입니다.

    초기 밀도 3.3명/m2는 기준 실험의 조건에 맞춘 값입니다.
    """
    rng = np.random.default_rng(seed)
    walkable = unary_union([box(-14, -7, 0, 7), box(0, -width / 2, 0.4, width / 2), box(0.4, -7, 8, 7)])
    engine = Engine(walkable, [box(7.0, -6.5, 7.9, 6.5)], config, seed=seed)
    spacing = 0.55
    cells = sorted(
        ((-0.5 - i * spacing, -6.5 + j * spacing) for i in range(24) for j in range(24)),
        key=lambda p: (p[0] ** 2 + p[1] ** 2, p),
    )
    ids = []
    for x, y in cells[:people]:
        jitter = rng.uniform(-0.05, 0.05, 2)
        agent = engine.spawn((x + float(jitter[0]), y + float(jitter[1])), max(0.8, float(rng.normal(1.3, 0.15))))
        if agent is None:
            raise RuntimeError("초기 배치가 겹칩니다")
        engine.send_to_exit(agent, 0)
        ids.append(agent)

    crossed: dict[int, float] = {}
    steps = max(1, round(0.1 / config.dt_s))
    while len(crossed) < people and engine.time < TIME_LIMIT_S:
        engine.iterate(steps)
        positions = engine.positions()
        for agent in ids:
            if agent not in crossed and (agent not in positions or positions[agent][0] > 0.2):
                crossed[agent] = engine.time
    if len(crossed) < people:
        return math.nan
    times = sorted(crossed.values())
    first, last = int(people * 0.1), int(people * 0.9)
    return (last - first) / (times[last] - times[first]) / width
