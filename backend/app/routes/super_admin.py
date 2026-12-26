import logging
from datetime import datetime, timedelta, timezone
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, status

from ..audit import log_audit
from ..db import get_db
from ..models import PlanChangeIn, TenantStatusIn, TrialExtendIn
from ..plans import DEFAULT_PLAN_ID, PLAN_IDS, plan_limits, plan_price
from ..security import now_iso, require_super_admin

logger = logging.getLogger("capapos.superadmin")

router = APIRouter(prefix="/api/super-admin", tags=["super-admin"])


def _iso(dt: datetime) -> str:
    return dt.isoformat(timespec="milliseconds").replace("+00:00", "Z")


async def _subscription(db, tenant_id: str) -> dict[str, Any]:
    sub = await db.subscriptions.find_one({"_id": tenant_id})
    if sub is None:
        raise HTTPException(status_code=404, detail="Tenant subscription not found")
    return sub


async def _tenant_profile(db, sub: dict[str, Any]) -> dict[str, Any]:
    """Store profile (settings) and owner contact for a tenant."""
    tenant_id = sub["tenant_id"]
    settings_docs = []
    async for doc in db.settings.find({"tenant_id": tenant_id}):
        settings_docs.append(doc)
    if not settings_docs:
        # Pre-tenant_id deployments: single-tenant DB, latest settings doc is the profile.
        latest = await db.settings.find_one(sort=[("updated_at", -1)])
        if latest is not None:
            settings_docs = [latest]
    profile = settings_docs[0] if settings_docs else {}

    owner = None
    async for u in db.users.find({"role": "owner_admin"}).sort("created_at", 1):
        owner = u
        break

    return {
        "store_name": profile.get("store_name") or "Unnamed Store",
        "store_phone": profile.get("phone") or "",
        "store_email": profile.get("email") or "",
        "owner_name": (owner or {}).get("display_name") or "",
        "owner_username": (owner or {}).get("username") or "",
        "branches_count": len(settings_docs),
        "users_count": await db.users.count_documents({}),
        "last_synced_at": max(
            profile.get("updated_at") or "", sub.get("updated_at") or ""
        ),
    }


async def _tenant_row(db, sub: dict[str, Any]) -> dict[str, Any]:
    profile = await _tenant_profile(db, sub)
    return {
        "tenant_id": sub["tenant_id"],
        "plan_id": sub.get("plan_id") or DEFAULT_PLAN_ID,
        "status": sub.get("status") or "trialing",
        "billing_cycle": sub.get("billing_cycle") or "monthly",
        "trial_ends_at": sub.get("trial_ends_at"),
        "current_period_end": sub.get("current_period_end"),
        "provider": sub.get("provider") or "manual",
        "amount_paid": sub.get("amount_paid") or 0,
        "updated_at": sub.get("updated_at") or "",
        **profile,
    }


@router.get("/kpis")
async def kpis(user: dict[str, Any] = Depends(require_super_admin)) -> dict[str, Any]:
    db = get_db()
    subs = [doc async for doc in db.subscriptions.find({})]
    total_tenants = len(subs)
    active_paying = sum(1 for s in subs if s.get("status") == "active" and s.get("plan_id") != "trial")
    trialing = sum(1 for s in subs if s.get("status") == "trialing")
    suspended = sum(1 for s in subs if s.get("status") == "suspended")
    past_due = sum(1 for s in subs if s.get("status") == "past_due")
    mrr = 0
    for s in subs:
        if s.get("status") != "active" or s.get("plan_id") == "trial":
            continue
        cycle = s.get("billing_cycle") or "monthly"
        price = plan_price(s.get("plan_id") or "", cycle)
        mrr += price if cycle == "monthly" else round(price / 12)
    since = _iso(datetime.now(timezone.utc) - timedelta(days=7))
    sync_errors = await db.events.count_documents({"status": "conflict", "processed_at": {"$gte": since}})
    pending_sync = await db.events.count_documents({"status": "processing"})
    return {
        "total_tenants": total_tenants,
        "active_paying": active_paying,
        "trialing": trialing,
        "suspended": suspended,
        "past_due": past_due,
        "mrr": mrr,
        "sync_error_stores": 1 if sync_errors > 0 else 0,
        "sync_errors": sync_errors,
        "pending_sync_events": pending_sync,
        "server_time": now_iso(),
    }


@router.get("/tenants")
async def list_tenants(
    search: str = Query(default=""),
    plan: str = Query(default=""),
    tenant_status: str = Query(default=""),
    user: dict[str, Any] = Depends(require_super_admin),
) -> dict[str, Any]:
    db = get_db()
    rows = []
    async for sub in db.subscriptions.find({}).sort("updated_at", -1):
        row = await _tenant_row(db, sub)
        rows.append(row)

    q = search.strip().lower()
    if q:
        rows = [
            r
            for r in rows
            if q in (r["store_name"] or "").lower()
            or q in (r["owner_name"] or "").lower()
            or q in (r["owner_username"] or "").lower()
            or q in (r["tenant_id"] or "").lower()
        ]
    if plan:
        rows = [r for r in rows if r["plan_id"] == plan]
    if tenant_status:
        rows = [r for r in rows if r["status"] == tenant_status]
    return {"tenants": rows}


@router.get("/tenants/{tenant_id}")
async def tenant_details(
    tenant_id: str, user: dict[str, Any] = Depends(require_super_admin)
) -> dict[str, Any]:
    db = get_db()
    sub = await _subscription(db, tenant_id)
    profile = await _tenant_profile(db, sub)

    users = []
    async for u in db.users.find({}).sort("created_at", 1):
        users.append(
            {
                "id": u.get("id"),
                "username": u.get("username"),
                "display_name": u.get("display_name"),
                "role": u.get("role"),
                "active": u.get("active", True),
                "created_at": u.get("created_at"),
            }
        )

    since = _iso(datetime.now(timezone.utc) - timedelta(days=7))
    sync_health = {"conflicts": 0, "processing": 0}
    async for event in db.events.find({"processed_at": {"$gte": since}}):
        if event.get("status") == "conflict":
            sync_health["conflicts"] += 1
        elif event.get("status") == "processing":
            sync_health["processing"] += 1

    transactions = []
    async for tx in db.billing_transactions.find({"tenant_id": tenant_id}).sort("created_at", -1).limit(10):
        transactions.append({k: v for k, v in tx.items() if k != "_id"})

    return {
        "tenant_id": tenant_id,
        "subscription": {k: v for k, v in sub.items() if k != "_id"},
        "profile": profile,
        "users": users,
        "sync_health": sync_health,
        "transactions": transactions,
    }


@router.post("/tenants/{tenant_id}/trial/extend")
async def extend_trial(
    tenant_id: str,
    body: TrialExtendIn,
    user: dict[str, Any] = Depends(require_super_admin),
) -> dict[str, Any]:
    db = get_db()
    sub = await _subscription(db, tenant_id)
    before = {k: v for k, v in sub.items() if k != "_id"}
    now = datetime.now(timezone.utc)
    current_end = sub.get("trial_ends_at")
    base = now
    if current_end:
        try:
            parsed = datetime.fromisoformat(str(current_end).replace("Z", "+00:00"))
            if parsed > now:
                base = parsed
        except ValueError:
            pass
    new_end = _iso(base + timedelta(days=body.days))
    await db.subscriptions.update_one(
        {"_id": tenant_id},
        {"$set": {"trial_ends_at": new_end, "status": "trialing", "updated_at": now_iso()}},
    )
    updated = await _subscription(db, tenant_id)
    after = {k: v for k, v in updated.items() if k != "_id"}
    await log_audit(db, user, "subscription_trial_extended", "subscription", tenant_id, before=before, after=after, reason=f"+{body.days} days")
    return {"subscription": after}


@router.post("/tenants/{tenant_id}/plan")
async def change_tenant_plan(
    tenant_id: str,
    body: PlanChangeIn,
    user: dict[str, Any] = Depends(require_super_admin),
) -> dict[str, Any]:
    if body.plan_id not in PLAN_IDS:
        raise HTTPException(status_code=422, detail="Unknown plan")
    db = get_db()
    sub = await _subscription(db, tenant_id)
    before = {k: v for k, v in sub.items() if k != "_id"}
    now = datetime.now(timezone.utc)
    period_end = now + timedelta(days=365 if body.billing_cycle == "annual" else 30)
    updates = {
        "plan_id": body.plan_id,
        "billing_cycle": body.billing_cycle,
        "provider": "manual",
        "status": "active",
        "current_period_start": _iso(now),
        "current_period_end": _iso(period_end),
        "grace_period_ends_at": _iso(period_end + timedelta(days=7)),
        "limits": plan_limits(body.plan_id),
        "updated_at": now_iso(),
    }
    await db.subscriptions.update_one({"_id": tenant_id}, {"$set": updates})
    updated = await _subscription(db, tenant_id)
    after = {k: v for k, v in updated.items() if k != "_id"}
    await log_audit(db, user, "subscription_plan_changed_by_admin", "subscription", tenant_id, before=before, after=after)
    return {"subscription": after}


@router.post("/tenants/{tenant_id}/status")
async def set_tenant_status(
    tenant_id: str,
    body: TenantStatusIn,
    user: dict[str, Any] = Depends(require_super_admin),
) -> dict[str, Any]:
    db = get_db()
    sub = await _subscription(db, tenant_id)
    before = {k: v for k, v in sub.items() if k != "_id"}
    await db.subscriptions.update_one(
        {"_id": tenant_id}, {"$set": {"status": body.status, "updated_at": now_iso()}}
    )
    updated = await _subscription(db, tenant_id)
    after = {k: v for k, v in updated.items() if k != "_id"}
    await log_audit(
        db, user, "subscription_status_changed", "subscription", tenant_id,
        before=before, after=after, reason=body.status,
    )
    return {"subscription": after}
