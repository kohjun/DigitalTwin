"""Process due workspace subscriptions independently of long-running simulations."""

import argparse
import logging
import signal
from threading import Event

from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from .settings import load_settings
from .subscription_ledger import process_due, reconcile_restored
from .toss_billing import get_billing_gateway

log = logging.getLogger(__name__)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    action = parser.add_mutually_exclusive_group()
    action.add_argument("--once", action="store_true", help="process at most one due subscription and exit")
    action.add_argument(
        "--reconcile-restored",
        metavar="ORDER_ID",
        help="look up one unresolved restored order without charging",
    )
    parser.add_argument(
        "--merchant-confirmed-no-payment",
        action="store_true",
        help="after independent merchant reconciliation, void a restored order only if the provider also returns not found",
    )
    args = parser.parse_args()
    if args.merchant_confirmed_no_payment and not args.reconcile_restored:
        parser.error("--merchant-confirmed-no-payment requires --reconcile-restored")
    settings = load_settings()
    gateway = get_billing_gateway(settings)
    if gateway is None:
        log.error("Billing worker requires a configured merchant and encryption key.")
        return 2
    engine = create_engine(settings.database_url, pool_pre_ping=True, hide_parameters=True)
    stopped = Event()
    for sig in (signal.SIGTERM, signal.SIGINT):
        signal.signal(sig, lambda *_: stopped.set())
    try:
        if args.reconcile_restored:
            try:
                with Session(engine) as db:
                    outcome = reconcile_restored(
                        db,
                        args.reconcile_restored,
                        gateway,
                        confirmed_no_payment=args.merchant_confirmed_no_payment,
                    )
            except (SQLAlchemyError, ValueError) as error:
                log.error("Restored order reconciliation unavailable (%s).", type(error).__name__)
                return 1
            print(f"Restored order: {outcome}")
            return 1 if outcome == "uncertain" else 0
        while not stopped.is_set():
            try:
                with Session(engine, expire_on_commit=False) as db:
                    processed = process_due(db, gateway)
            except (SQLAlchemyError, HTTPException) as error:
                # Database and gateway exceptions can contain bound payment parameters.
                log.error("Billing worker could not complete a cycle (%s).", type(error).__name__)
                if args.once:
                    return 1
                stopped.wait(30)
                continue
            if args.once:
                break
            if not processed:
                stopped.wait(30)
    except Exception as error:  # noqa: BLE001 - redact gateway payloads and terminate on unexpected errors
        log.error("Billing worker stopped unexpectedly (%s).", type(error).__name__)
        return 1
    finally:
        engine.dispose()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
