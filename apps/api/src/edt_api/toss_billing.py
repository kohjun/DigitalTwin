"""Toss card billing. Only encrypted, customer-bound references leave the adapter."""

import base64
import hashlib
import json
import re
from contextlib import nullcontext
from datetime import datetime
from urllib.parse import parse_qsl, quote, urlencode, urlsplit

import httpx
from cryptography.fernet import Fernet, InvalidToken
from pydantic import ValidationError

from .settings import Settings
from .subscription_ledger import BillingDeclined, BillingUncertain, PlanTerms, VerifiedPayment

API_ORIGIN = "https://api.tosspayments.com"
UNCERTAIN = "결제사에서 거래 결과를 확인하고 있습니다."
DECLINED = "결제사가 요청을 거절했습니다. 결제 수단을 확인하세요."
_CARD_DECLINES = {
    (400, "INVALID_REJECT_CARD"),
    (400, "INVALID_STOPPED_CARD"),
    (403, "REJECT_CARD_COMPANY"),
    (403, "REJECT_CARD_PAYMENT"),
}


def configured_terms(settings: Settings) -> PlanTerms | None:
    storage, runs = settings.billing_storage_bytes, settings.billing_monthly_runs
    free_storage, free_runs = settings.billing_free_storage_bytes, settings.billing_free_monthly_runs
    if None in (storage, runs, free_storage, free_runs) or not settings.billing_monthly_krw:
        return None
    if (
        storage < free_storage
        or runs < free_runs
        or (storage, runs) == (free_storage, free_runs)
        or settings.billing_monthly_krw < 100
        or (
            settings.workspace_upload_limit_bytes is not None
            and storage > settings.workspace_upload_limit_bytes
        )
        or (settings.workspace_monthly_run_limit is not None and runs > settings.workspace_monthly_run_limit)
    ):
        return None
    try:
        return PlanTerms(
            name=settings.billing_plan_name.strip(),
            monthly_krw=settings.billing_monthly_krw,
            storage_bytes=storage,
            monthly_runs=runs,
        )
    except ValidationError:
        return None


def provider_context(settings: Settings) -> str | None:
    mode = settings.billing_mode
    if mode not in ("test", "live") or not re.fullmatch(
        mode + r"_ck_[A-Za-z0-9_-]+", settings.toss_client_key
    ):
        return None
    return mode + ":" + hashlib.sha256(settings.toss_client_key.encode()).hexdigest()


def get_billing_gateway(settings: Settings, *, transport: httpx.BaseTransport | None = None):
    mode = settings.billing_mode
    context = provider_context(settings)
    if context is None or not re.fullmatch(mode + r"_sk_[A-Za-z0-9_-]+", settings.toss_secret_key):
        return None
    if mode == "live" and (
        not settings.secure_cookie
        or not settings.web_origins
        or any(urlsplit(origin).scheme != "https" for origin in settings.web_origins)
    ):
        return None
    try:
        cipher = Fernet(settings.billing_encryption_key)
    except (ValueError, TypeError):
        return None
    return TossBilling(context, settings.toss_secret_key, cipher, transport)


def _opaque(value, maximum: int) -> bool:
    return (
        isinstance(value, str) and 0 < len(value) <= maximum and value.isprintable() and not value.isspace()
    )


class TossBilling:
    def __init__(self, context: str, secret_key: str, cipher: Fernet, transport: httpx.BaseTransport | None):
        self.provider_context = context
        self._authorization = "Basic " + base64.b64encode((secret_key + ":").encode()).decode("ascii")
        self._cipher = cipher
        self._transport = transport

    def _request(self, path: str, *, payload=None, idem: str | None = None, lookup=False):
        headers = {"Authorization": self._authorization, "Accept": "application/json"}
        if idem is not None:
            if not re.fullmatch(r"[A-Za-z0-9_:=.-]{1,300}", idem):
                raise BillingUncertain(UNCERTAIN)
            headers["Idempotency-Key"] = idem
        # HTTPX Client logs its entire request URL, which includes the private billing key.
        # Its synchronous transport provides TLS verification without that URL log or redirects.
        request = httpx.Request(
            "GET" if lookup else "POST",
            API_ORIGIN + path,
            headers=headers,
            json=payload,
            extensions={"timeout": httpx.Timeout(65, connect=5, pool=5).as_dict()},
        )
        transport_context = (
            nullcontext(self._transport)
            if self._transport is not None
            else httpx.HTTPTransport(trust_env=False, retries=0)
        )
        try:
            with transport_context as transport:
                response = transport.handle_request(request)
                try:
                    response.read()
                    data = response.json()
                    status = response.status_code
                finally:
                    response.close()
        except (httpx.HTTPError, OSError, ValueError, RecursionError):
            raise BillingUncertain(UNCERTAIN) from None
        if not isinstance(data, dict):
            raise BillingUncertain(UNCERTAIN)
        if status == 200:
            return data
        code = data.get("code")
        if lookup and status == 404 and code == "NOT_FOUND_PAYMENT":
            return None
        if (
            path == "/v1/billing/authorizations/issue"
            and status == 400
            and code in ("NOT_MATCHES_CUSTOMER_KEY", "INVALID_BILL_KEY_REQUEST")
        ):
            raise BillingDeclined(DECLINED)
        if isinstance(code, str) and not lookup and (status, code) in _CARD_DECLINES:
            raise BillingDeclined(DECLINED)
        raise BillingUncertain(UNCERTAIN)

    def issue(self, auth_key: str, customer_key: str, idempotency_key: str) -> str:
        if not _opaque(auth_key, 300) or not re.fullmatch(r"[A-Za-z0-9_.=@-]{22,255}", customer_key):
            raise BillingDeclined(DECLINED)
        # Restarting the hosted form yields a different authKey for the same checkout.
        # Bind issuance retries to the same request body without exposing that authKey.
        issue_id = hashlib.sha256((idempotency_key + "\0" + auth_key).encode()).hexdigest()
        data = self._request(
            "/v1/billing/authorizations/issue",
            idem=issue_id,
            payload={"authKey": auth_key, "customerKey": customer_key},
        )
        key = data.get("billingKey")
        if (
            data.get("customerKey") != customer_key
            or data.get("method") not in ("카드", "CARD")
            or not _opaque(key, 200)
            or key in (".", "..")
        ):
            raise BillingUncertain(UNCERTAIN)
        sealed = json.dumps([self.provider_context, customer_key, key]).encode()
        return self._cipher.encrypt(sealed).decode("ascii")

    @staticmethod
    def _validate_order(order_id: str, amount_krw: int):
        if (
            not re.fullmatch(r"[A-Za-z0-9_=-]{6,64}", order_id)
            or type(amount_krw) is not int
            or amount_krw < 1
        ):
            raise BillingUncertain(UNCERTAIN)

    def _receipt_url(self, data: dict) -> str | None:
        if not self.provider_context.startswith("live:") or not isinstance(data.get("receipt"), dict):
            return None
        raw = data["receipt"].get("url")
        if not _opaque(raw, 2048) or "\\" in raw or any(c.isspace() for c in raw):
            return None
        try:
            url = urlsplit(raw)
            query = parse_qsl(url.query, strict_parsing=True, max_num_fields=2, keep_blank_values=True)
        except ValueError:
            return None
        params = dict(query)
        if (
            url.scheme != "https"
            or url.netloc != "dashboard.tosspayments.com"
            or url.path != "/sales-slip"
            or url.fragment
            or len(query) != len(params)
            or set(params) - {"transactionId", "ref"}
            or not re.fullmatch(r"[A-Za-z0-9_=-]{1,256}", params.get("transactionId", ""))
            or ("ref" in params and not re.fullmatch(r"[A-Za-z0-9_-]{1,32}", params["ref"]))
            or any(data["paymentKey"] in value for value in params.values())
        ):
            return None
        return "https://dashboard.tosspayments.com/sales-slip?" + urlencode(params)

    def _payment(
        self, data: dict, order_id: str, amount_krw: int, customer_key: str | None = None
    ) -> VerifiedPayment:
        if (
            data.get("orderId") != order_id
            or data.get("currency") != "KRW"
            or data.get("type") != "BILLING"
            or type(data.get("totalAmount")) is not int
            or data["totalAmount"] != amount_krw
            or type(data.get("balanceAmount")) is not int
            or data["balanceAmount"] != amount_krw
            or data.get("status") != "DONE"
            or not _opaque(data.get("paymentKey"), 200)
            or (customer_key is not None and data.get("customerKey", customer_key) != customer_key)
        ):
            raise BillingUncertain(UNCERTAIN)
        try:
            approved = datetime.fromisoformat(data.get("approvedAt"))
        except (ValueError, TypeError):
            approved = None
        return VerifiedPayment(
            payment_key=data["paymentKey"],
            receipt_url=self._receipt_url(data),
            approved_at=approved if approved and approved.tzinfo is not None else None,
        )

    def charge(
        self,
        billing_ref: str,
        customer_key: str,
        order_id: str,
        order_name: str,
        amount_krw: int,
        idempotency_key: str,
    ) -> VerifiedPayment:
        self._validate_order(order_id, amount_krw)
        try:
            client, customer, key = json.loads(self._cipher.decrypt(billing_ref))
        except (InvalidToken, ValueError, TypeError):
            raise BillingUncertain(UNCERTAIN) from None
        if (
            client != self.provider_context
            or customer != customer_key
            or not _opaque(key, 200)
            or key in (".", "..")
        ):
            raise BillingUncertain(UNCERTAIN)
        data = self._request(
            "/v1/billing/" + quote(key, safe=""),
            idem=idempotency_key,
            payload={
                "customerKey": customer_key,
                "orderId": order_id,
                "orderName": order_name,
                "amount": amount_krw,
            },
        )
        return self._payment(data, order_id, amount_krw, customer_key)

    def lookup(self, order_id: str, amount_krw: int) -> VerifiedPayment | None:
        self._validate_order(order_id, amount_krw)
        data = self._request("/v1/payments/orders/" + quote(order_id, safe=""), lookup=True)
        return self._payment(data, order_id, amount_krw) if data is not None else None
