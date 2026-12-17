import json

import pytest
from edt_agent.pipeline import AgentStep, StepBlocked, run_pipeline


def echo(project, inputs):
    return project


def test_snapshot_isolation_and_replay(tmp_path):
    project = {"name": "전시장", "revision": 2, "layout": [{"x": 1}]}

    def edit(project, inputs):
        assert set(inputs) == {"space"}
        project["layout"].clear()
        inputs["space"]["layout"][0]["x"] = 3
        return inputs["space"]

    def review(project, inputs):
        assert set(inputs) == {"edit", "check"}
        assert project["layout"] == [{"x": 1}]
        return {"proposed": inputs["edit"]["layout"], "original": inputs["check"]["layout"]}

    steps = [
        AgentStep("review", ("edit", "check"), review),
        AgentStep("edit", ("space",), edit),
        AgentStep("check", ("space",), lambda p, deps: deps["space"]),
        AgentStep("space", (), echo),
    ]
    result = run_pipeline(iter(steps), project)
    assert result["order"] == ["space", "edit", "check", "review"]
    assert result["status"] == "ready"
    assert project["layout"] == [{"x": 1}]
    assert result["steps"]["space"]["output"] == project
    assert result["steps"]["review"]["output"] == {"proposed": [{"x": 3}], "original": [{"x": 1}]}
    assert result["steps"]["space"]["output_sha256"] == result["project_sha256"]
    path = tmp_path / "report.json"
    path.write_text(json.dumps(result, ensure_ascii=False, allow_nan=False), encoding="utf-8")
    reopened = json.loads(path.read_text(encoding="utf-8"))
    assert reopened == run_pipeline(steps, project)
    revised = run_pipeline(steps, {**project, "revision": 3})
    assert revised["project_sha256"] != result["project_sha256"]


def test_project_and_dependency_distribution_order_is_part_of_replay():
    project = {"group_size": {"3": 0.3, "1": 0.5, "2": 0.2}}

    def sample(source, inputs):
        return {"project": list(source["group_size"]), "dependency": list(inputs["demand"]["group_size"])}

    steps = [AgentStep("demand", (), echo), AgentStep("simulate", ("demand",), sample)]
    result = run_pipeline(steps, project)
    order = ["3", "1", "2"]
    assert list(result["steps"]["demand"]["output"]["group_size"]) == order
    assert result["steps"]["simulate"]["output"] == {"project": order, "dependency": order}
    reordered = run_pipeline(steps, {"group_size": dict(sorted(project["group_size"].items()))})
    assert reordered["project_sha256"] != result["project_sha256"]


def test_user_correction_and_independent_tasks():
    def event(project, inputs):
        if "event" not in project:
            raise StepBlocked("행사를 선택해 주세요.")
        return project["event"]

    steps = [
        AgentStep("event", (), event),
        AgentStep("geometry", (), echo),
        AgentStep("prepare", ("geometry", "event"), echo),
        AgentStep("simulate", ("prepare",), echo),
    ]
    result = run_pipeline(steps, {})
    assert result["status"] == "blocked"
    assert result["steps"]["event"]["message"] == "행사를 선택해 주세요."
    assert result["steps"]["geometry"]["status"] == "done"
    assert result["steps"]["prepare"]["blocked_by"] == ["event"]
    assert result["steps"]["simulate"]["blocked_by"] == ["prepare"]
    assert run_pipeline(steps, {"event": {"guests": 20}})["status"] == "ready"


def test_failure_does_not_publish_private_error_or_execute_dependents():
    def crash(project, inputs):
        raise RuntimeError("private-source-path")

    result = run_pipeline(
        [
            AgentStep("scan", (), crash),
            AgentStep("geometry", ("scan",), lambda *_: pytest.fail("차단된 단계 실행")),
            AgentStep("event", (), echo),
        ],
        {},
    )
    assert result["status"] == "failed"
    assert "private-source-path" not in json.dumps(result)
    assert "RuntimeError" in result["steps"]["scan"]["message"]
    assert result["steps"]["geometry"]["status"] == "blocked"
    assert result["steps"]["event"]["status"] == "done"


@pytest.mark.parametrize(
    "invalid",
    [
        [("scan", ())],
        [("missing", ("unknown",))],
        [("a", ("b",)), ("b", ("a",))],
        [("self", ("self",))],
        [("duplicate", ("scan", "scan"))],
        [(" ", ())],
    ],
)
def test_reject_entire_invalid_graph_before_any_work(invalid):
    step = AgentStep("scan", (), lambda *_: pytest.fail("그래프 검사 전 실행"))
    with pytest.raises(ValueError):
        run_pipeline([step, *(AgentStep(key, needs, echo) for key, needs in invalid)], {})


@pytest.mark.parametrize("bad", [None, [], {"x": float("nan")}, {"x": float("inf")}, {1: "x"}, {"x": (0,)}])
def test_reject_non_json_document_or_output(bad):
    steps = [AgentStep("scan", (), lambda *_: bad)]
    with pytest.raises(ValueError):
        run_pipeline(steps, bad)
    result = run_pipeline(steps, {})
    assert result["status"] == "failed"
    assert result["steps"]["scan"]["output"] is None
    assert result["steps"]["scan"]["output_sha256"] is None
    json.dumps(result, allow_nan=False)
