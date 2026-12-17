"""Real PostgreSQL transactions, including parallel browser callbacks, with an in-memory payment processor."""

import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from threading import Barrier, Event

import pytest
from edt_api import subscription_ledger as ledger
from edt_api.recovery import _freeze_restored_billing, backup, restore
from edt_api.settings import Settings
from edt_api.workspace_models import Account, Workspace
from edt_api.workspaces import provision
from fastapi import HTTPException
from sqlalchemy import create_engine, delete, select, text
from sqlalchemy.orm import sessionmaker

JAN31 = datetime(2027, 1, 30, 17, tzinfo=UTC)  # Jan 31 02:00 in Seoul
TERMS = ledger.PlanTerms(name="테스트 요금제", monthly_krw=101, storage_bytes=1024, monthly_runs=5)


class LocalGateway:
    provider_context = "test:local-merchant"

    def __init__(self):
        self.issues = []
        self.posts = []
        self.lookups = []
        self.paid = {}
        self.outcome = "paid"

    def issue(self, auth_key, customer_key, idempotency_key):
        self.issues.append(idempotency_key)
        if self.outcome == "issue_declined":
            raise ledger.BillingDeclined()
        return "encrypted-test-instrument"

    def charge(self, billing_ref, customer_key, order_id, order_name, amount_krw, idempotency_key):
        assert billing_ref == "encrypted-test-instrument" and idempotency_key == order_id
        self.posts.append((order_id, amount_krw))
        if self.outcome == "declined":
            raise ledger.BillingDeclined()
        if self.outcome == "unknown":
            raise ledger.BillingUncertain()
        receipt = self.paid.setdefault(
            order_id, ledger.VerifiedPayment("payment-key-" + order_id, approved_at=JAN31)
        )
        if self.outcome == "dropped_after_capture":
            raise ledger.BillingUncertain()
        if self.outcome == "worker_crashed":
            raise RuntimeError("local test simulates a worker crash after capture")
        return receipt

    def lookup(self, order_id, amount_krw):
        self.lookups.append(order_id)
        return self.paid.get(order_id)


@pytest.fixture(scope="module")
def registry(database_url):
    engine = create_engine(database_url)
    try:
        yield sessionmaker(engine)
    finally:
        engine.dispose()


@pytest.fixture
def account(registry):
    workspace_id, owner_id = uuid.uuid4(), uuid.uuid4()
    gateway = LocalGateway()
    with registry.begin() as db:
        db.add(Workspace(id=workspace_id, name="테스트 조직"))
    with registry() as db:
        consent = ledger.prepare(
            db, workspace_id, owner_id, TERMS, JAN31, provider_context=gateway.provider_context
        )
    try:
        yield workspace_id, owner_id, consent, gateway
    finally:
        with registry.begin() as db:
            db.execute(delete(Workspace).where(Workspace.id == workspace_id))


def confirm(db, account, now=JAN31):
    workspace, owner, consent, gateway = account
    return ledger.activate(
        db,
        workspace,
        owner,
        consent.id,
        consent.customer_key,
        "ephemeral-auth",
        gateway,
        now,
        provider_context=gateway.provider_context,
    )


def test_parallel_callbacks_and_korean_month_end(registry, account):
    workspace, _, _, gateway = account
    barrier = Barrier(4)

    def callback(_):
        with registry() as db:
            barrier.wait(timeout=10)
            return confirm(db, account)

    with ThreadPoolExecutor(4) as pool:
        assert all(v.state == "active" for v in pool.map(callback, range(4)))
    assert len(gateway.posts) == len(gateway.issues) == 1
    with registry() as db:
        view = ledger.read(db, workspace, JAN31)
        assert len(view.invoices) == 1
        assert view.invoices[0].payment_mode == "test"
        feb28 = datetime(2027, 2, 27, 17, tzinfo=UTC)
        assert view.paid_through == feb28
        assert not ledger.process_due(db, gateway, feb28 - timedelta(seconds=1))
        assert ledger.process_due(db, gateway, feb28)
        march31 = datetime(2027, 3, 30, 17, tzinfo=UTC)
        assert ledger.read(db, workspace, feb28).paid_through == march31
        view = confirm(db, account, march31)
        assert len(view.invoices) == len(gateway.posts) == 2
        assert all(i.amount_krw == TERMS.monthly_krw and i.status == "paid" for i in view.invoices)
        db.execute(text("SET LOCAL search_path TO pg_catalog"))
        assert ledger.entitlements(db, workspace, feb28, provider_context=gateway.provider_context) == TERMS
        db.info.update(workspace_id=workspace, billing_mode="off")
        assert ledger.workspace_entitlements(db, feb28) is None
        db.info.update(billing_mode="test", billing_provider_context=gateway.provider_context)
        assert ledger.workspace_entitlements(db, feb28) == TERMS
        db.info.update(billing_mode="live", billing_provider_context="live:new-merchant")
        assert ledger.workspace_entitlements(db, feb28) is None


def test_cancel_resume_and_expire_without_charging(registry, account):
    workspace, _, _, gateway = account
    with registry() as db:
        end = confirm(db, account).paid_through
        view = ledger.change_renewal(db, workspace, False, JAN31)
        assert view.can_resume and view.state == "canceling"
        db.info["billing_action_context"] = None
        assert not ledger.read(db, workspace, JAN31).can_resume
        db.info["billing_action_context"] = gateway.provider_context
        assert ledger.entitlements(db, workspace, end - timedelta(seconds=1)) == TERMS
        with pytest.raises(HTTPException):
            ledger.change_renewal(db, workspace, True, JAN31, provider_context="live:different")
        db.rollback()
        assert (
            ledger.change_renewal(db, workspace, True, JAN31, provider_context=gateway.provider_context).state
            == "active"
        )
        ledger.change_renewal(db, workspace, False, JAN31)
        assert ledger.entitlements(db, workspace, end) is None
        assert ledger.process_due(db, gateway, end)
        assert ledger.read(db, workspace, end).state == "ended"
        assert db.get(ledger.Subscription, workspace).billing_ref is None
        assert len(gateway.posts) == 1


def test_worker_skips_locked_renewal_and_cancellation_stops_following_cycle(registry, account, monkeypatch):
    workspace, _, _, gateway = account
    with registry() as db:
        end = confirm(db, account).paid_through
    started, release = Event(), Event()
    charge = gateway.charge

    def blocked_charge(*args):
        started.set()
        assert release.wait(timeout=8)
        return charge(*args)

    def renew():
        with registry() as db:
            return ledger.process_due(db, gateway, end)

    def cancel():
        with registry() as db:
            return ledger.change_renewal(db, workspace, False, end)

    monkeypatch.setattr(gateway, "charge", blocked_charge)
    with ThreadPoolExecutor(2) as pool:
        renewal = pool.submit(renew)
        try:
            assert started.wait(timeout=8)
            assert not renew()  # another scheduler can immediately move on
            cancellation = pool.submit(cancel)
        finally:
            release.set()
        assert renewal.result() and cancellation.result().state == "canceling"
    with registry() as db:
        paid_through = ledger.read(db, workspace, end).paid_through
        assert ledger.process_due(db, gateway, paid_through)
        assert ledger.read(db, workspace, paid_through).state == "ended"
    assert len(gateway.posts) == 2


@pytest.mark.parametrize("outcome", ["dropped_after_capture", "worker_crashed"])
def test_approval_reconciles_after_timeout_or_worker_death(registry, account, outcome):
    workspace, _, _, gateway = account
    gateway.outcome = outcome
    with registry() as db:
        if outcome == "worker_crashed":
            with pytest.raises(RuntimeError, match="worker crash"):
                confirm(db, account)
        else:
            assert confirm(db, account).invoices[0].status == "uncertain"
    with registry() as db:
        assert ledger.entitlements(db, workspace, JAN31) is None
        assert ledger.process_due(db, gateway, JAN31 + timedelta(minutes=6))
        view = ledger.read(db, workspace, JAN31 + timedelta(minutes=6))
        assert view.invoices[0].status == "paid" and len(gateway.posts) == 1
        assert view.invoices[0].paid_at == JAN31
        public_data = view.model_dump_json()
        assert all(
            k not in public_data for k in ("payment-key-", "ephemeral-auth", "encrypted-test-instrument")
        )
        assert len(db.scalar(select(ledger.ChargeAttempt.receipt_digest))) == 64


def test_decline_needs_explicit_retry_and_never_backbills(registry, account):
    workspace, _, _, gateway = account
    gateway.outcome = "declined"
    with registry() as db:
        view = confirm(db, account)
        assert view.state == "past_due" and view.can_retry
        assert confirm(db, account).invoices[0].status == "declined" and len(gateway.posts) == 1
        assert not ledger.process_due(db, gateway, JAN31 + timedelta(days=2))
        gateway.outcome = "paid"
        late = JAN31 + timedelta(days=93)
        view = ledger.retry(db, workspace, gateway, late)
        assert len(view.invoices) == 1 and len({order for order, _ in gateway.posts}) == 2
        assert view.invoices[0].period_start == late
        later = late + timedelta(days=110)
        assert ledger.process_due(db, gateway, later)
        assert not ledger.process_due(db, gateway, later)
        assert len(ledger.read(db, workspace, later).invoices) == 2


def test_checking_an_uncertain_payment_only_looks_up_the_displayed_order(registry, account):
    workspace, _, _, gateway = account
    gateway.outcome = "unknown"
    with registry() as db:
        order = confirm(db, account).invoices[0].order_id
        scheduled = db.get(ledger.Subscription, workspace).next_action_at
        # A missing response from the provider must not turn a status check into a charge.
        gateway.outcome = "paid"
        checking = JAN31 + timedelta(minutes=1)
        view = ledger.verify_payment(db, workspace, order, gateway, checking)
        assert view.invoices[0].status == "uncertain"
        assert db.get(ledger.Subscription, workspace).next_action_at == scheduled
        assert gateway.lookups == [order] and gateway.posts == [(order, TERMS.monthly_krw)]
        assert ledger.entitlements(db, workspace, checking) is None
        gateway.paid[order] = ledger.VerifiedPayment("approved-order", approved_at=JAN31)
        approved = ledger.verify_payment(db, workspace, order, gateway, checking)
        assert approved.state == "active" and approved.invoices[0].paid_at == JAN31
        assert ledger.entitlements(db, workspace, checking) == TERMS
        assert ledger.verify_payment(db, workspace, order, gateway, checking) == approved
        assert len(gateway.posts) == 1 and gateway.lookups == [order, order]


def test_stale_tabs_cannot_retry_a_later_order_or_cancel_a_new_agreement(registry, account):
    workspace, _, consent, gateway = account
    gateway.outcome = "declined"
    with registry() as db:
        order = confirm(db, account).invoices[0].order_id
        declined = ledger.retry(db, workspace, gateway, JAN31, expected_order=order)
        new_order = declined.invoices[0].order_id
        assert new_order != order
        for stale_request in (
            lambda: ledger.retry(db, workspace, gateway, JAN31, expected_order=order),
            lambda: ledger.verify_payment(db, workspace, order, gateway, JAN31),
            lambda: ledger.change_renewal(db, workspace, False, JAN31, expected_target=str(consent.id)),
            lambda: ledger.change_renewal(db, workspace, False, JAN31, expected_target=order),
        ):
            with pytest.raises(HTTPException) as exc:
                stale_request()
            assert exc.value.status_code == 409
            db.rollback()
        assert len(gateway.posts) == 2 and not gateway.lookups
        assert ledger.read(db, workspace, JAN31) == declined
        canceled = ledger.change_renewal(db, workspace, False, JAN31, expected_target=new_order)
        assert canceled.state == "ended"


def test_unknown_payment_never_resubmitted_after_retention_and_cancel_stops_new_debits(registry, account):
    workspace, _, _, gateway = account
    gateway.outcome = "unknown"
    with registry() as db:
        view = confirm(db, account)
        order = view.invoices[0].order_id
        assert (
            ledger.retry(db, workspace, gateway, JAN31 + timedelta(minutes=2)).invoices[0].order_id == order
        )
        assert len(gateway.posts) == 2 and gateway.posts[0] == gateway.posts[1]
        before = tuple(gateway.posts)
        assert ledger.process_due(db, gateway, JAN31 + timedelta(days=16))
        assert tuple(gateway.posts) == before and ledger.read(db, workspace, JAN31).state == "past_due"
        ledger.change_renewal(db, workspace, False, JAN31 + timedelta(days=16))
        assert ledger.process_due(db, gateway, JAN31 + timedelta(days=16))
        assert ledger.read(db, workspace, JAN31 + timedelta(days=16)).state == "ended"
        assert tuple(gateway.posts) == before and len(gateway.lookups) == 3


def test_consent_terms_owner_expiry_and_gateway_binding(registry, account):
    workspace, owner, consent, gateway = account
    with registry() as db:
        for bad_owner, bad_customer, when, context in (
            (uuid.uuid4(), consent.customer_key, JAN31, gateway.provider_context),
            (owner, "different", JAN31, gateway.provider_context),
            (owner, consent.customer_key, consent.expires_at, gateway.provider_context),
            (owner, consent.customer_key, JAN31, "live:other-merchant"),
        ):
            with pytest.raises(HTTPException) as exc:
                ledger.activate(
                    db,
                    workspace,
                    bad_owner,
                    consent.id,
                    bad_customer,
                    "auth",
                    gateway,
                    when,
                    provider_context=context,
                )
            assert exc.value.status_code == 409
            db.rollback()
        assert not gateway.issues and not gateway.posts
        gateway.outcome = "issue_declined"
        with pytest.raises(HTTPException):
            confirm(db, account)
        next_consent = ledger.prepare(
            db, workspace, owner, TERMS, JAN31, provider_context=gateway.provider_context
        )
        assert next_consent.id != consent.id
        new_terms = TERMS.model_copy(update={"monthly_krw": 303})
        replacement = ledger.prepare(
            db, workspace, owner, new_terms, JAN31, provider_context=gateway.provider_context
        )
        assert replacement.id != next_consent.id
        assert replacement.terms.monthly_krw == 303
        with pytest.raises(HTTPException):
            confirm(db, account)
        assert gateway.posts == []


@pytest.mark.parametrize("outcome", ["paid", "unknown"])
def test_restored_snapshot_clears_authority_and_preserves_auditable_state(registry, account, outcome):
    workspace, _, _, gateway = account
    gateway.outcome = outcome
    future = datetime.now(UTC) + timedelta(days=1)
    with registry() as db:
        _, owner, _, _ = account
        # Establish a valid new consent relative to the current real database clock.
        ledger.change_renewal(db, workspace, False, JAN31)
        current = ledger.prepare(
            db, workspace, owner, TERMS, future, provider_context=gateway.provider_context
        )
        replacement = workspace, owner, current, gateway
        initial = confirm(db, replacement, future)
        posts = list(gateway.posts)
        _freeze_restored_billing(db.connection().connection.driver_connection)
        db.commit()
        frozen = ledger.read(db, workspace, future)
        assert not frozen.can_retry and not frozen.can_resume and frozen.cancel_at_period_end
        assert db.get(ledger.Subscription, workspace).billing_ref is None
        assert frozen.state == ("canceling" if outcome == "paid" else "past_due")
        assert confirm(db, replacement, future).state == frozen.state
        assert not ledger.process_due(db, gateway, future + timedelta(days=55))
        assert ledger.entitlements(db, workspace, future) == (TERMS if outcome == "paid" else None)
        for action in (
            lambda: ledger.retry(db, workspace, gateway, future),
            lambda: ledger.change_renewal(
                db, workspace, True, future, provider_context=gateway.provider_context
            ),
        ):
            with pytest.raises(HTTPException):
                action()
            db.rollback()
        assert initial.invoices[0].order_id == frozen.invoices[0].order_id
        assert gateway.posts == posts


def test_backup_restore_never_replays_a_saved_mandate(registry, tmp_path):
    source_engine = registry.kw["bind"]
    catalog = tmp_path / "source" / "catalog"
    catalog.mkdir(parents=True)
    (catalog / "catalog.json").write_text('{"entries":[]}', encoding="utf-8")
    source = Settings(
        database_url=source_engine.url.render_as_string(hide_password=False),
        storage_dir=tmp_path / "source" / "storage",
        prop_catalog_dir=catalog,
    )
    target_name = "gp_test_ledger_restore_" + uuid.uuid4().hex
    target_engine = create_engine(source_engine.url.set(database=target_name))
    gateway = LocalGateway()
    clock = datetime.now(UTC)
    with registry.begin() as db:
        user = Account(email="backup@example.test", password_hash="test-fixture-only")
        db.add(user)
        db.flush()
        owner = user.id
        workspace = provision(db, owner, "구독 복원 테스트").id
    try:
        with registry() as db:
            consent = ledger.prepare(
                db, workspace, owner, TERMS, clock, provider_context=gateway.provider_context
            )
            original = confirm(db, (workspace, owner, consent, gateway), clock)
        archive = tmp_path / "archive"
        files = backup(source, archive)
        # The live owner cancels after the snapshot. A restored copy lacks that information.
        with registry() as db:
            ledger.change_renewal(db, workspace, False, clock)
        assert restore(source, archive, target_name, tmp_path / "restored") == files
        with sessionmaker(target_engine)() as db:
            frozen = ledger.read(db, workspace, clock)
            assert (
                frozen.state == "canceling" and not frozen.can_resume and frozen.invoices == original.invoices
            )
            assert ledger.entitlements(db, workspace, clock) == TERMS
            assert not ledger.process_due(db, gateway, original.paid_through)
            assert ledger.entitlements(db, workspace, original.paid_through) is None
            assert db.get(ledger.Subscription, workspace).billing_ref is None
            assert len(gateway.posts) == 1
    finally:
        target_engine.dispose()
        with source_engine.connect().execution_options(isolation_level="AUTOCOMMIT") as conn:
            conn.execute(text(f'DROP DATABASE IF EXISTS "{target_name}" WITH (FORCE)'))
        with registry.begin() as db:
            db.execute(delete(Workspace).where(Workspace.id == workspace))


@pytest.mark.parametrize("resolution", ["paid", "paid_expired", "void", "unknown"])
def test_operator_restored_order_resolution_is_scoped_and_lookup_only(registry, account, resolution):
    workspace, owner, _, gateway = account
    gateway.outcome = "unknown"
    with registry() as db:
        initial = confirm(db, account).invoices[0]
        order = initial.order_id
        _freeze_restored_billing(db.connection().connection.driver_connection)
        db.commit()
        lookup_count = len(gateway.lookups)
        wrong = LocalGateway()
        wrong.provider_context = "live:other-merchant"
        with pytest.raises(ValueError):
            ledger.reconcile_restored(db, order, wrong)
        db.rollback()
        assert not wrong.lookups and not wrong.posts
        with pytest.raises(ValueError):
            ledger.reconcile_restored(db, "gp_unknownorder", gateway)
        db.rollback()
        assert ledger.reconcile_restored(db, order, gateway, now=JAN31) == "uncertain"
        when = JAN31 + timedelta(days=55 if resolution == "paid_expired" else 3)
        if resolution.startswith("paid"):
            gateway.paid[order] = ledger.VerifiedPayment("verified-only", approved_at=JAN31)
            assert ledger.reconcile_restored(db, order, gateway, now=when) == "paid"
            view = ledger.read(db, workspace, when)
            assert view.paid_through == initial.period_end
            assert view.state == ("canceling" if resolution == "paid" else "ended")
            assert not view.can_resume
        elif resolution == "void":
            assert (
                ledger.reconcile_restored(db, order, gateway, confirmed_no_payment=True, now=when) == "void"
            )
            assert ledger.read(db, workspace, when).state == "ended"
            assert ledger.prepare(
                db, workspace, owner, TERMS, when, provider_context=gateway.provider_context
            )
        else:

            def timeout(order_id, amount_krw):
                gateway.lookups.append(order_id)
                raise ledger.BillingUncertain()

            gateway.lookup = timeout
            assert (
                ledger.reconcile_restored(db, order, gateway, confirmed_no_payment=True, now=when)
                == "uncertain"
            )
            assert ledger.read(db, workspace, when).state == "past_due"
        assert len(gateway.posts) == 1 and len(gateway.lookups) == lookup_count + 2
