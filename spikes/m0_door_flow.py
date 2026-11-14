"""M0 보행 모델·시간 간격 결정용 문 유량 비교. 결과는 시드 평균입니다.

    uv run python -u spikes/m0_door_flow.py
"""

import math
import statistics
import time

from edt_sim.engine import EngineConfig
from edt_sim.verification import specific_flow

SEEDS = range(1, 9)
WIDTHS = ((0.8, 60), (1.0, 60), (1.2, 60), (2.0, 120))
GAPS = (0.5, 0.6, 0.7)
STEPS = (0.05, 0.025, 0.01)


def mean_flow(width, config, people):
    flows = [specific_flow(width, config, people, seed) for seed in SEEDS]
    finished = [f for f in flows if not math.isnan(f)]
    return (statistics.mean(finished) if finished else math.nan), len(flows) - len(finished)


def row(model, dt, gap):
    config = EngineConfig(model=model, dt_s=dt, time_gap_s=gap)
    started = time.perf_counter()
    results = [mean_flow(b, config, people) for b, people in WIDTHS]
    flows = "  ".join(f"{r[0]:6.2f}" for r in results)
    print(f"{model:7} {dt:.3f}  {gap:.2f}  | {flows} | {sum(r[1] for r in results):3d}/32 | {time.perf_counter() - started:.1f}s")
    return [r[0] for r in results]


if __name__ == "__main__":
    print("model   dt     gap   | " + "  ".join(f"b={b:<4}" for b, _ in WIDTHS) + " | 미통과 | 소요")
    results = {(dt, gap): row("cfs", dt, gap) for gap in GAPS for dt in STEPS}
    for model, gap in (("cfs_v3", 1.0), ("cfs_v3", 0.6), ("avm", 1.06), ("avm", 0.6)):
        row(model, 0.05, gap)
    print("\ndt 0.01초 대비 유량 차이 (%)")
    for gap in GAPS:
        for dt in STEPS[:-1]:
            diffs = [abs(c - r) / r * 100 for c, r in zip(results[(dt, gap)], results[(0.01, gap)], strict=True)]
            print(f"gap {gap:.2f} dt {dt:.3f}: " + "  ".join(f"{d:5.1f}" for d in diffs))
