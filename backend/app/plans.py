"""SaaS plan catalog: pricing, feature flags and usage limits.

Subscriptions are scoped strictly to tenant_id; this module is the single
source of truth for what each plan includes. Prices are in NGN.
"""
from typing import Any

PlanId = str  # "trial" | "starter" | "pro" | "enterprise"
BillingCycle = str  # "monthly" | "annual"

TRIAL_DAYS = 14
# The homepage advertises "Founding Beta Offer: Free for 3 months", so stores created
# through /api/auth/register get this longer window instead of the standard trial.
FOUNDING_BETA_TRIAL_DAYS = 90
GRACE_PERIOD_DAYS = 7

PLAN_IDS = ["trial", "starter", "pro", "enterprise"]

PLANS: dict[str, dict[str, Any]] = {
    "trial": {
        "name": "Trial",
        "description": "Everything unlocked for 14 days — no card required.",
        "price_monthly": 0,
        "price_annual": 0,
        "trial_days": TRIAL_DAYS,
        "limits": {
            "max_branches": 1,
            "max_users": 3,
            "enable_repairs": True,
            "enable_suppliers_po": True,
            "enable_whatsapp_alerts": True,
        },
        "features": [
            "Up to 3 staff accounts",
            "Repairs & job tickets",
            "Suppliers & purchase orders",
            "WhatsApp customer alerts",
        ],
    },
    "starter": {
        "name": "Starter",
        "description": "Core POS and inventory for a single shop.",
        "price_monthly": 3000,
        "price_annual": 30000,
        "limits": {
            "max_branches": 1,
            "max_users": 3,
            "enable_repairs": True,
            "enable_suppliers_po": True,
            "enable_whatsapp_alerts": False,
        },
        "features": [
            "Up to 3 staff accounts",
            "1 branch",
            "Repairs & job tickets",
            "Suppliers & purchase orders",
        ],
    },
    "pro": {
        "name": "Pro",
        "description": "Multi-branch operations with automated WhatsApp alerts.",
        "price_monthly": 8000,
        "price_annual": 80000,
        "limits": {
            "max_branches": 3,
            "max_users": 10,
            "enable_repairs": True,
            "enable_suppliers_po": True,
            "enable_whatsapp_alerts": True,
        },
        "features": [
            "Up to 10 staff accounts",
            "Up to 3 branches",
            "WhatsApp customer alerts",
            "Priority sync",
        ],
    },
    "enterprise": {
        "name": "Enterprise",
        "description": "For chains and service centers at scale.",
        "price_monthly": 25000,
        "price_annual": 250000,
        "limits": {
            "max_branches": 10,
            "max_users": 50,
            "enable_repairs": True,
            "enable_suppliers_po": True,
            "enable_whatsapp_alerts": True,
        },
        "features": [
            "Up to 50 staff accounts",
            "Up to 10 branches",
            "Everything in Pro",
            "Dedicated support",
        ],
    },
}

DEFAULT_PLAN_ID = "trial"


def plan_price(plan_id: str, billing_cycle: str) -> int:
    plan = PLANS.get(plan_id)
    if plan is None:
        return 0
    return int(plan["price_annual" if billing_cycle == "annual" else "price_monthly"])


def plan_limits(plan_id: str) -> dict[str, Any]:
    plan = PLANS.get(plan_id) or PLANS[DEFAULT_PLAN_ID]
    return dict(plan["limits"])


def public_plans() -> list[dict[str, Any]]:
    return [{"plan_id": pid, **PLANS[pid]} for pid in PLAN_IDS]
