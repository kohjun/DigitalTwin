"""One dedicated, initially unclaimed Joinus workspace. Run inside the beta API container."""

import argparse
import os
import secrets
import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path

from sqlalchemy import Engine, create_engine, delete, func, inspect, select, text
from sqlalchemy.orm import Session

from .models import Base
from .settings import load_settings
from .storage import LocalStorage
from .workspace_models import Invitation, Membership, Workspace
from .workspaces import AccountEmail, beta_digest, provision, schema_name, scoped_engine

JOINUS = uuid.uuid5(uuid.NAMESPACE_URL, "urn:groundplan:private-beta:joinus")
NAME = "조인어스"


def reserve(db: Session) -> Workspace:
    db.execute(text("SELECT pg_advisory_xact_lock(719255104)"))
    existing = db.get(Workspace, JOINUS)
    if existing:
        if existing.name != NAME:
            raise ValueError("고객사 이름이 변경됐습니다. 기존 팀을 먼저 확인하세요.")
        return existing
    if db.scalar(select(Workspace.id).where(Workspace.name == NAME)):
        raise ValueError("같은 이름의 팀이 이미 있어 새 팀을 만들지 않았습니다.")
    return provision(db, None, NAME, workspace_id=JOINUS)


def invite_owner(db: Session, email: str) -> str:
    normalized = AccountEmail(email=email).email
    reserve(db)
    # Serialize rotation against a concurrent redemption. Check ownership after
    # acquiring the old invitation row to prevent a second owner being issued.
    db.execute(delete(Invitation).where(Invitation.workspace_id == JOINUS, Invitation.role == "owner"))
    if db.scalar(select(Membership.id).where(Membership.workspace_id == JOINUS)):
        raise ValueError("소유자가 이미 등록된 고객사입니다. 기존 계정에서 팀원을 초대하세요.")
    token = secrets.token_urlsafe(32)
    db.add(Invitation(digest=beta_digest(token, normalized), workspace_id=JOINUS, role="owner",
                      expires_at=datetime.now(UTC) + timedelta(hours=48)))
    return token


def install_plan(engine: Engine, directory: Path, plan: Path) -> uuid.UUID:
    from .joinus_beta import import_joinus

    with Session(scoped_engine(engine, JOINUS), info={"workspace_id": JOINUS}) as db, db.begin():
        db.execute(text("SELECT pg_advisory_xact_lock_shared(719255101)"))
        db.execute(text("SELECT pg_advisory_xact_lock(719255104)"))
        return import_joinus(db, LocalStorage(directory), plan)


def main():
    parser = argparse.ArgumentParser(description="조인어스 비공개 베타 등록과 소유자 초대")
    commands = parser.add_subparsers(dest="command", required=True)
    setup = commands.add_parser("reserve")
    setup.add_argument("--plan", type=Path)
    owner = commands.add_parser("invite-owner")
    owner.add_argument("--email", required=True)
    owner.add_argument("--output", type=Path, required=True)
    commands.add_parser("status")
    commands.add_parser("revoke-owner-invite")
    args = parser.parse_args()
    settings = load_settings()
    if not settings.private_beta or not settings.workspace_required or not settings.secure_cookie:
        parser.error("HTTPS 비공개 베타 API에서만 실행할 수 있습니다.")
    engine = create_engine(settings.database_url, hide_parameters=True)
    try:
        with Session(engine) as db, db.begin():
            if args.command == "reserve":
                reserve(db)
            elif args.command == "invite-owner":
                if not db.get(Workspace, JOINUS):
                    parser.error("먼저 고객사를 등록하세요.")
                token = invite_owner(db, args.email)
                # Never expose the bearer link via stdout, logs, or query parameters.
                with open(args.output, "x", encoding="utf-8", opener=lambda path, flags: os.open(path, flags, 0o600)) as file:
                    file.write(settings.web_origins[0] + "/account#invite=" + token + "\n")
            elif args.command == "revoke-owner-invite":
                db.execute(text("SELECT pg_advisory_xact_lock(719255104)"))
                db.execute(delete(Invitation).where(Invitation.workspace_id == JOINUS, Invitation.role == "owner"))
        if args.command == "reserve" and args.plan:
            print("공간", install_plan(engine, settings.storage_dir, args.plan))
        with Session(engine) as db:
            if not db.get(Workspace, JOINUS):
                parser.error("미등록 고객사입니다.")
            members = db.scalar(select(func.count()).select_from(Membership).where(Membership.workspace_id == JOINUS))
            pending = db.scalar(select(func.count()).select_from(Invitation).where(
                Invitation.workspace_id == JOINUS, Invitation.role == "owner", Invitation.expires_at > datetime.now(UTC)))
            from . import agent_models, event_models, field_models, sim_models  # noqa: F401

            tables = set(inspect(db.connection()).get_table_names(schema=schema_name(JOINUS)))
            missing = set(Base.metadata.tables) - tables
            if missing:
                parser.error(f"누락된 팀 테이블을 확인하세요. {', '.join(sorted(missing))}")
            print(f"{NAME} · {JOINUS} · 팀 테이블 {len(Base.metadata.tables)}개 · 팀원 {members}명 · 소유자 초대 대기 {pending}건")
    finally:
        engine.dispose()


if __name__ == "__main__":
    main()
