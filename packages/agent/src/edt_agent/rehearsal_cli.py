"""기존 공간 폴더를 가져오거나 저장한 프로젝트로 행사 리허설을 준비한다."""

import argparse
import json
import sys
import time
from pathlib import Path
from tempfile import TemporaryDirectory

from edt_domain.event_plan import EventPlan, compile_event_plan
from edt_domain.schema import DemandPlan, LayoutDoc, VenueGeometry
from edt_domain.space_project import EventSetup, SpaceProject, environment_of

from .rehearsal import audit_summary, execution_input, plan_rehearsal


def import_case(folder: Path) -> SpaceProject:
    venue = VenueGeometry.model_validate_json((folder / "venue.json").read_bytes())
    layout = LayoutDoc.model_validate_json((folder / "layout.json").read_bytes())
    demand = folder / "demand.json"
    event = None
    if demand.is_file():
        event = EventSetup(
            name=folder.name, demand=DemandPlan.model_validate_json(demand.read_bytes()), seeds=[1001]
        )
    return SpaceProject(
        project_id=folder.name,
        name=folder.name,
        environment=environment_of(venue),
        venue=venue,
        layout=layout,
        event=event,
    )


def export_plan(project: SpaceProject, out: Path) -> dict:
    # A blocked retry must never expose an older, runnable input in the same folder.
    if out.exists():
        raise FileExistsError(f"이미 존재하는 폴더입니다. 새 결과 경로를 지정하세요: {out}")
    report = plan_rehearsal(project)
    summary = audit_summary(report)
    out.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=out.parent) as temp:
        work = Path(temp) / "result"
        work.mkdir()
        (work / "project.json").write_text(project.model_dump_json(indent=2), encoding="utf-8")
        (work / "report.json").write_text(
            json.dumps(summary, ensure_ascii=False, allow_nan=False, indent=2), encoding="utf-8"
        )
        if report["status"] == "ready":
            frozen = execution_input(report)
            (work / "input.json").write_bytes(frozen.model_dump_json().encode())
        # Windows may temporarily hold a handle after the last file closes.
        # Keep publication atomic and never replace an existing run on retry.
        for attempt in range(4):
            if out.exists():
                raise FileExistsError(f"결과 폴더가 이미 있습니다: {out}")
            try:
                work.rename(out)
                break
            except PermissionError as error:
                if getattr(error, "winerror", None) not in (5, 32) or attempt == 3:
                    raise
                time.sleep(.05 * (2**attempt))
    return summary


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--case", type=Path, help="venue.json, layout.json과 선택 사항인 demand.json 폴더")
    source.add_argument("--project", type=Path, help="저장한 project.json")
    parser.add_argument("--event-plan", type=Path, help="이번 판본에 적용할 행사 조건 JSON")
    parser.add_argument("--out", type=Path, required=True, help="새로 만들 결과 폴더")
    args = parser.parse_args(argv)
    try:
        project = (
            import_case(args.case.resolve())
            if args.case
            else SpaceProject.model_validate_json(args.project.read_bytes())
        )
        if args.event_plan:
            plan = EventPlan.model_validate_json(args.event_plan.read_bytes())
            layout, demand = compile_event_plan(plan, project.layout)
            event = EventSetup(
                name=plan.kind, demand=demand, seeds=project.event.seeds if project.event else [1001]
            )
            project = SpaceProject.model_validate({
                **project.model_dump(), "layout": layout, "event": event, "revision": project.revision + 1,
            })
        summary = export_plan(project, args.out)
    except (OSError, ValueError) as error:
        print(f"입력 또는 저장 오류: {error}", file=sys.stderr)
        return 1
    print(f"{project.name} · {project.environment} · 판본 {project.revision}")
    labels = {
        "survey": "공간",
        "operations": "행사 조건",
        "layout": "배치",
        "capacity": "처리량",
        "simulation": "실행 입력",
    }
    for key, step in summary["steps"].items():
        print(labels[key], step["status"], step["message"])
    for group in ("layout", "capacity"):
        for issue in (summary[group] or {}).get("issues", []):
            print(issue["code"], issue["message"])
    print(args.out / "report.json")
    return {"failed": 1, "blocked": 2, "ready": 0}[summary["status"]]


if __name__ == "__main__":
    sys.exit(main())
