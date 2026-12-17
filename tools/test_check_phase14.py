"""Synthetic operator evidence, never an actual pilot or checkout."""

import json
from copy import deepcopy
from unittest.mock import patch

import pytest

from tools.check_phase14 import check, main, template


@pytest.fixture
def packet():
    data = template()
    for section in data.values():
        for name in section["checks"]:
            section["checks"][name] = {"passed": True, "record": "unit-test-" + name}
    data["beta"]["restore_seconds"] = 15
    data["field"].update(
        predicted_exit_s=60, observed_exit_s=40,
        predicted_congestion_areas=["A", "B"], observed_congestion_areas=["B", "C", "D"],
        reception_report={
            "synthetic": False, "blind": True, "stale": False, "run_count": 3, "excluded_samples": 2,
            "stations": [{"station_id": "A",
                          "wait": {"samples": 3, "observed": 20, "predicted": 13.5},
                          "service": {"samples": 2, "observed": 10, "predicted": 15}}],
        },
    )
    orders = [
        {"order": "a", "amount_krw": 50000, "refund_krw": 0, "net_krw": 50000, "status": "paid"},
        {"order": "b", "amount_krw": 20000, "refund_krw": 20000, "net_krw": 0, "status": "refunded"},
    ]
    internal = deepcopy(orders)
    internal[0].update(space="room", starts_at="2026-02-01T13:00+09:00", ends_at="2026-02-01T15:00+09:00")
    data["payments"].update(mode="test", provider=orders, reservations=internal)
    return data


def test_empty_evidence_never_opens_any_gate():
    for source in (None, {}, template()):
        assert all(v["status"] == "blocked" for v in check(source).values())


def test_separate_review_gates_and_anonymous_summary(packet):
    result = check(packet)
    assert all(group["status"] == "reviewable" for group in result.values())
    metrics = result["field"]["metrics"]
    assert metrics["stations"][0]["wait"]["difference_s"] == 6.5
    assert metrics["stations"][0]["service"]["difference_s"] == -5
    assert metrics["exit_difference_s"] == -20
    assert metrics["excluded_samples"] == 2
    assert metrics["congestion_areas"] == {"both": 1, "predicted_only": 1, "observed_only": 2}
    assert "station_id" not in json.dumps(result)
    assert "unit-test-" not in json.dumps(result)
    packet["beta"]["checks"]["tenant_isolation"]["record"] = ""
    result = check(packet)
    assert result["public"]["blocked_by"] == ["beta"]
    assert result["payments"]["blocked_by"] == ["beta", "public"]
    assert result["field"]["status"] == "reviewable"


@pytest.mark.parametrize("name,bad", [
    ("blind", False), ("synthetic", True), ("stale", True), ("run_count", False),
    ("excluded_samples", -1), ("stations", []),
])
def test_practice_or_incomplete_comparison_is_blocked(packet, name, bad):
    packet["field"]["reception_report"][name] = bad
    assert check(packet)["field"]["status"] == "blocked"


def test_missing_prediction_and_inconsistent_samples(packet):
    item = packet["field"]["reception_report"]["stations"][0]
    item["service"]["samples"] = 4
    assert check(packet)["field"]["status"] == "blocked"
    item["service"]["samples"] = 2
    item["wait"]["predicted"] = None
    assert check(packet)["field"]["status"] == "blocked"


def test_distinguish_clear_from_unobserved(packet):
    packet["field"]["observed_congestion_areas"] = None
    assert check(packet)["field"]["status"] == "blocked"
    packet["field"]["observed_congestion_areas"] = []
    assert check(packet)["field"]["status"] == "reviewable"


@pytest.mark.parametrize("operation", ["demo", "pending", "missing", "duplicate", "mismatch", "negative"])
def test_unresolved_or_non_test_payment_is_blocked(packet, operation):
    data = packet["payments"]
    if operation == "demo":
        data["mode"] = "demo"
    if operation == "pending":
        data["reservations"][0]["status"] = "pending"
    if operation == "missing":
        data["provider"].pop()
    if operation == "duplicate":
        data["provider"].append(data["provider"][0])
    if operation == "mismatch":
        data["provider"][0].update(amount_krw=100, net_krw=100)
    if operation == "negative":
        data["provider"][0]["refund_krw"] = -1
    assert check(packet)["payments"]["status"] == "blocked"


def test_same_space_overlapping_instants_and_adjacent_slots(packet):
    data = packet["payments"]
    data["provider"].append(dict(data["provider"][0], order="c"))
    data["reservations"].append(dict(data["reservations"][0], order="c",
                                    starts_at="2026-02-01T05:59Z", ends_at="2026-02-01T07:00Z"))
    assert check(packet)["payments"]["status"] == "blocked"
    data["reservations"][2]["starts_at"] = "2026-02-01T06:00Z"
    assert check(packet)["payments"]["status"] == "reviewable"


def test_cli_gate_independence_and_duplicate_json_fields(packet, capsys):
    packet["payments"]["mode"] = "off"
    for gate, expected in [("field", 0), ("all", 1)]:
        with patch("sys.argv", ["check_phase14", "--evidence", "ops.json", "--gate", gate]), \
                patch("pathlib.Path.read_text", return_value=json.dumps(packet)):
            assert main() == expected
            assert json.loads(capsys.readouterr().out)["payments"]["status"] == "blocked"
    with patch("sys.argv", ["check_phase14", "--evidence", "ops.json"]), \
            patch("pathlib.Path.read_text", return_value='{"beta": {}, "beta": {}}'), \
            pytest.raises(SystemExit) as exc:
        main()
    assert exc.value.code == 2
