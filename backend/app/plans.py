"""SaaS plan limits and their enforcement helpers.

-1 means unlimited. Enforcement raises HTTPException(403) with an upgrade
message so the frontend can surface it directly to the store owner.
"""
from typing import Any

from fastapi import HTTPException, status

from .db import get_db

PLAN_DEFAULTS: dict[str, dict[str, Any]] = {
    "trial": {
        "max_branches": 2,
        "max_users": 5,
        "max_devices": 500,
        "allow_google_sheets": False,
        "allow_credit_sales": True,
        "allow_audit_log": True,
    },
    "starter": {
        "max_branches": 3,
        "max_users": 10,
        "max_devices": 2000,
        "allow_google_sheets": True,
        "allow_credit_sales": True,
        "allow_audit_log": True,
    },
    "pro": {
        "max_branches": 10,
        "max_users": 50,
        "max_devices": 20000,
        "allow_google_sheets": True,
        "allow_credit_sales": True,
        "allow_audit_log": True,
    },
    "enterprise": {
        "max_branches": -1,
        "max_users": -1,
        "max_devices": -1,
        "allow_google_sheets": True,
        "allow_credit_sales": True,
        "allow_audit_log": True,
    },
}

DEFAULT_PLAN = {"plan_name": "trial", "status": "active", "limits": PLAN_DEFAULTS["trial"]}


async def get_tenant(tenant_id: str) -> dict[str, Any]:
    """Load the tenant; 403 if missing or suspended (defense in depth — the
    auth dependency already checks this per request)."""
    tenant = await get_db().tenants.find_one({"_id": tenant_id})
    if tenant is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Store not found")
    if (tenant.get("plan") or {}).get("status") != "active":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="This store account is suspended. Contact CapaPOS support.",
        )
    return tenant


def tenant_limits(tenant: dict[str, Any]) -> dict[str, Any]:
    plan = tenant.get("plan") or DEFAULT_PLAN
    limits = plan.get("limits") or PLAN_DEFAULTS.get(plan.get("plan_name", "trial"), PLAN_DEFAULTS["trial"])
    return dict(limits)


def plan_allows(tenant: dict[str, Any], flag: str) -> bool:
    return bool(tenant_limits(tenant).get(flag, False))


async def enforce_limit(tenant_id: str, key: str, current_count: int) -> None:
    """Raise 403 with a clear upgrade message when a plan limit is hit."""
    tenant = await get_tenant(tenant_id)
    limit = int(tenant_limits(tenant).get(key, -1))
    if limit >= 0 and current_count >= limit:
        plan_name = (tenant.get("plan") or {}).get("plan_name", "trial")
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=(
                f"Your {plan_name} plan allows {limit} for {key.replace('max_', '')}. "
                "Upgrade your plan in the CapaPOS admin console to add more."
            ),
        )


async def enforce_plan_flag(tenant_id: str, flag: str, feature: str) -> None:
    tenant = await get_tenant(tenant_id)
    if not plan_allows(tenant, flag):
        plan_name = (tenant.get("plan") or {}).get("plan_name", "trial")
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"{feature} is not included in the {plan_name} plan. Upgrade to enable it.",
        )
