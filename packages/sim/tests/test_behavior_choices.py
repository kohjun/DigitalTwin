from pathlib import Path
from types import SimpleNamespace

import pytest
from edt_sim.runner import Case, Run
from edt_sim.stations import OpenStation

HALL = Path(__file__).parents[3] / "fixtures" / "venues" / "sample_hall"
HERE = (8.0, 7.5)
VISIBLE = (8.0, 1.5)


@pytest.fixture
def run():
    simulation = Run(Case.load(HALL))
    visitor = simulation.agents[0]
    visitor.speed = 1.0
    simulation.current_positions[visitor.engine_id] = HERE
    simulation.guides = []
    return simulation


def candidate(run, sid, wait, occupied=0, distance=1.0):
    station = run.stations[sid]
    station.anchor = (HERE[0], HERE[1] + distance)
    station.slots = [station.anchor] * 20
    station.expected_wait = lambda: wait
    occupants = run.agents[1 : occupied + 1]
    if isinstance(station, OpenStation):
        station.taken = {agent: i for i, agent in enumerate(occupants)}
    else:
        station.line = occupants[::2]
        station.inbound = occupants[1::2]
    return sid


def choose(run, options, scores, t=10):
    # 고정된 선호 표본 하나로 혼잡 회피와 안내의 효과만 비교한다.
    run.rng = SimpleNamespace(gumbel=iter(scores).__next__)
    selected = run._choose(run.agents[0], options, t)
    return selected, run.crowd_changes, run.guided_changes


@pytest.mark.parametrize("sid", ["stage_1", "booth_a"])
@pytest.mark.parametrize("occupied,avoid", [(13, False), (14, True)])
def test_over_65_percent_including_inbound_changes_preference(run, sid, occupied, avoid):
    options = [candidate(run, sid, 0, occupied), candidate(run, "booth_b", 0)]
    assert choose(run, options, [0.1, 0]) == (options[int(avoid)], int(avoid), 0)


@pytest.mark.parametrize(
    "position,t,wait,alternative_wait,distance,occupied,guided",
    [
        (VISIBLE, 10, 45, 15, 1, 16, True),  # 6m, 근무 시작, 45초 대기, 30초 절감
        (HERE, 49, 45, 15, 1, 0, True),
        ((8, 1.49), 10, 45, 15, 1, 0, False),
        ((12, 7.5), 10, 45, 15, 1, 0, False),  # 가운데 기둥이 시야를 가린다.
        (VISIBLE, 9, 45, 15, 1, 0, False),
        (VISIBLE, 50, 45, 15, 1, 0, False),
        (VISIBLE, 10, 44, 0, 1, 0, False),
        (VISIBLE, 10, 45, 16, 1, 0, False),
        (VISIBLE, 10, 45, 15, 2, 0, False),  # 추가 보행 1초를 포함하면 29초 절감
        (VISIBLE, 10, 45, 15, 1, 17, False),  # 대안의 점유율이 85%
    ],
)
def test_guidance_requires_visible_active_guide_and_spare_capacity(
    run, position, t, wait, alternative_wait, distance, occupied, guided
):
    run.guides = [(position, 10, 50)]
    options = [candidate(run, "booth_a", wait), candidate(run, "booth_b", alternative_wait, occupied, distance)]
    assert choose(run, options, [2, 0], t) == (options[int(guided)], 0, int(guided))


@pytest.mark.parametrize("guided", [False, True])
def test_long_wait_changes_choice_and_guidance_does_not_double_count(run, guided):
    if guided:
        run.guides = [(HERE, 0, 60), (VISIBLE, 0, 60)]
    options = [candidate(run, "booth_a", 120), candidate(run, "booth_b", 60), candidate(run, "stage_1", 0)]
    expected = ("stage_1", 0, 1) if guided else ("booth_b", 1, 0)
    assert choose(run, options, [2.1, 2, 0]) == expected


def test_guide_suggests_next_best_station_when_fastest_is_too_full(run):
    run.guides = [(HERE, 0, 60)]
    options = [candidate(run, "booth_a", 90), candidate(run, "stage_1", 0, 17), candidate(run, "booth_b", 15, 5)]
    assert choose(run, options, [2, 0, 0]) == ("booth_b", 0, 1)


def test_only_choice_never_counts_as_a_change(run):
    run.guides = [(HERE, 0, 60)]
    assert choose(run, [candidate(run, "booth_a", 120, 19)], [0]) == ("booth_a", 0, 0)
