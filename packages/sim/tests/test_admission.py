from pathlib import Path

from edt_sim.runner import Case, Run


def test_simultaneous_arrivals_cannot_share_last_reception_slot():
    case = Case.load(Path(__file__).parents[3] / "fixtures/venues/sample_hall")
    run = Run(case)
    reception = run.stations["reception_1"]
    reception.slots = reception.slots[:1]
    assert reception.is_open(1)
    for agent in run.outside:
        agent.arrival_s = 0
    total = len(run.outside)
    run._spawn_due(1)
    assert len(run.active) == 1
    run._decide(run.active[0], 1)
    assert len(reception.inbound) == 1
    assert len(run.outside) == total - 1
    assert run.outside[0].route[0] == "reception_1"
