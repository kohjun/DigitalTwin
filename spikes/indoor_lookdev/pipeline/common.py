"""indoor_lookdev 파이프라인 공용 코드: 경로, JSON, 검수 결과 모음, 좌표 변환, 둘러보기 보행 영역.

좌표 변환은 여기 한곳에만 둡니다.
    venue [x, y] + 높이 h  →  Blender Z-up (x, y, h)  →  glTF·Three.js Y-up (x, h, -y)
edt_domain.mesh.Z_UP_TO_Y_UP와 apps/web LayoutScene의 [x, height, -y]와 같은 변환입니다.
"""

from __future__ import annotations

import hashlib
import json
import sys
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Literal

SPIKE = Path(__file__).resolve().parents[1]
REPO = SPIKE.parents[1]
INPUT = SPIKE / "input"
OUTPUT = SPIKE / "output"
CONFIG = SPIKE / "config"

PLAN_SUFFIXES = (".dxf", ".pdf", ".png", ".jpg", ".jpeg")
VIDEO_SUFFIXES = (".mp4", ".mov", ".m4v", ".mkv")


def utf8_console() -> None:
    """Windows 콘솔·파이프에서 한글 출력이 깨지거나 예외가 나지 않게 합니다."""
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")


def rel(path: Path) -> str:
    """저장소 루트 기준 경로(보고서용). 루트 밖이면 절대 경로."""
    try:
        return path.resolve().relative_to(REPO).as_posix()
    except ValueError:
        return str(path.resolve())


def read_json(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def write_json(path: Path, data) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def strip_comments(data):
    """'_'로 시작하는 설명 키를 재귀적으로 지웁니다."""
    if isinstance(data, dict):
        return {k: strip_comments(v) for k, v in data.items() if not k.startswith("_")}
    if isinstance(data, list):
        return [strip_comments(v) for v in data]
    return data


def load_config(name: str, explicit: Path | None = None) -> tuple[dict, Path | None]:
    """config/<name>을 읽습니다. 없으면 빈 설정을 돌려줍니다(템플릿은 읽지 않음)."""
    path = explicit or CONFIG / name
    if not path.exists():
        return {}, None
    return strip_comments(read_json(path)), path


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def find_input(stem: str, suffixes: tuple[str, ...]) -> Path | None:
    """input/<stem>.<확장자>를 찾습니다. 없으면 input/ 바로 아래에 그 확장자 파일이 하나뿐일 때 그 파일."""
    for suffix in suffixes:
        for candidate in (INPUT / f"{stem}{suffix}", INPUT / f"{stem}{suffix.upper()}"):
            if candidate.exists():
                return candidate
    if INPUT.exists():
        found = [p for p in INPUT.iterdir() if p.is_file() and p.suffix.lower() in suffixes]
        if len(found) == 1:
            return found[0]
    return None


# 좌표 변환 -----------------------------------------------------------------------


def venue_to_blender(x: float, y: float, h: float = 0.0) -> tuple[float, float, float]:
    return (x, y, h)


def venue_to_three(x: float, y: float, h: float = 0.0) -> tuple[float, float, float]:
    return (x, h, -y)


def three_to_venue(x: float, y: float, z: float) -> tuple[float, float, float]:
    """Three.js (x, y, z) → venue (x, y, 높이)."""
    return (x, -z, y)


# 검수 결과 ------------------------------------------------------------------------

Level = Literal["blocking", "warning", "info"]


@dataclass
class Finding:
    level: Level
    code: str
    message: str
    ref: str | None = None


@dataclass
class Findings:
    """미확인·경고 모음. blocking이 하나라도 있으면 다음 단계(3D 생성)로 넘어가지 않습니다."""

    items: list[Finding] = field(default_factory=list)

    def add(self, level: Level, code: str, message: str, ref: str | None = None) -> None:
        self.items.append(Finding(level, code, message, ref))

    @property
    def blocking(self) -> list[Finding]:
        return [f for f in self.items if f.level == "blocking"]

    def as_list(self) -> list[dict]:
        order = {"blocking": 0, "warning": 1, "info": 2}
        return [asdict(f) for f in sorted(self.items, key=lambda f: order[f.level])]

    def print(self) -> None:
        marks = {"blocking": "[미확인·차단]", "warning": "[경고]", "info": "[참고]"}
        for item in self.as_list():
            ref = f" ({item['ref']})" if item["ref"] else ""
            print(f"  {marks[item['level']]} {item['code']}{ref}: {item['message']}")


# 둘러보기 보행 영역 ------------------------------------------------------------------


def walkthrough_region(venue, compiled=None):
    """시뮬레이션 보행 영역(compile_space().walkable)을 실내 기준으로 자릅니다.

    compile_space는 외부 출입문 바깥으로 2m 완충 구역(apron)을 보행 영역에 넣습니다. 둘러보기에서는
    밖에 바닥 메시가 없으므로, 공간 내부 + 문 구멍(외부 문은 벽 두께까지, 내부 문은 공간 사이 틈까지)만
    남깁니다. 나머지(기둥·고정 시설·통행 금지·단차 구역)는 시뮬레이션과 같습니다.

    돌려주는 값: (shapely 도형 또는 None, CompiledSpace)
    """
    from edt_domain.compiler import MAX_WALL_GAP_M, WALL_RENDER_THICKNESS_M, compile_space
    from edt_domain.geometry import door_frame
    from shapely.geometry import Polygon
    from shapely.ops import unary_union

    compiled = compiled or compile_space(venue)
    if compiled.walkable is None:
        return None, compiled
    floor = venue.floors[0]
    keep = [Polygon(s.boundary) for s in floor.spaces]
    boundaries = {s.id: s.boundary for s in floor.spaces}
    for opening in floor.openings:
        if opening.kind != "door" or not opening.passable or opening.space_id not in boundaries:
            continue
        frame = door_frame(boundaries[opening.space_id], opening)
        if frame is None:
            continue
        depth = WALL_RENDER_THICKNESS_M if opening.connects_to == "outside" else MAX_WALL_GAP_M
        keep.append(frame.strip(-0.01, depth + 0.02))
    return compiled.walkable.intersection(unary_union(keep)), compiled
