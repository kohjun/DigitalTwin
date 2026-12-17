"""환경 변수 설정. 기본값은 infra/docker-compose.yml의 로컬 DB를 가리킵니다."""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

from sqlalchemy.engine import make_url

REPO_ROOT = Path(__file__).parents[4]


@dataclass(frozen=True)
class Settings:
    database_url: str
    storage_dir: Path
    workspace_required: bool = False
    secure_cookie: bool = False
    web_origins: tuple[str, ...] = ("http://localhost:4310", "http://127.0.0.1:4310")
    # 행사 시각은 현지 시각으로 저장합니다. 블라인드 예측 판정에 씁니다 (기본 한국 표준시).
    event_utc_offset_min: int = 540
    # AI 에이전트 모델. 골든 평가로 바꿀 수 있습니다 (docs/02-architecture.md 10절).
    agent_model: str = "claude-opus-5-5"
    agent_effort: str = "high"
    # 시뮬레이션 회차 하나의 실행 시간 상한(초). 넘으면 그 회차를 실패 처리합니다.
    # 세션·머무는 시간이 있는 박람회 행사는 회차당 20분 넘게 걸릴 수 있어 1시간으로 둡니다(docs/05 7절).
    worker_wall_limit_s: float = 3600.0
    prop_catalog_dir: Path = REPO_ROOT / "apps/web/public/assets/props"
    workspace_upload_limit_bytes: int | None = None
    workspace_monthly_run_limit: int | None = None
    billing_mode: str = "off"
    billing_plan_name: str = ""
    billing_monthly_krw: int | None = None
    billing_storage_bytes: int | None = None
    billing_monthly_runs: int | None = None
    billing_free_storage_bytes: int | None = None
    billing_free_monthly_runs: int | None = None
    toss_client_key: str = ""
    toss_secret_key: str = field(default="", repr=False)
    billing_encryption_key: str = field(default="", repr=False)
    host_reviewers: tuple[str, ...] = ()
    rental_payment_mode: str = "off"
    rental_client_key: str = ""
    rental_secret_key: str = field(default="", repr=False)
    smtp_host: str = ""
    smtp_port: int = 587
    smtp_sender: str = ""
    smtp_user: str = ""
    smtp_password: str = field(default="", repr=False)
    private_beta: bool = False

    def __post_init__(self):
        if self.private_beta and not self.workspace_required:
            raise ValueError("비공개 베타는 팀 로그인이 필요합니다. EDT_LOCAL_STUDIO를 끄세요.")
        if any((self.smtp_host, self.smtp_sender, self.smtp_user, self.smtp_password)):
            if not all((self.smtp_host, self.smtp_sender, self.smtp_user, self.smtp_password)):
                raise ValueError("SMTP 서버·발신 주소·사용자·비밀번호 설정을 모두 확인하세요.")
            if not 1 <= self.smtp_port <= 65535 or "@" not in self.smtp_sender or any(
                c.isspace() or c in ",;<>" for c in self.smtp_sender
            ):
                raise ValueError("SMTP 포트와 발신 주소를 확인하세요.")
        if self.workspace_monthly_run_limit is not None and not 0 <= self.workspace_monthly_run_limit <= 2_147_483_647:
            raise ValueError("EDT_WORKSPACE_MONTHLY_RUN_LIMIT는 0~2147483647 사이여야 합니다")
        if self.workspace_upload_limit_bytes is not None and not 0 <= self.workspace_upload_limit_bytes <= 2**53 - 1:
            raise ValueError("EDT_WORKSPACE_UPLOAD_LIMIT_BYTES는 0 이상의 안전한 정수여야 합니다")
        for name, maximum in (("billing_free_storage_bytes", 2**53 - 1),
                              ("billing_free_monthly_runs", 2**31 - 1)):
            value = getattr(self, name)
            if value is not None and not 0 <= value <= maximum:
                raise ValueError(f"EDT_{name.upper()}의 한도를 확인하세요")


def _optional_int(name: str) -> int | None:
    value = os.environ.get(name)
    return int(value) if value else None


def _secret(name: str) -> str:
    path = os.environ.get(name + "_FILE")
    return Path(path).read_text(encoding="utf-8").rstrip("\r\n") if path else os.environ.get(name, "")


def load_settings() -> Settings:
    defaults = Settings(database_url="", storage_dir=Path())
    origins = os.environ.get("EDT_WEB_ORIGINS")
    database_url = os.environ.get("EDT_DATABASE_URL", "postgresql+psycopg://edt:edt@127.0.0.1:5445/digitaltwin")
    password_file = os.environ.get("EDT_DATABASE_PASSWORD_FILE")
    if password_file:
        password = Path(password_file).read_text(encoding="utf-8").rstrip("\r\n")
        database_url = make_url(database_url).set(password=password).render_as_string(hide_password=False)
    return Settings(
        workspace_required=os.environ.get("EDT_LOCAL_STUDIO") != "1",
        private_beta=os.environ.get("EDT_PRIVATE_BETA") == "1",
        secure_cookie=os.environ.get("EDT_SECURE_COOKIE") == "1" or bool(origins and "https://" in origins),
        database_url=database_url,
        storage_dir=Path(os.environ.get("EDT_STORAGE_DIR", REPO_ROOT / "var" / "storage")),
        prop_catalog_dir=Path(os.environ.get("EDT_PROP_CATALOG_DIR", defaults.prop_catalog_dir)),
        workspace_upload_limit_bytes=int(os.environ["EDT_WORKSPACE_UPLOAD_LIMIT_BYTES"]) if os.environ.get("EDT_WORKSPACE_UPLOAD_LIMIT_BYTES") else None,
        workspace_monthly_run_limit=int(os.environ["EDT_WORKSPACE_MONTHLY_RUN_LIMIT"]) if os.environ.get("EDT_WORKSPACE_MONTHLY_RUN_LIMIT") else None,
        billing_mode=os.environ.get("EDT_BILLING_MODE", "off"),
        billing_plan_name=os.environ.get("EDT_BILLING_PLAN_NAME", "").strip(),
        billing_monthly_krw=_optional_int("EDT_BILLING_MONTHLY_KRW"),
        billing_storage_bytes=_optional_int("EDT_BILLING_STORAGE_BYTES"),
        billing_monthly_runs=_optional_int("EDT_BILLING_MONTHLY_RUNS"),
        billing_free_storage_bytes=_optional_int("EDT_BILLING_FREE_STORAGE_BYTES"),
        billing_free_monthly_runs=_optional_int("EDT_BILLING_FREE_MONTHLY_RUNS"),
        toss_client_key=os.environ.get("EDT_TOSS_CLIENT_KEY", ""),
        toss_secret_key=_secret("EDT_TOSS_SECRET_KEY"),
        billing_encryption_key=_secret("EDT_BILLING_ENCRYPTION_KEY"),
        host_reviewers=tuple(k.strip() for k in os.environ.get("EDT_HOST_REVIEWERS", "").split(",") if k.strip()),
        rental_payment_mode=os.environ.get("EDT_RENTAL_PAYMENT_MODE", "off"),
        rental_client_key=os.environ.get("EDT_RENTAL_CLIENT_KEY", ""),
        rental_secret_key=_secret("EDT_RENTAL_SECRET_KEY"),
        smtp_host=os.environ.get("EDT_SMTP_HOST", "").strip(),
        smtp_port=int(os.environ.get("EDT_SMTP_PORT", "587")),
        smtp_sender=os.environ.get("EDT_SMTP_SENDER", "").strip(),
        smtp_user=os.environ.get("EDT_SMTP_USER", "").strip(),
        smtp_password=_secret("EDT_SMTP_PASSWORD"),
        web_origins=tuple(origins.split(",")) if origins else defaults.web_origins,
        event_utc_offset_min=int(os.environ.get("EDT_EVENT_UTC_OFFSET_MIN", defaults.event_utc_offset_min)),
        agent_model=os.environ.get("EDT_AGENT_MODEL", defaults.agent_model),
        agent_effort=os.environ.get("EDT_AGENT_EFFORT", defaults.agent_effort),
        worker_wall_limit_s=float(os.environ.get("EDT_WORKER_WALL_LIMIT_S", defaults.worker_wall_limit_s)),
    )
