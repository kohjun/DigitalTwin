from pathlib import Path

import pytest
from edt_domain.simulation_input import WALKABLE_COMPILER_VERSION, SimulationInput
from edt_sim.cli import frozen_run
from edt_sim.runner import Case


def test_frozen_input_preserves_engine_options_and_limits_seed_selection():
    case = Case.load(Path(__file__).resolve().parents[3] / "fixtures/venues/sample_hall")
    frozen = SimulationInput(
        venue=case.venue,
        layout=case.layout,
        demand=case.demand,
        compiler_version=WALKABLE_COMPILER_VERSION,
        seeds=[0, 21],
    )
    assert frozen_run(frozen, None)[1].seed == 0
    restored, options = frozen_run(frozen, 21)
    assert restored == case
    assert options.seed == 21
    assert options.tick_s == frozen.engine.behavior_tick_s
    assert options.engine.radius_m == frozen.engine.radius_m
    with pytest.raises(ValueError, match="시드"):
        frozen_run(frozen, 22)
    with pytest.raises(ValueError, match="엔진"):
        frozen_run(frozen.model_copy(update={"compiler_version": "older"}), None)
