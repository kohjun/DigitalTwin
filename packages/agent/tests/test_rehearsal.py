import json
from pathlib import Path

import pytest
from edt_agent.rehearsal import execution_input, plan_rehearsal
from edt_agent.rehearsal_cli import import_case, main
from edt_domain.space_project import SpaceProject

HALL = Path(__file__).resolve().parents[3] / "fixtures/venues/sample_hall"


@pytest.mark.parametrize("persistent", [False, True])
def test_windows_sharing_error_never_publishes_partial_results(tmp_path, monkeypatch, persistent):
    target = tmp_path / "행사 결과"
    rename = Path.rename
    attempts = []

    def locked(path, out):
        attempts.append(path)
        assert not target.exists()
        if persistent or len(attempts) == 1:
            error = PermissionError("잠긴 폴더")
            error.winerror = 5
            raise error
        return rename(path, out)

    monkeypatch.setattr(Path, "rename", locked)
    code = main(["--case", str(HALL), "--out", str(target)])
    assert code == (1 if persistent else 0)
    assert len(attempts) == (4 if persistent else 2)
    assert (target / "input.json").exists() == (not persistent)


def test_roundtrip_and_blocked_retry_do_not_reuse_input(tmp_path):
    out = tmp_path / "행사 1"
    assert main(["--case", str(HALL), "--out", str(out)]) == 0
    saved = out / "project.json"
    reopened = tmp_path / "행사 2"
    assert main(["--project", str(saved), "--out", str(reopened)]) == 0
    for name in ("project.json", "report.json", "input.json"):
        assert (reopened / name).read_bytes() == (out / name).read_bytes()
    assert main(["--project", str(saved), "--out", str(out)]) == 1
    assert (out / "input.json").read_bytes() == (reopened / "input.json").read_bytes()
    raw = json.loads(saved.read_bytes())
    raw["event"] = None
    design = tmp_path / "design.json"
    design.write_text(json.dumps(raw), encoding="utf-8")
    report = tmp_path / "check"
    assert main(["--project", str(design), "--out", str(report)]) == 2
    assert not (report / "input.json").exists()
    steps = json.loads((report / "report.json").read_bytes())["steps"]
    assert steps["layout"]["status"] == "done"
    assert steps["simulation"]["blocked_by"] == ["capacity"]
    assert "행사" in steps["capacity"]["message"]


@pytest.mark.parametrize("key", ["itinerary", "time", "overlap"])
def test_invalid_plan_cannot_reach_engine_and_original_can_be_reused(key):
    original = import_case(HALL)
    raw = original.model_dump(mode="json")
    demand = raw["event"]["demand"]
    if key == "itinerary":
        demand["itinerary"]["prefix"] = ["removed"]
    elif key == "time":
        first = demand["arrival"]["bins"][0]
        first["end"] = first["start"]
    else:
        objects = raw["layout"]["objects"]
        objects[1]["footprint"] = objects[0]["footprint"]
    report = plan_rehearsal(SpaceProject.model_validate(raw))
    assert report["status"] == "blocked"
    assert report["steps"]["simulation"]["output"] is None
    with pytest.raises(ValueError):
        execution_input(report)
    restored = plan_rehearsal(original)
    assert execution_input(restored).demand.total_participants == 50
    assert restored["steps"]["capacity"]["output"]["issues"]
    assert report["project_sha256"] != restored["project_sha256"]


def test_design_keeps_both_layout_and_missing_event_feedback():
    raw = import_case(HALL).model_dump(mode="json")
    raw["event"] = None
    objects = raw["layout"]["objects"]
    objects[1]["footprint"] = objects[0]["footprint"]
    report = plan_rehearsal(SpaceProject.model_validate(raw))
    message = report["steps"]["capacity"]["message"]
    assert "배치 오류" in message and "행사 수요" in message
    assert report["steps"]["simulation"]["output"] is None


def test_event_plan_roundtrip_and_session_validation(tmp_path):
    plan = tmp_path / "plan.json"
    plan.write_text(json.dumps({"kind": "party", "participants": 15, "start": "11:00", "end": "12:00", "staff_count": 2}))
    out = tmp_path / "compiled"
    assert main(["--case", str(HALL), "--event-plan", str(plan), "--out", str(out)]) == 0
    saved = out / "project.json"
    reopened = tmp_path / "reopen"
    assert main(["--project", str(saved), "--out", str(reopened)]) == 0
    assert (out / "input.json").read_bytes() == (reopened / "input.json").read_bytes()
    raw = json.loads(saved.read_bytes())
    sessions = raw["event"]["demand"]["programs"]
    sessions.append(sessions[0].copy())
    sessions.append({**sessions[0], "object_id": "reception_1"})
    invalid = tmp_path / "bad.json"
    invalid.write_text(json.dumps(raw), encoding="utf-8")
    rejected = tmp_path / "rejected"
    assert main(["--project", str(invalid), "--out", str(rejected)]) == 2
    message = json.loads((rejected / "report.json").read_bytes())["steps"]["capacity"]["message"]
    assert "개방형" in message and "겹칩니다" in message
    assert not (rejected / "input.json").exists()
