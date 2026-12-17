"""샘플 공간을 한 번 실행해 웹 재생 파일을 만드는 명령행 도구."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from edt_domain.simulation_input import (
    ENGINE_NAME,
    ENGINE_VERSION,
    WALKABLE_COMPILER_VERSION,
    SimulationInput,
)

from .engine import EngineConfig
from .playback import write_playback
from .runner import Case, RunOptions, simulate


def frozen_run(frozen: SimulationInput, seed: int | None) -> tuple[Case, RunOptions]:
    settings = frozen.engine
    if (frozen.schema_version, frozen.compiler_version, settings.name, settings.version) != (
        "1.0",
        WALKABLE_COMPILER_VERSION,
        ENGINE_NAME,
        ENGINE_VERSION,
    ):
        raise ValueError("현재 엔진과 다른 실행 입력입니다. 프로젝트에서 다시 생성하세요.")
    if not frozen.seeds or (seed is not None and seed not in frozen.seeds):
        raise ValueError("프로젝트에 등록된 시드를 선택하세요.")
    if settings.model not in {"cfs", "cfs_v3", "avm"} or not all(
        0 < v < float("inf")
        for v in (settings.dt_s, settings.time_gap_s, settings.radius_m, settings.behavior_tick_s)
    ):
        raise ValueError("보행 엔진 설정을 확인하세요.")
    return Case(frozen.venue, frozen.layout, frozen.demand), RunOptions(
        seed=frozen.seeds[0] if seed is None else seed,
        engine=EngineConfig(
            model=settings.model,
            dt_s=settings.dt_s,
            time_gap_s=settings.time_gap_s,
            radius_m=settings.radius_m,
        ),
        tick_s=settings.behavior_tick_s,
    )


def main() -> None:
    parser = argparse.ArgumentParser(prog="edt-sim")
    source = parser.add_mutually_exclusive_group()
    source.add_argument(
        "--case", default="fixtures/venues/sample_hall", help="venue/layout/demand JSON이 있는 폴더"
    )
    source.add_argument("--input", type=Path, help="리허설 작업자가 생성한 input.json")
    parser.add_argument("--out", help="재생 파일을 쓸 폴더")
    parser.add_argument("--seed", type=int)
    parser.add_argument("--model", choices=["cfs", "cfs_v3", "avm"])
    parser.add_argument("--dt", type=float)
    parser.add_argument("--time-gap", type=float)
    args = parser.parse_args()

    if args.input:
        if not args.out or Path(args.out).exists():
            parser.error("--input 사용 시 --out에 새 재생 폴더를 지정하세요.")
        if any(v is not None for v in (args.model, args.dt, args.time_gap)):
            parser.error("고정된 입력의 엔진 설정은 변경할 수 없습니다.")
        try:
            case, options = frozen_run(
                SimulationInput.model_validate_json(args.input.read_bytes()), args.seed
            )
        except (OSError, ValueError) as error:
            parser.error(str(error))
    else:
        case = Case.load(args.case)
        engine = EngineConfig(
            model=args.model or "cfs",
            dt_s=EngineConfig.dt_s if args.dt is None else args.dt,
            time_gap_s=EngineConfig.time_gap_s if args.time_gap is None else args.time_gap,
        )
        options = RunOptions(seed=1 if args.seed is None else args.seed, engine=engine)
    result = simulate(case, options)
    path = write_playback(args.out or "apps/web/public/runs/m0", case, result)
    print(json.dumps(result.summary, ensure_ascii=False, indent=2))
    print(f"playback: {path}")


if __name__ == "__main__":
    main()
