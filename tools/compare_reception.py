"""Compare identical arrival schedules in the existing queue-only validation harness."""
import runpy
from pathlib import Path

import numpy as np
from edt_sim.model import Agent
from edt_sim.stations import QueuedStation
from shapely.geometry import box

harness = runpy.run_path(str(Path(__file__).resolve().parents[1] / "packages/sim/tests/test_operations.py"))


def mean_wait(units, arrivals, seed):
    context = harness["FakeContext"](seed)
    station = QueuedStation(harness["station_for"](units, 30), box(3.5, 4, 6.5, 6), context, 0)
    station.hours = [(0, float("inf"))]
    i = 0
    for second in range(1, 86401):
        while i < len(arrivals) and arrivals[i] <= second:
            agent = Agent(index=i, arrival_s=arrivals[i], departure_s=1e12, speed=1, patience_s=1e12, route=[], wishes=[])
            agent.engine_id = i
            station.reserve(agent, second)
            i += 1
        station.tick(second)
        if len(station.stats.waits) == len(arrivals):
            return np.mean(station.stats.waits)
    raise ValueError("Queue did not clear in a day")


if __name__ == "__main__":
    for minutes in (10, 30, 60):
        runs = []
        for seed in range(100, 120):
            schedule = np.sort(np.random.default_rng(seed).uniform(0, minutes*60, size=60))
            runs.append([mean_wait(n, schedule, seed+1000) for n in (1, 2)])
        print(minutes, np.percentile(runs, [10,50,90], axis=0).round(1))
