import hashlib
import hmac
import json
import logging
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any
from urllib import request as urlrequest
from urllib.error import HTTPError, URLError

from fastapi import APIRouter, Depends, HTTPException, Request, status

from ..audit import log_audit
from ..db import get_db
from ..models import PlanChangeIn
from ..plans import DEFAULT_PLAN_ID, GRACE_PERIOD_DAYS, TRIAL_DAYS, plan_limits, plan_price, public_plans
from ..security import current_user, new_id, now_iso, require_roles

logger = logging.getLogger("uchpos.billing")

router = APIRouter(prefix="/api/billing", tags=["billing"])

PAYSTACK_API = "https://api.paystack.co"


def _period_end(now: datetime, billing_cycle: str) -> datetime:
    return now + timedelta(days=365 if billing_cycle == "annual" else 30)


async def resolve_tenant_id(db, user: dict[str, Any]) -> str:
    """Tenant identity comes from the authenticated user only, never from request input.

    A user record predating tenant IDs is adopted into the deployment's single
    legacy tenant on first use. That adoption only happens while no tenant owns a
    settings doc yet, so a shared multi-tenant database can never hand one store
    another store's tenant.
    """
    tenant_id = user.get("tenant_id") or ""
    if tenant_id:
        return tenant_id

    tenant_id = new_id()
    owned = await db.settings.count_documents({"tenant_id": {"$type": "string"}})
    if owned == 0:
        await db.settings.update_many(
            {"tenant_id": {"$exists": False}}, {"$set": {"tenant_id": tenant_id}}
        )
    await db.users.update_one({"_id": user["id"]}, {"$set": {"tenant_id": tenant_id}})
    user["tenant_id"] = tenant_id
    return tenant_id


async def _ensure_subscription(db, tenant_id: str, trial_days: int = TRIAL_DAYS) -> dict[str, Any]:
    existing = await db.subscriptions.find_one({"_id": tenant_id})
    if existing is not None:
        return existing
    now = datetime.now(timezone.utc)
    ts = now_iso()
    doc = {
        "_id": tenant_id,
        "tenant_id": tenant_id,
        "plan_id": DEFAULT_PLAN_ID,
        "status": "trialing",
        "billing_cycle": "monthly",
        "trial_ends_at": (now + timedelta(days=trial_days)).isoformat(timespec="milliseconds").replace("+00:00", "Z"),
        "current_period_start": None,
        "current_period_end": None,
        "grace_period_ends_at": None,
        "limits": plan_limits(DEFAULT_PLAN_ID),
        "provider": "manual",
        "last_payment_reference": None,
        "amount_paid": 0,
        "currency": "NGN",
        "created_at": ts,
        "updated_at": ts,
    }
    await db.subscriptions.insert_one(doc)
    return doc


async def _usage_counts(db, tenant_id: str) -> dict[str, int]:
    """Plan-limit usage for one tenant only — otherwise another store's staff count
    would consume this store's seats."""
    return {
        "branches": await db.settings.count_documents({"tenant_id": tenant_id}),
        # Tombstones keep their doc so receipts can name an author forever; a removed staff account
        # must hand its seat back, or a store could never replace the person it let go.
        "users": await db.users.count_documents({"tenant_id": tenant_id, "deleted": {"$ne": True}}),
    }


def _subscription_out(sub: dict[str, Any]) -> dict[str, Any]:
    out = {k: v for k, v in sub.items() if k != "_id"}
    out["limits"] = plan_limits(sub.get("plan_id") or DEFAULT_PLAN_ID)
    return out


@router.get("/plans")
async def get_plans(user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    db = get_db()
    tenant_id = await resolve_tenant_id(db, user)
    sub = await _ensure_subscription(db, tenant_id)
    return {
        "plans": public_plans(),
        "subscription": _subscription_out(sub),
        "usage": await _usage_counts(db, tenant_id),
        "server_time": now_iso(),
    }


@router.get("/subscription")
async def get_subscription(user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    db = get_db()
    tenant_id = await resolve_tenant_id(db, user)
    sub = await _ensure_subscription(db, tenant_id)
    return {
        "subscription": _subscription_out(sub),
        "usage": await _usage_counts(db, tenant_id),
        "server_time": now_iso(),
    }


@router.get("/transactions")
async def list_transactions(user: dict[str, Any] = Depends(require_roles("owner_admin"))) -> dict[str, Any]:
    db = get_db()
    tenant_id = await resolve_tenant_id(db, user)
    rows = []
    async for tx in db.billing_transactions.find({"tenant_id": tenant_id}).sort("created_at", -1):
        rows.append({k: v for k, v in tx.items() if k != "_id"})
    return {"transactions": rows}


@router.post("/change-plan")
async def change_plan(
    body: PlanChangeIn, user: dict[str, Any] = Depends(require_roles("owner_admin"))
) -> dict[str, Any]:
    """Switch plan without a payment (free plan or manual billing)."""
    db = get_db()
    tenant_id = await resolve_tenant_id(db, user)
    sub = await _ensure_subscription(db, tenant_id)
    if plan_price(body.plan_id, body.billing_cycle) > 0:
        raise HTTPException(status_code=400, detail="Paid plans require checkout — use the payment flow.")
    before = _subscription_out(sub)
    updates = {
        "plan_id": body.plan_id,
        "billing_cycle": body.billing_cycle,
        "provider": "manual",
        "status": "trialing" if body.plan_id == "trial" else "active",
        "updated_at": now_iso(),
    }
    await db.subscriptions.update_one({"_id": tenant_id}, {"$set": updates})
    updated = await db.subscriptions.find_one({"_id": tenant_id})
    await log_audit(db, user, "subscription_plan_changed", "subscription", tenant_id, before=before, after=_subscription_out(updated))
    return {"subscription": _subscription_out(updated), "usage": await _usage_counts(db, tenant_id)}


@router.post("/checkout")
async def checkout(
    body: PlanChangeIn, user: dict[str, Any] = Depends(require_roles("owner_admin"))
) -> dict[str, Any]:
    """Initialize a Paystack transaction for a paid plan."""
    from ..config import get_settings

    settings = get_settings()
    if not settings.paystack_secret_key:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Payment provider is not configured. Contact support to pay manually.",
        )
    price = plan_price(body.plan_id, body.billing_cycle)
    if price <= 0:
        raise HTTPException(status_code=400, detail="This plan is free — no checkout needed.")

    db = get_db()
    tenant_id = await resolve_tenant_id(db, user)
    await _ensure_subscription(db, tenant_id)
    store = await db.settings.find_one({"tenant_id": tenant_id}) or {}
    email = store.get("email") or f"{tenant_id[:8]}@uchpos.local"

    reference = f"uch-{tenant_id[:8]}-{uuid.uuid4().hex[:10]}"
    payload = json.dumps(
        {
            "email": email,
            "amount": price * 100,  # Paystack expects kobo
            "currency": "NGN",
            "reference": reference,
            "metadata": {
                "tenant_id": tenant_id,
                "plan_id": body.plan_id,
                "billing_cycle": body.billing_cycle,
            },
        }
    ).encode("utf-8")
    req = urlrequest.Request(
        f"{PAYSTACK_API}/transaction/initialize",
        data=payload,
        headers={
            "Authorization": f"Bearer {settings.paystack_secret_key}",
            "Content-Type": "application/json",
        },
        method="POST",
    )
    try:
        with urlrequest.urlopen(req, timeout=20) as resp:
            data = json.loads(resp.read().decode("utf-8"))
    except (HTTPError, URLError, TimeoutError) as exc:
        logger.exception("Paystack initialize failed")
        raise HTTPException(status_code=502, detail="Payment provider error") from exc
    if not data.get("status") or not (data.get("data") or {}).get("authorization_url"):
        raise HTTPException(status_code=502, detail="Payment provider could not initialize the transaction.")

    ts = now_iso()
    tx = {
        "_id": reference,
        "id": reference,
        "reference": reference,
        "tenant_id": tenant_id,
        "provider": "paystack",
        "status": "pending",
        "amount": price,
        "currency": "NGN",
        "plan_id": body.plan_id,
        "billing_cycle": body.billing_cycle,
        "created_at": ts,
        "updated_at": ts,
    }
    try:
        await db.billing_transactions.insert_one(tx)
    except Exception:  # noqa: BLE001 - reference collision: regenerate once
        reference = f"uch-{tenant_id[:8]}-{uuid.uuid4().hex[:10]}"
        tx["_id"] = tx["id"] = tx["reference"] = reference
        await db.billing_transactions.insert_one(tx)

    return {
        "authorization_url": data["data"]["authorization_url"],
        "reference": reference,
        "public_key": settings.paystack_public_key,
    }


async def _apply_paid_plan(db, tenant_id: str, plan_id: str, billing_cycle: str, reference: str, amount: float, currency: str) -> bool:
    """Activate a subscription after a verified payment. Returns False when already applied."""
    tx = await db.billing_transactions.find_one({"_id": reference})
    if tx is not None and tx.get("status") == "success":
        return False
    now = datetime.now(timezone.utc)
    period_end = _period_end(now, billing_cycle)
    updates = {
        "plan_id": plan_id,
        "billing_cycle": billing_cycle,
        "provider": "paystack",
        "status": "active",
        "current_period_start": now.isoformat(timespec="milliseconds").replace("+00:00", "Z"),
        "current_period_end": period_end.isoformat(timespec="milliseconds").replace("+00:00", "Z"),
        "grace_period_ends_at": (period_end + timedelta(days=GRACE_PERIOD_DAYS))
        .isoformat(timespec="milliseconds")
        .replace("+00:00", "Z"),
        "last_payment_reference": reference,
        "amount_paid": round(amount, 2),
        "currency": currency,
        "updated_at": now_iso(),
    }
    await db.subscriptions.update_one({"_id": tenant_id}, {"$set": updates})
    if tx is not None:
        await db.billing_transactions.update_one(
            {"_id": reference}, {"$set": {"status": "success", "updated_at": now_iso()}}
        )
    else:
        ts = now_iso()
        await db.billing_transactions.insert_one(
            {
                "_id": reference,
                "id": reference,
                "reference": reference,
                "tenant_id": tenant_id,
                "provider": "paystack",
                "status": "success",
                "amount": round(amount, 2),
                "currency": currency,
                "plan_id": plan_id,
                "billing_cycle": billing_cycle,
                "created_at": ts,
                "updated_at": ts,
            }
        )
    return True


@router.get("/verify/{reference}")
async def verify_payment(
    reference: str, user: dict[str, Any] = Depends(require_roles("owner_admin"))
) -> dict[str, Any]:
    """Server-side verification fallback for the inline checkout close callback."""
    from ..config import get_settings

    settings = get_settings()
    if not settings.paystack_secret_key:
        raise HTTPException(status_code=503, detail="Payment provider is not configured.")
    db = get_db()
    tenant_id = await resolve_tenant_id(db, user)
    # Checkout stamps our own row with the paying tenant before any money moves, so that row —
    # not what Paystack echoes back — decides whose payment this is. Asking the provider first
    # would spend a request on a reference this store never created.
    ours = await db.billing_transactions.find_one({"_id": reference})
    if ours is None:
        raise HTTPException(status_code=403, detail="That payment reference was not created by this store.")
    if (ours.get("tenant_id") or "") != tenant_id:
        raise HTTPException(status_code=403, detail="That payment belongs to another store.")
    req = urlrequest.Request(
        f"{PAYSTACK_API}/transaction/verify/{reference}",
        headers={"Authorization": f"Bearer {settings.paystack_secret_key}"},
        method="GET",
    )
    try:
        with urlrequest.urlopen(req, timeout=20) as resp:
            data = json.loads(resp.read().decode("utf-8"))
    except (HTTPError, URLError, TimeoutError) as exc:
        logger.exception("Paystack verify failed")
        raise HTTPException(status_code=502, detail="Payment provider error") from exc

    tx_data = data.get("data") or {}
    applied = False
    if data.get("status") and tx_data.get("status") == "success":
        metadata = tx_data.get("metadata") or {}
        # The reference came from the caller, so the tenant must too: trusting metadata
        # straight off the payment record would let one store credit another's plan.
        claimed = metadata.get("tenant_id") or ""
        if claimed and claimed != tenant_id:
            raise HTTPException(status_code=403, detail="That payment belongs to another store.")
        applied = await _apply_paid_plan(
            db,
            tenant_id,
            metadata.get("plan_id") or "pro",
            metadata.get("billing_cycle") or "monthly",
            reference,
            int(tx_data.get("amount") or 0) / 100,
            tx_data.get("currency") or "NGN",
        )
    sub = await db.subscriptions.find_one({"_id": tenant_id})
    return {
        "paid": bool(data.get("status") and tx_data.get("status") == "success"),
        "applied": applied,
        "subscription": _subscription_out(sub) if sub else None,
    }


@router.post("/webhook/paystack")
async def paystack_webhook(request: Request) -> dict[str, Any]:
    """Paystack charge.success webhook with HMAC-SHA512 signature verification.

    Idempotent: a payment reference can never be applied twice.
    """
    from ..config import get_settings

    settings = get_settings()
    if not settings.paystack_secret_key:
        raise HTTPException(status_code=503, detail="Payment provider is not configured.")
    raw_body = await request.body()
    signature = request.headers.get("x-paystack-signature", "")
    expected = hmac.new(settings.paystack_secret_key.encode("utf-8"), raw_body, hashlib.sha512).hexdigest()
    if not signature or not hmac.compare_digest(signature, expected):
        raise HTTPException(status_code=401, detail="Invalid webhook signature")

    try:
        payload = json.loads(raw_body.decode("utf-8"))
    except json.JSONDecodeError as exc:
        raise HTTPException(status_code=400, detail="Invalid webhook body") from exc

    if payload.get("event") != "charge.success":
        return {"status": "ignored", "event": payload.get("event")}

    data = payload.get("data") or {}
    reference = str(data.get("reference") or "")
    if not reference:
        raise HTTPException(status_code=400, detail="Missing transaction reference")

    metadata = data.get("metadata") or {}
    tenant_id = str(metadata.get("tenant_id") or "")
    plan_id = str(metadata.get("plan_id") or "")
    billing_cycle = str(metadata.get("billing_cycle") or "monthly")
    if not tenant_id or not plan_id:
        raise HTTPException(status_code=400, detail="Webhook metadata missing tenant or plan")

    db = get_db()
    ours = await db.billing_transactions.find_one({"_id": reference})
    if ours is not None and (ours.get("tenant_id") or "") != tenant_id:
        raise HTTPException(status_code=400, detail="Webhook tenant does not own that reference")
    applied = await _apply_paid_plan(
        db,
        tenant_id,
        plan_id,
        billing_cycle,
        reference,
        int(data.get("amount") or 0) / 100,
        str(data.get("currency") or "NGN"),
    )
    return {"status": "applied" if applied else "duplicate", "reference": reference}


@router.post("/cancel")
async def cancel_subscription(user: dict[str, Any] = Depends(require_roles("owner_admin"))) -> dict[str, Any]:
    db = get_db()
    tenant_id = await resolve_tenant_id(db, user)
    sub = await _ensure_subscription(db, tenant_id)
    before = _subscription_out(sub)
    await db.subscriptions.update_one(
        {"_id": tenant_id}, {"$set": {"status": "cancelled", "updated_at": now_iso()}}
    )
    updated = await db.subscriptions.find_one({"_id": tenant_id})
    await log_audit(db, user, "subscription_cancelled", "subscription", tenant_id, before=before, after=_subscription_out(updated))
    return {"subscription": _subscription_out(updated)}
