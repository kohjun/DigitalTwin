"""One-time email challenges shared by all API instances."""

import hashlib
import hmac
import re
import secrets
import smtplib
import ssl
from datetime import UTC, datetime, timedelta
from email.message import EmailMessage
from typing import Literal

from fastapi import HTTPException
from sqlalchemy import Engine, delete, func, select, text
from sqlalchemy.orm import Session

from .brand import SITE_NAME
from .settings import Settings
from .workspace_models import Account, MailChallenge

Purpose = Literal["signup", "reset", "verify"]
LIFETIME = timedelta(minutes=10)
ATTEMPTS = 5
INVALID = "인증번호가 틀렸거나 만료됐습니다. 최근 받은 번호를 확인하세요."


def _recipient(email: str) -> str:
    return hashlib.sha256(email.encode()).hexdigest()


def _digest(settings: Settings, email: str, purpose: Purpose, code: str, account: Account | None) -> str:
    # A password change invalidates pending reset and verification codes.
    binding = account.password_hash if account and purpose != "signup" else ""
    payload = f"groundplan-mail-v1\0{email}\0{purpose}\0{binding}\0{code}".encode()
    return hmac.digest(settings.smtp_password.encode(), payload, "sha256").hex()


def deliver(settings: Settings, recipient: str, subject: str, body: str):
    message = EmailMessage()
    message["From"] = settings.smtp_sender
    message["To"] = recipient
    message["Subject"] = subject
    message.set_content(body)
    context = ssl.create_default_context()
    if settings.smtp_port == 465:
        client = smtplib.SMTP_SSL(settings.smtp_host, settings.smtp_port, timeout=10, context=context)
    else:
        client = smtplib.SMTP(settings.smtp_host, settings.smtp_port, timeout=10)
    with client:
        if settings.smtp_port != 465:
            client.starttls(context=context)
            client.ehlo()
        client.login(settings.smtp_user, settings.smtp_password)
        client.send_message(message, from_addr=settings.smtp_sender, to_addrs=[recipient])


def send_code(engine: Engine, settings: Settings, email: str, purpose: Purpose):
    if not settings.smtp_host:
        raise HTTPException(409, "이메일 인증이 설정되지 않았습니다.")
    if not re.fullmatch(r"[a-z0-9_+.%'-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+", email):
        raise HTTPException(422, "이메일 주소를 확인하세요.")
    key = _recipient(email)
    code = f"{secrets.randbelow(100_000_000):08d}"
    with Session(engine) as db:
        # Serialize only reservations, never network I/O. Expired records age out on the next send.
        db.execute(text("SELECT pg_advisory_xact_lock(719255102)"))
        now = datetime.now(UTC)
        db.execute(delete(MailChallenge).where(MailChallenge.sent_at <= now - LIFETIME))
        record = db.get(MailChallenge, key, with_for_update=True)
        if record and now - record.sent_at < timedelta(minutes=1):
            raise HTTPException(429, "인증번호 요청 후 1분 뒤에 다시 시도하세요.")
        # Capture the original lifetime and both budgets before reserving a resend.
        previous = None
        if record is None:
            record = MailChallenge(recipient=key, window_start=now, sent_count=0)
            db.add(record)
        else:
            previous = (
                record.purpose, record.code_digest, record.sent_at,
                record.window_start, record.sent_count, record.failures,
            )
        if now - record.window_start >= LIFETIME:
            record.window_start, record.sent_count = now, 0
        with db.no_autoflush:
            total = db.scalar(select(func.sum(MailChallenge.sent_count))) or 0
            account = db.scalar(select(Account).where(Account.email == email))
        if record.sent_count >= 5 or total >= 500:
            raise HTTPException(429, "요청이 많습니다. 잠시 후 다시 시도하세요.")
        allowed = (purpose == "signup" and not account) or (
            account is not None and (purpose == "verify" or (purpose == "reset" and account.email_verified))
        )
        record.sent_count += 1
        record.failures = 0
        record.sent_at = now
        record.purpose = purpose
        digest = _digest(settings, email, purpose, code, account) if allowed else ""
        record.code_digest = digest
        db.commit()
    label = {"signup": "회원가입", "reset": "비밀번호 재설정", "verify": "이메일 확인"}[purpose]
    if allowed:
        body = f"{label} 인증번호는 {code}입니다. 10분 안에 입력하세요."
    elif purpose == "signup":
        body = "이미 가입한 이메일입니다. 로그인 화면에서 비밀번호를 재설정할 수 있습니다."
    else:
        body = "이 주소로 복구할 수 있는 인증된 계정이 없습니다. 가입 시 저장한 복구 코드를 사용하세요."
    try:
        deliver(settings, email, f"[{SITE_NAME}] {label}", body + "\n\n직접 요청하지 않았다면 이 메일을 무시하세요.")
    except (OSError, ValueError, smtplib.SMTPException):
        with Session(engine) as db:
            # Never roll back a later reservation or revive a code after successful use.
            current = db.get(MailChallenge, key, with_for_update=True)
            if current and current.sent_at == now and current.purpose == purpose and current.code_digest == digest:
                if previous is None:
                    db.delete(current)
                else:
                    (
                        current.purpose, current.code_digest, current.sent_at,
                        current.window_start, current.sent_count, current.failures,
                    ) = previous
                db.commit()
        raise HTTPException(503, "메일을 보내지 못했습니다. 잠시 후 다시 시도하세요.") from None


def consume_code(db: Session, settings: Settings, email: str, purpose: Purpose, code: str, account: Account | None = None):
    record = db.get(MailChallenge, _recipient(email), with_for_update=True)
    if (not settings.smtp_host or not record or not record.code_digest or record.purpose != purpose
            or record.sent_at + LIFETIME <= datetime.now(UTC) or record.failures >= ATTEMPTS):
        raise HTTPException(400, INVALID)
    if not hmac.compare_digest(record.code_digest, _digest(settings, email, purpose, code.strip(), account)):
        record.failures += 1
        db.commit()
        raise HTTPException(400, INVALID)
    # Keep the send budget. Consume the code in the caller's account transaction.
    record.code_digest = ""
