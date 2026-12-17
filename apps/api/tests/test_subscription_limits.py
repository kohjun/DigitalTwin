"""A paid period changes the actual team's upload and simulation admission limits."""

import uuid
from datetime import UTC, datetime, timedelta

from cryptography.fernet import Fernet
from edt_api.design_examples import public_model
from edt_api.main import create_app
from edt_api.settings import Settings
from edt_api.subscription_ledger import Subscription, VerifiedPayment
from edt_api.toss_billing import provider_context
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from apps.worker.tests.test_simulation_flow import add, new_layout, place


class ApprovedCard:
    def __init__(self, context):
        self.provider_context = context

    def issue(self, auth_key, customer_key, idempotency_key):
        return "local-card-reference"

    def charge(self, billing_ref, customer_key, order_id, order_name, amount_krw, idempotency_key):
        return VerifiedPayment("local-receipt")


def test_paid_limits_follow_coverage_without_removing_saved_work(workspace_app, tmp_path):
    _, config = workspace_app
    model = public_model()
    size = len(model)
    settings = Settings(database_url=config.get_main_option("sqlalchemy.url"), storage_dir=tmp_path,
        workspace_required=True, billing_mode="test", billing_plan_name="검수용", billing_monthly_krw=1000,
        billing_storage_bytes=3 * size, billing_monthly_runs=4, billing_free_storage_bytes=1, billing_free_monthly_runs=0,
        toss_client_key="test_ck_fixture", toss_secret_key="test_sk_fixture", billing_encryption_key=Fernet.generate_key().decode())
    app = create_app(settings)
    app.state.billing_gateway = ApprovedCard(provider_context(settings))
    try:
        with TestClient(app, headers={"Origin": "http://localhost:4310"}) as owner, TestClient(app) as other:
            def register(client, name):
                return client.post("/v1/account/register", json={"workspace_name": name, "email": name+"@example.test",
                                   "password": "allowance-test-only"}).raise_for_status().json()["active"]

            workspace = register(owner, "paid-team")
            register(other, "free-team")
            _, layout = new_layout(owner, participants=3)
            place(owner, layout, [add("booth", "booth", [8, 4])])
            venue = owner.get("/v1/layouts/" + layout).raise_for_status().json()["venue_id"]
            base = f"/v1/account/workspaces/{workspace}"
            storage, sims = "/v1/workspace/storage", "/v1/workspace/simulation-usage"

            def upload():
                return owner.post(f"/v1/venues/{venue}/assets", data={"kind": "prop_glb"},
                                  files={"file": ("table.glb", model, "model/gltf-binary")})

            def simulate(count):
                return owner.post("/v1/simulation-batches", json={"layout_id": layout, "run_count": count})

            assert owner.get(storage).json()["plan_limit_bytes"] == 1 and upload().status_code == 413
            assert owner.get(sims).json()["plan_limit"] == 0
            assert "0회" in simulate(1).json()["detail"]

            terms = owner.get("/v1/billing/offer").json()["offer"]
            consent = owner.post(base + "/subscription/checkout", json={"terms": terms, "consent": True}).raise_for_status().json()
            owner.post(base + "/subscription/confirm", json={"checkout_id": consent["checkout_id"],
                       "customer_key": consent["customer_key"], "auth_key": "local-auth"}).raise_for_status()
            owner.put(base + "/upload-budget", json={"previous_bytes": None, "limit_bytes": size}).raise_for_status()
            owner.put(base + "/simulation-budget", json={"previous_runs": None, "limit_runs": 2}).raise_for_status()
            info = owner.get(storage).json()
            assert (info["plan_limit_bytes"], info["limit_bytes"]) == (size*3, size)
            info = owner.get(sims).json()
            assert (info["plan_limit"], info["remaining"]) == (4, 2)
            assert other.get(storage).json()["limit_bytes"] == 1 and other.get(sims).json()["remaining"] == 0

            owner.post(base + "/subscription/renewal", json={"enabled": False}).raise_for_status()
            asset = upload().raise_for_status().json()["id"]
            assert upload().status_code == 413 and "2회" in simulate(3).json()["detail"]
            batch = simulate(2).raise_for_status().json()
            assert owner.get(sims).json()["reserved"] == 2
            with Session(app.state.engine) as db:
                sub = db.get(Subscription, uuid.UUID(workspace))
                sub.paid_from = datetime.now(UTC) - timedelta(days=32)
                sub.paid_through = datetime.now(UTC) - timedelta(seconds=1)
                db.commit()
            info = owner.get(storage).json()
            assert (info["limit_bytes"], info["source_bytes"]) == (1, size)
            assert owner.get(sims).json()["remaining"] == 0
            assert owner.get(sims, params={"previous_month": True}).json()["plan_limit"] is None
            assert upload().status_code == 413
            assert owner.get(f"/v1/assets/{asset}/content").content == model
            assert owner.get("/v1/simulation-batches/" + batch["id"]).raise_for_status().json()["id"] == batch["id"]
    finally:
        app.state.engine.dispose()
