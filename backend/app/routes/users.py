from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pymongo.errors import DuplicateKeyError

from ..audit import log_audit
from ..db import get_db
from ..models import ManagerPinVerifyIn, UserCreate, UserUpdate
from ..security import (
    MANAGER_ROLES,
    ROLES,
    clear_failed_attempts,
    client_ip,
    hash_password,
    is_reserved_username,
    is_valid_pin,
    make_pin_hash,
    new_id,
    now_iso,
    record_failed_attempt,
    refuse_locked_out,
    require_roles,
    verify_pin,
    current_user,
)
from .billing import resolve_tenant_id

router = APIRouter(prefix="/api/auth", tags=["users"])

# Audit snapshots travel to every device that can pull audit_logs, so they carry
# everything except the PIN material that only the offline unlock path needs.
_REDACTED_FIELDS = ("pin_salt", "pin_hash")


def _user_out(user: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": user["id"],
        "username": user["username"],
        "display_name": user.get("display_name", ""),
        "role": user["role"],
        "active": user.get("active", True),
        "pin_salt": user.get("pin_salt", ""),
        "pin_hash": user.get("pin_hash", ""),
        "created_at": user.get("created_at", ""),
        "updated_at": user.get("updated_at", ""),
    }


def _user_for_audit(user: dict[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in _user_out(user).items() if k not in _REDACTED_FIELDS}


@router.get("/users")
async def list_users(user: dict = Depends(require_roles("owner_admin"))) -> list[dict[str, Any]]:
    db = get_db()
    tenant_id = await resolve_tenant_id(db, user)
    users = []
    async for u in db.users.find({"tenant_id": tenant_id}):
        users.append(_user_out(u))
    return users


@router.post("/users", status_code=status.HTTP_201_CREATED)
async def create_user(
    body: UserCreate, user: dict = Depends(require_roles("owner_admin"))
) -> dict[str, Any]:
    db = get_db()
    tenant_id = await resolve_tenant_id(db, user)
    if body.role not in ROLES:
        raise HTTPException(status_code=422, detail=f"Role must be one of {sorted(ROLES)}")
    if not is_valid_pin(body.pin):
        raise HTTPException(status_code=422, detail="PIN must be 4-6 digits")
    if is_reserved_username(body.username):
        raise HTTPException(status_code=403, detail="That username is reserved")
    # Usernames stay globally unique because /api/auth/login resolves a user by
    # username alone; a store code would be needed to scope them per tenant.
    if await db.users.find_one({"username": body.username}):
        raise HTTPException(
            status_code=409,
            detail="That username is already used on UchPOS — add your store initial, e.g. 'ace-cashier1'",
        )

    ts = now_iso()
    uid = new_id()
    salt, pin_hash = make_pin_hash(body.pin)
    doc = {
        "_id": uid,
        "id": uid,
        "tenant_id": tenant_id,
        "username": body.username,
        "display_name": body.display_name,
        "role": body.role,
        "password_hash": hash_password(body.password),
        "pin_salt": salt,
        "pin_hash": pin_hash,
        "active": True,
        "created_at": ts,
        "updated_at": ts,
    }
    try:
        await db.users.insert_one(doc)
    except DuplicateKeyError:
        raise HTTPException(status_code=409, detail="Username already exists")
    await log_audit(db, user, "user_created", "user", uid, after=_user_for_audit(doc))
    return _user_out(doc)


@router.patch("/users/{user_id}")
async def update_user(
    user_id: str,
    body: UserUpdate,
    user: dict = Depends(require_roles("owner_admin")),
) -> dict[str, Any]:
    db = get_db()
    tenant_id = await resolve_tenant_id(db, user)
    target = await db.users.find_one({"_id": user_id, "tenant_id": tenant_id})
    if target is None:
        raise HTTPException(status_code=404, detail="User not found")
    before = _user_for_audit(target)

    updates: dict[str, Any] = {"updated_at": now_iso()}
    if body.display_name is not None:
        updates["display_name"] = body.display_name
    if body.role is not None:
        if body.role not in ROLES:
            raise HTTPException(status_code=422, detail=f"Role must be one of {sorted(ROLES)}")
        if user_id == user["id"] and body.role != "owner_admin":
            raise HTTPException(status_code=400, detail="You cannot demote your own account")
        updates["role"] = body.role
    if body.password is not None:
        updates["password_hash"] = hash_password(body.password)
    if body.pin is not None:
        if not is_valid_pin(body.pin):
            raise HTTPException(status_code=422, detail="PIN must be 4-6 digits")
        salt, pin_hash = make_pin_hash(body.pin)
        updates["pin_salt"] = salt
        updates["pin_hash"] = pin_hash
    if body.active is not None:
        if user_id == user["id"] and not body.active:
            raise HTTPException(status_code=400, detail="You cannot deactivate your own account")
        updates["active"] = body.active

    await db.users.update_one({"_id": user_id, "tenant_id": tenant_id}, {"$set": updates})
    updated = await db.users.find_one({"_id": user_id, "tenant_id": tenant_id})
    await log_audit(db, user, "user_updated", "user", user_id, before=before, after=_user_for_audit(updated))
    return _user_out(updated)


@router.post("/verify-pin")
async def verify_pin_endpoint(
    body: dict[str, Any], request: Request, user: dict = Depends(current_user)
) -> dict[str, Any]:
    # This endpoint is the manager-override oracle, and a 4-digit PIN is only ten thousand
    # combinations, so it needs the same per-caller ceiling as the login form.
    db = get_db()
    attempt_key = f"verify-pin:{client_ip(request)}:{user['id']}"
    await refuse_locked_out(db, attempt_key)
    pin = str(body.get("pin") or "")
    ok = bool(user.get("pin_hash")) and verify_pin(pin, user.get("pin_salt", ""), user.get("pin_hash", ""))
    if not ok:
        await record_failed_attempt(db, attempt_key)
        raise HTTPException(status_code=401, detail="Incorrect PIN")
    await clear_failed_attempts(db, attempt_key)
    return {"valid": True}


@router.post("/verify-manager-pin")
async def verify_manager_pin(
    body: ManagerPinVerifyIn, request: Request, user: dict = Depends(current_user)
) -> dict[str, Any]:
    """Confirm a named manager approved an override on the caller's till.

    A cashier stays signed in and keeps the cart while a manager stands at the same
    terminal, so the approval is a separate assertion about someone else's PIN rather than
    a login. Like /verify-pin it is a PIN oracle and gets the same per-caller ceiling.
    """
    db = get_db()
    attempt_key = f"verify-manager-pin:{client_ip(request)}:{user['id']}"
    await refuse_locked_out(db, attempt_key)
    tenant_id = await resolve_tenant_id(db, user)
    manager = await db.users.find_one({"_id": body.manager_id, "tenant_id": tenant_id})
    approvable = (
        manager is not None
        and manager.get("active", True)
        and manager.get("role") in MANAGER_ROLES
        and bool(manager.get("pin_hash"))
        and verify_pin(body.pin, manager.get("pin_salt", ""), manager.get("pin_hash", ""))
    )
    # One answer for every failure. Distinguishing an unknown id, another tenant's manager,
    # a cashier and a wrong PIN would turn this endpoint into a cross-tenant user oracle.
    if not approvable:
        await record_failed_attempt(db, attempt_key)
        # 403, not 401: the cashier's own session is fine. Only the approval assertion failed,
        # and a till that reads 401 would be entitled to log the operator out mid-sale.
        raise HTTPException(status_code=403, detail="Manager PIN not accepted")
    await clear_failed_attempts(db, attempt_key)
    await log_audit(
        db,
        user,
        "manager_override_approved",
        "user",
        manager["id"],
        reason=body.reason,
        tenant_id=tenant_id,
        override={
            "requested_by": user["id"],
            "requested_by_name": user.get("display_name") or user.get("username", ""),
            "approved_by": manager["id"],
            "approved_by_name": manager.get("display_name") or manager.get("username", ""),
            "approved_by_role": manager.get("role", ""),
        },
    )
    return {
        "valid": True,
        "manager_id": manager["id"],
        "manager_name": manager.get("display_name") or manager.get("username", ""),
        "manager_role": manager.get("role", ""),
    }
