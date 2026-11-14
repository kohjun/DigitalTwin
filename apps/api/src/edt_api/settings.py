"""환경 변수 설정. 기본값은 infra/docker-compose.yml의 로컬 DB를 가리킵니다."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

REPO_ROOT = Path(__file__).parents[4]


@dataclass(frozen=True)
class Settings:
    database_url: str
    storage_dir: Path
    web_origins: tuple[str, ...] = ("http://localhost:4310", "http://127.0.0.1:4310")
    # 행사 시각은 현지 시각으로 저장합니다. 블라인드 예측 판정에 씁니다 (기본 한국 표준시).
    event_utc_offset_min: int = 540
    # AI 에이전트 모델. 골든 평가로 바꿀 수 있습니다 (docs/02-architecture.md 10절).
    agent_model: str = "claude-opus-5-5"
    agent_effort: str = "high"


def load_settings() -> Settings:
    defaults = Settings(database_url="", storage_dir=Path())
    origins = os.environ.get("EDT_WEB_ORIGINS")
    return Settings(
        database_url=os.environ.get("EDT_DATABASE_URL", "postgresql+psycopg://edt:edt@127.0.0.1:5445/digitaltwin"),
        storage_dir=Path(os.environ.get("EDT_STORAGE_DIR", REPO_ROOT / "var" / "storage")),
        web_origins=tuple(origins.split(",")) if origins else defaults.web_origins,
        event_utc_offset_min=int(os.environ.get("EDT_EVENT_UTC_OFFSET_MIN", defaults.event_utc_offset_min)),
        agent_model=os.environ.get("EDT_AGENT_MODEL", defaults.agent_model),
        agent_effort=os.environ.get("EDT_AGENT_EFFORT", defaults.agent_effort),
    )
