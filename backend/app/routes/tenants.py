"""Super-admin console (platform) and per-tenant branch management.

All tenant data access here is strictly scoped by the JWT-verified tenant_id
(see security.current_tenant_id) — tenant ids never come from request bodies.
"""
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, status

from ..db import get_db
from ..models import BranchCreate, TenantPlanUpdate
from ..plans import PLAN_DEFAULTS, enforce_limit
from ..security import (
    current_tenant_id,
    current_user,
    new_id,
    now_iso,
    require_roles,
    require_super_admin,
)

router = APIRouter(tags=["tenants"])


def _tenant_out(tenant: dict[str, Any], user_count: int, branch_count: int) -> dict[str, Any]:
    return {
        "id": tenant["_id"],
        "business_name": tenant.get("business_name", ""),
        "slug": tenant.get("slug", ""),
        "owner_name": tenant.get("owner_name", ""),
        "owner_email": tenant.get("owner_email", ""),
        "owner_phone": tenant.get("owner_phone", ""),
        "plan": tenant.get("plan"),
        "user_count": user_count,
        "branch_count": branch_count,
        "created_at": tenant.get("created_at", ""),
        "updated_at": tenant.get("updated_at", ""),
    }


@router.get("/api/super-admin/tenants")
async def list_tenants(user: dict = Depends(require_super_admin)) -> list[dict[str, Any]]:
    db = get_db()
    tenants: list[dict[str, Any]] = []
    async for tenant in db.tenants.find({}).sort("created_at", -1):
        tid = tenant["_id"]
        user_count = await db.users.count_documents({"tenant_id": tid})
        branch_count = await db.branches.count_documents({"tenant_id": tid})
        tenants.append(_tenant_out(tenant, user_count, branch_count))
    return tenants


@router.get("/api/super-admin/tenants/{tenant_id}")
async def get_tenant_detail(
    tenant_id: str, user: dict = Depends(require_super_admin)
) -> dict[str, Any]:
    db = get_db()
    tenant = await db.tenants.find_one({"_id": tenant_id})
    if tenant is None:
        raise HTTPException(status_code=404, detail="Tenant not found")
    user_count = await db.users.count_documents({"tenant_id": tenant_id})
    branch_count = await db.branches.count_documents({"tenant_id": tenant_id})
    return _tenant_out(tenant, user_count, branch_count)


@router.post("/api/super-admin/tenants/{tenant_id}/suspend")
async def suspend_tenant(tenant_id: str, user: dict = Depends(require_super_admin)) -> dict[str, Any]:
    db = get_db()
    result = await db.tenants.update_one(
        {"_id": tenant_id},
        {"$set": {"plan.status": "suspended", "updated_at": now_iso()}},
    )
    if result.matched_count == 0:
        raise HTTPException(status_code=404, detail="Tenant not found")
    return {"id": tenant_id, "status": "suspended"}


@router.post("/api/super-admin/tenants/{tenant_id}/reactivate")
async def reactivate_tenant(
    tenant_id: str, user: dict = Depends(require_super_admin)
) -> dict[str, Any]:
    db = get_db()
    result = await db.tenants.update_one(
        {"_id": tenant_id},
        {"$set": {"plan.status": "active", "updated_at": now_iso()}},
    )
    if result.matched_count == 0:
        raise HTTPException(status_code=404, detail="Tenant not found")
    return {"id": tenant_id, "status": "active"}


@router.patch("/api/super-admin/tenants/{tenant_id}/plan")
async def update_tenant_plan(
    tenant_id: str, body: TenantPlanUpdate, user: dict = Depends(require_super_admin)
) -> dict[str, Any]:
    db = get_db()
    tenant = await db.tenants.find_one({"_id": tenant_id})
    if tenant is None:
        raise HTTPException(status_code=404, detail="Tenant not found")

    plan = dict(tenant.get("plan") or {"plan_name": "trial", "status": "active", "limits": {}})
    if body.plan_name is not None:
        plan["plan_name"] = body.plan_name
        # When switching plans, reset limits to that plan's defaults unless the
        # caller explicitly supplied new limits in the same request.
        if body.limits is None:
            plan["limits"] = dict(PLAN_DEFAULTS[body.plan_name])
    if body.status is not None:
        plan["status"] = body.status
    if body.limits is not None:
        plan["limits"] = body.limits.model_dump()

    await db.tenants.update_one(
        {"_id": tenant_id},
        {"$set": {"plan": plan, "updated_at": now_iso()}},
    )
    updated = await db.tenants.find_one({"_id": tenant_id})
    return _tenant_out(
        updated,
        await db.users.count_documents({"tenant_id": tenant_id}),
        await db.branches.count_documents({"tenant_id": tenant_id}),
    )


@router.get("/api/branches")
async def list_branches(
    user: dict = Depends(current_user), tenant_id: str = Depends(current_tenant_id)
) -> list[dict[str, Any]]:
    db = get_db()
    branches = []
    async for branch in db.branches.find({"tenant_id": tenant_id}).sort("created_at", 1):
        branches.append(
            {
                "id": branch.get("id", branch["_id"]),
                "name": branch.get("name", ""),
                "branch_code": branch.get("branch_code", ""),
                "is_main": branch.get("is_main", False),
                "created_at": branch.get("created_at", ""),
            }
        )
    return branches


@router.post("/api/branches", status_code=status.HTTP_201_CREATED)
async def create_branch(
    body: BranchCreate,
    user: dict = Depends(require_roles("store_manager", "owner_admin")),
    tenant_id: str = Depends(current_tenant_id),
) -> dict[str, Any]:
    db = get_db()
    await enforce_limit(tenant_id, "max_branches", await db.branches.count_documents({"tenant_id": tenant_id}))

    name = body.name.strip()
    existing = await db.branches.find_one({"tenant_id": tenant_id, "name": name})
    if existing is not None:
        raise HTTPException(status_code=409, detail="A branch with this name already exists")

    ts = now_iso()
    bid = new_id()
    doc = {
        "_id": bid,
        "id": bid,
        "tenant_id": tenant_id,
        "name": name,
        "branch_code": bid[:8].upper(),
        "is_main": False,
        "created_at": ts,
        "updated_at": ts,
    }
    await db.branches.insert_one(doc)
    return {
        "id": doc["id"],
        "name": doc["name"],
        "branch_code": doc["branch_code"],
        "is_main": doc["is_main"],
        "created_at": ts,
    }
