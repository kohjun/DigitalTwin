"""Throwaway feasibility check for the design docs (not project code).

Scene: 20 x 15 m hall (300 m2), 2 m entrance lobby, separate exit vestibule,
5 booths as obstacles, one line queue per booth. A behaviour tick pops queues
and re-assigns journeys, which is the architecture the design proposes.
"""
import argparse
import hashlib
import json
import random
import time

import jupedsim as jps
from shapely.geometry import Point, box
from shapely.ops import unary_union

BOOTHS = [(3, 3, 6, 5), (9, 3, 12, 5), (15, 3, 18, 5), (5, 10, 8, 12), (12, 10, 15, 12)]


def area():
    hall = box(0, 0, 20, 15)
    lobby = box(-4, 6.5, 0, 8.5)
    vestibule = box(20, 6, 23, 8)
    solids = unary_union([box(*b) for b in BOOTHS])
    return unary_union([hall, lobby, vestibule]).difference(solids)


def queue_positions(b, walkable, n=10, gap=0.6):
    x0, y0, x1, y1 = b
    cx = (x0 + x1) / 2
    y = y0 - 0.7 if y0 < 7 else y1 + 0.7
    pts = [(cx + i * gap, y) for i in range(n)]
    return [p for p in pts if walkable.buffer(-0.25).contains(Point(p))]


def run(n_agents, sim_s, dt, seed, tick_s, arrival_s, service_s, model_name):
    rng = random.Random(seed)
    walkable = area()
    model = {"cfs": jps.CollisionFreeSpeedModel, "cfs3": jps.CollisionFreeSpeedModelV3}[model_name]()
    sim = jps.Simulation(model=model, geometry=walkable, dt=dt)

    exit_stage = sim.add_exit_stage([(22, 6.2), (22.8, 6.2), (22.8, 7.8), (22, 7.8)])
    exit_journey = sim.add_journey(jps.JourneyDescription([exit_stage]))

    stations = []
    for b in BOOTHS:
        positions = queue_positions(b, walkable)
        q = sim.add_queue_stage(positions)
        wp = sim.add_waypoint_stage((positions[0][0], positions[0][1] - 0.0), 0.5)
        jd = jps.JourneyDescription([q, wp])
        jd.set_transition_for_stage(q, jps.Transition.create_fixed_transition(wp))
        stations.append({"q": q, "j": sim.add_journey(jd), "head": positions[0], "free_at": 0.0, "stage": sim.get_stage(q)})

    arrivals = sorted(rng.uniform(0, arrival_s) for _ in range(n_agents))
    pending = list(arrivals)
    params = {}
    leave_at = {}
    popped = []
    last_pos = {}
    still_since = {}
    served = spawned = spawn_retries = max_active = 0
    stuck_ids = set()
    digest = hashlib.sha256()
    ticks_per_iter = max(1, round(tick_s / dt))
    t0 = time.perf_counter()
    while sim.elapsed_time() < sim_s:
        t = sim.elapsed_time()
        sim.iterate(ticks_per_iter)
        t = sim.elapsed_time()

        while pending and pending[0] <= t:
            st = rng.choice(stations)
            speed = max(0.6, rng.gauss(1.3, 0.2))
            pos = (-3.0 + rng.uniform(-0.5, 0.5), 7.5 + rng.uniform(-0.6, 0.6))
            try:
                aid = sim.add_agent(
                    jps.CollisionFreeSpeedModelAgentParameters(
                        position=pos, journey_id=st["j"], stage_id=st["q"], desired_speed=speed, radius=0.2
                    )
                    if model_name == "cfs"
                    else jps.CollisionFreeSpeedModelV3AgentParameters(
                        position=pos, journey_id=st["j"], stage_id=st["q"], desired_speed=speed, radius=0.2
                    )
                )
            except Exception:
                spawn_retries += 1
                pending[0] = t + 0.5
                pending.sort()
                break
            spawned += 1
            leave_at[aid] = t + rng.uniform(arrival_s * 0.5, sim_s)
            pending.pop(0)

        for aid in popped:
            if t >= leave_at[aid]:
                sim.switch_agent_journey(aid, exit_journey, exit_stage)
            else:
                st = rng.choice(stations)
                sim.switch_agent_journey(aid, st["j"], st["q"])
        popped = []

        queued = set()
        for st in stations:
            enq = list(st["stage"].enqueued())
            queued.update(enq)
            if enq and t >= st["free_at"]:
                st["stage"].pop(1)
                popped.append(enq[0])
                served += 1
                st["free_at"] = t + rng.uniform(service_s * 0.6, service_s * 1.4)

        active = 0
        for a in sim.agents():
            active += 1
            p = (round(a.position[0], 4), round(a.position[1], 4))
            digest.update(repr((a.id, p)).encode())
            old = last_pos.get(a.id)
            if a.id in queued or a.id in popped:
                still_since[a.id] = t
            elif old is None or (old[0] - p[0]) ** 2 + (old[1] - p[1]) ** 2 > 0.01:
                still_since[a.id] = t
            elif t - still_since.get(a.id, t) > 120:
                stuck_ids.add(a.id)
            last_pos[a.id] = p
        max_active = max(max_active, active)
    wall = time.perf_counter() - t0
    return {
        "model": model_name,
        "dt": dt,
        "agents": n_agents,
        "sim_s": sim_s,
        "wall_s": round(wall, 2),
        "realtime_factor": round(sim_s / wall, 1),
        "spawned": spawned,
        "spawn_retries": spawn_retries,
        "peak_active": max_active,
        "services": served,
        "stuck_over_120s": len(stuck_ids),
        "trajectory_hash": digest.hexdigest()[:16],
    }


def disconnected_check():
    a = box(0, 0, 10, 10).difference(box(4, -1, 5, 11))
    try:
        sim = jps.Simulation(model=jps.CollisionFreeSpeedModel(), geometry=a)
        return f"accepted: {sim}"
    except Exception as e:
        return f"rejected: {type(e).__name__}: {str(e)[:160]}"


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--agents", type=int, default=100)
    ap.add_argument("--sim", type=float, default=900)
    ap.add_argument("--dt", type=float, default=0.05)
    ap.add_argument("--seed", type=int, default=1)
    ap.add_argument("--tick", type=float, default=1.0)
    ap.add_argument("--arrival", type=float, default=300)
    ap.add_argument("--service", type=float, default=30)
    ap.add_argument("--model", default="cfs")
    ap.add_argument("--disconnected", action="store_true")
    a = ap.parse_args()
    if a.disconnected:
        print(disconnected_check())
    else:
        print(json.dumps(run(a.agents, a.sim, a.dt, a.seed, a.tick, a.arrival, a.service, a.model), ensure_ascii=False))
