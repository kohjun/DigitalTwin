import json
from copy import deepcopy
from pathlib import Path

import pytest
from edt_domain.space_project import SpaceProject, environment_of
from pydantic import ValidationError

CASE = Path(__file__).parents[3] / "fixtures" / "venues" / "sample_hall"


def read(name):
    return json.loads((CASE / f"{name}.json").read_text(encoding="utf-8"))


@pytest.fixture
def project():
    return {
        "project_id": "hall-demo",
        "name": "행사장 도면",
        "environment": "indoor",
        "venue": read("venue"),
        "layout": read("layout"),
    }


def test_reopen_design_then_attach_rehearsal(project, tmp_path):
    design = SpaceProject.model_validate(project)
    assert design.event is None and not design.sources
    assert design.active_venue == design.venue
    assert design.revision == 0 and design.units == "m"
    project["event"] = {"name": "전시회", "demand": read("demand"), "seeds": [0, 22]}
    project["sources"] = [{"id": "plan", "kind": "drawing", "source": "measured", "note": "도면 실측"}]
    project["revision"] = 1
    revised = SpaceProject.model_validate(project)
    path = tmp_path / "행사장.json"
    path.write_text(revised.model_dump_json(), encoding="utf-8")
    reopened = SpaceProject.model_validate_json(path.read_bytes())
    assert reopened == revised
    assert reopened.layout == design.layout and reopened.venue == design.venue
    assert reopened.event.seeds == [0, 22]
    assert reopened.sources[0].source == "measured"


def test_outdoor_and_mixed_projects_retain_the_active_level(project):
    floor = project["venue"]["floors"][0]
    roof = deepcopy(floor)
    roof.update(id="terrace", elevation_m=4)
    for room in roof["spaces"]:
        room["kind"] = "outdoor"
    project["venue"]["floors"] = [roof]
    project.update(environment="outdoor")
    project["layout"]["schema_version"] = "1"
    assert environment_of(SpaceProject.model_validate(project).venue) == "outdoor"

    project["venue"]["floors"].append(floor)
    project.update(environment="mixed")
    with pytest.raises(ValidationError, match="층 ID"):
        SpaceProject.model_validate(project)
    project["layout"]["floor_id"] = "terrace"
    design = SpaceProject.model_validate(project)
    assert len(design.venue.floors) == 2
    assert [floor.id for floor in design.active_venue.floors] == ["terrace"]
    assert environment_of(design.active_venue) == "outdoor"


@pytest.mark.parametrize("seeds", [[], [1, 1], [-1], [True], [2**31], list(range(51))])
def test_invalid_seeds(project, seeds):
    project["event"] = {"name": "체험 행사", "demand": read("demand"), "seeds": seeds}
    with pytest.raises(ValidationError):
        SpaceProject.model_validate(project)


@pytest.mark.parametrize(
    "change",
    [
        {"schema_version": "2.0"},
        {"units": "ft"},
        {"revision": -1},
        {"revision": False},
        {"environment": "mixed"},
        {"project_id": "  "},
        {"name": ""},
        {"unrecognized": 1},
    ],
)
def test_reject_incompatible_contract(project, change):
    with pytest.raises(ValidationError):
        SpaceProject.model_validate(project | change)


def test_reject_invalid_nested_data(project):
    layout = project["layout"]
    layout["schema_version"] = "2.0"
    with pytest.raises(ValidationError, match="버전"):
        SpaceProject.model_validate(project)
    layout.update(schema_version="1.0", floor_id="missing")
    with pytest.raises(ValidationError, match="해당 층"):
        SpaceProject.model_validate(project)
    del layout["floor_id"]
    project["venue"]["floors"][0]["spaces"][0]["boundary"][0][0] = float("nan")
    with pytest.raises(ValidationError, match="유한"):
        SpaceProject.model_validate(project)


@pytest.mark.parametrize("group", ["sources", "objects", "spaces", "openings"])
def test_reject_ambiguous_ids(project, group):
    project["sources"] = [{"id": "plan", "source": "estimated", "kind": "photo"}]
    lists = {**project["venue"]["floors"][0], **project["layout"], **project}
    lists[group].append(deepcopy(lists[group][0]))
    with pytest.raises(ValidationError, match="중복"):
        SpaceProject.model_validate(project)
