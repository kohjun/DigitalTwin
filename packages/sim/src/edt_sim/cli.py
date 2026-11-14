"""샘플 공간을 한 번 실행해 웹 재생 파일을 만드는 명령행 도구."""

from __future__ import annotations

import argparse
import json

from .engine import EngineConfig
from .playback import write_playback
from .runner import Case, RunOptions, simulate


def main() -> None:
    parser = argparse.ArgumentParser(prog="edt-sim")
    parser.add_argument("--case", default="fixtures/venues/sample_hall", help="venue/layout/demand JSON이 있는 폴더")
    parser.add_argument("--out", default="apps/web/public/runs/m0", help="재생 파일을 쓸 폴더")
    parser.add_argument("--seed", type=int, default=1)
    parser.add_argument("--model", choices=["cfs", "cfs_v3", "avm"], default="cfs")
    parser.add_argument("--dt", type=float, default=EngineConfig.dt_s)
    parser.add_argument("--time-gap", type=float, default=EngineConfig.time_gap_s)
    args = parser.parse_args()

    case = Case.load(args.case)
    engine = EngineConfig(model=args.model, dt_s=args.dt, time_gap_s=args.time_gap)
    result = simulate(case, RunOptions(seed=args.seed, engine=engine))
    path = write_playback(args.out, case, result)
    print(json.dumps(result.summary, ensure_ascii=False, indent=2))
    print(f"playback: {path}")


if __name__ == "__main__":
    main()
