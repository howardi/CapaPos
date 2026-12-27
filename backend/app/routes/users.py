from typing import Any

from fastapi import APIRouter, Depends, HTTPException, status
from pymongo.errors import DuplicateKeyError

from ..audit import log_audit
from ..db import get_db
from ..models import UserCreate, UserUpdate
from ..security import (
    ROLES,
    hash_password,
    is_valid_pin,
    make_pin_hash,
    new_id,
    now_iso,
    require_roles,
    verify_pin,
    current_user,
)
from .billing import resolve_tenant_id

router = APIRouter(prefix="/api/auth", tags=["users"])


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
    await log_audit(db, user, "user_created", "user", uid, after=_user_out(doc))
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
    before = _user_out(target)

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
    await log_audit(db, user, "user_updated", "user", user_id, before=before, after=_user_out(updated))
    return _user_out(updated)


@router.post("/verify-pin")
async def verify_pin_endpoint(
    body: dict[str, Any], user: dict = Depends(current_user)
) -> dict[str, Any]:
    pin = str(body.get("pin") or "")
    ok = bool(user.get("pin_hash")) and verify_pin(pin, user.get("pin_salt", ""), user.get("pin_hash", ""))
    if not ok:
        raise HTTPException(status_code=401, detail="Incorrect PIN")
    return {"valid": True}
