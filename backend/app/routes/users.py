from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pymongo.errors import DuplicateKeyError

from ..audit import log_audit
from ..db import get_db
from ..models import (
    ManagerPinVerifyIn,
    UserCreate,
    UserPasswordReset,
    UserPinReset,
    UserStatusIn,
    UserUpdate,
)
from ..security import (
    MANAGER_ROLES,
    ROLES,
    auth_version,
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


def _user_out(user: dict[str, Any]) -> dict[str, Any]:
    """What a staff-management call hands back — and what the audit trail stores of it.

    PIN material is absent on purpose. A till learns unlockable hashes from login and sync; an
    owner's browser listing staff has no use for one, and `pin_updated_at` is only the stamp that
    tells a device its cached PIN went stale.
    """
    return {
        "id": user["id"],
        "username": user["username"],
        "display_name": user.get("display_name", ""),
        "role": user["role"],
        "active": user.get("active", True),
        "deleted": bool(user.get("deleted")),
        "pin_updated_at": user.get("pin_updated_at", ""),
        "created_at": user.get("created_at", ""),
        "updated_at": user.get("updated_at", ""),
    }


def _pin_material(pin: str) -> dict[str, Any]:
    """Fresh salt, fresh hash, and the stamp that tells a till its cached PIN is stale.

    The hash itself never leaves the server again, so a reset can only be announced: a device
    holding an older stamp must stop accepting the PIN it cached until the staff member signs in
    online once more.
    """
    salt, pin_hash = make_pin_hash(pin)
    return {"pin_salt": salt, "pin_hash": pin_hash, "pin_updated_at": now_iso()}


async def _load_target(db, tenant_id: str, user_id: str) -> dict[str, Any]:
    """One answer for another store's id and for a removed account, so this stays not-an-oracle."""
    target = await db.users.find_one({"_id": user_id, "tenant_id": tenant_id})
    if target is None or target.get("deleted"):
        raise HTTPException(status_code=404, detail="User not found")
    return target


def _refuse_self(target: dict[str, Any], actor: dict[str, Any], verb: str) -> None:
    if target["_id"] == actor["id"]:
        raise HTTPException(
            status_code=400,
            detail=f"You cannot {verb} the account you are signed in with.",
        )


async def _guard_last_owner(db, tenant_id: str, target: dict[str, Any], verb: str) -> None:
    """A store keeps at least one owner who can sign in and promote somebody else.

    Once the last active owner admin is gone no remaining account can reach these endpoints, so the
    lockout cannot be undone from inside the app — the refusal has to happen before the write.
    """
    if target.get("role") != "owner_admin" or not target.get("active", True):
        return
    survivors = await db.users.count_documents(
        {
            "tenant_id": tenant_id,
            "role": "owner_admin",
            "active": {"$ne": False},
            "deleted": {"$ne": True},
            "_id": {"$ne": target["_id"]},
        }
    )
    if survivors == 0:
        raise HTTPException(
            status_code=409,
            detail="This is the store's last active owner admin, so it cannot be "
            f"{verb}. Promote another staff member first.",
        )


@router.get("/users")
async def list_users(user: dict = Depends(require_roles("owner_admin"))) -> list[dict[str, Any]]:
    db = get_db()
    tenant_id = await resolve_tenant_id(db, user)
    users = []
    async for u in db.users.find({"tenant_id": tenant_id, "deleted": {"$ne": True}}):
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
    doc = {
        "_id": uid,
        "id": uid,
        "tenant_id": tenant_id,
        "username": body.username,
        "display_name": body.display_name,
        "role": body.role,
        "password_hash": hash_password(body.password),
        **_pin_material(body.pin),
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
    target = await _load_target(db, tenant_id, user_id)
    before = _user_out(target)

    updates: dict[str, Any] = {"updated_at": now_iso()}
    if body.display_name is not None:
        updates["display_name"] = body.display_name
    if body.role is not None:
        if body.role not in ROLES:
            raise HTTPException(status_code=422, detail=f"Role must be one of {sorted(ROLES)}")
        if user_id == user["id"] and body.role != "owner_admin":
            raise HTTPException(status_code=400, detail="You cannot demote your own account")
        if body.role != "owner_admin":
            await _guard_last_owner(db, tenant_id, target, "demoted")
        updates["role"] = body.role
    if body.password is not None:
        updates["password_hash"] = hash_password(body.password)
        updates["auth_version"] = auth_version(target) + 1
    if body.pin is not None:
        if not is_valid_pin(body.pin):
            raise HTTPException(status_code=422, detail="PIN must be 4-6 digits")
        updates.update(_pin_material(body.pin))
    if body.active is not None:
        if user_id == user["id"] and not body.active:
            raise HTTPException(status_code=400, detail="You cannot deactivate your own account")
        if not body.active:
            await _guard_last_owner(db, tenant_id, target, "deactivated")
        updates["active"] = body.active

    await db.users.update_one({"_id": user_id, "tenant_id": tenant_id}, {"$set": updates})
    updated = await db.users.find_one({"_id": user_id, "tenant_id": tenant_id})
    await log_audit(db, user, "user_updated", "user", user_id, before=before, after=_user_out(updated))
    return _user_out(updated)


@router.patch("/users/{user_id}/password")
async def reset_user_password(
    user_id: str,
    body: UserPasswordReset,
    user: dict = Depends(require_roles("owner_admin")),
) -> dict[str, Any]:
    """Set a new password for one staff account and end the sessions already running under it."""
    db = get_db()
    tenant_id = await resolve_tenant_id(db, user)
    target = await _load_target(db, tenant_id, user_id)
    await db.users.update_one(
        {"_id": target["_id"], "tenant_id": tenant_id},
        {
            "$set": {
                "password_hash": hash_password(body.password),
                # Bumping the version is what makes the reset bite: every access token and refresh
                # token minted before it stops authorizing anything, so a till left signed in dies.
                "auth_version": auth_version(target) + 1,
                "updated_at": now_iso(),
            }
        },
    )
    updated = await db.users.find_one({"_id": target["_id"], "tenant_id": tenant_id})
    await log_audit(
        db,
        user,
        "user_password_reset",
        "user",
        target["_id"],
        after=_user_out(updated),
        tenant_id=tenant_id,
    )
    return {"ok": True, "user": _user_out(updated)}


@router.patch("/users/{user_id}/pin")
async def reset_user_pin(
    user_id: str,
    body: UserPinReset,
    user: dict = Depends(require_roles("owner_admin")),
) -> dict[str, Any]:
    """Re-key a till PIN. The new hash is never shipped, so tills learn to distrust the old one."""
    db = get_db()
    tenant_id = await resolve_tenant_id(db, user)
    target = await _load_target(db, tenant_id, user_id)
    if not is_valid_pin(body.pin):
        raise HTTPException(status_code=422, detail="PIN must be 4-6 digits")
    await db.users.update_one(
        {"_id": target["_id"], "tenant_id": tenant_id},
        {"$set": {**_pin_material(body.pin), "updated_at": now_iso()}},
    )
    updated = await db.users.find_one({"_id": target["_id"], "tenant_id": tenant_id})
    await log_audit(
        db,
        user,
        "user_pin_reset",
        "user",
        target["_id"],
        after=_user_out(updated),
        tenant_id=tenant_id,
    )
    return {"ok": True, "user": _user_out(updated)}


@router.patch("/users/{user_id}/status")
async def set_user_status(
    user_id: str,
    body: UserStatusIn,
    user: dict = Depends(require_roles("owner_admin")),
) -> dict[str, Any]:
    """Suspend or restore access. The account, its sales and its audit entries all stay."""
    db = get_db()
    tenant_id = await resolve_tenant_id(db, user)
    target = await _load_target(db, tenant_id, user_id)
    if not body.active:
        _refuse_self(target, user, "disable")
        await _guard_last_owner(db, tenant_id, target, "disabled")
    before = _user_out(target)
    await db.users.update_one(
        {"_id": target["_id"], "tenant_id": tenant_id},
        {"$set": {"active": body.active, "updated_at": now_iso()}},
    )
    updated = await db.users.find_one({"_id": target["_id"], "tenant_id": tenant_id})
    await log_audit(
        db,
        user,
        "user_status_changed",
        "user",
        target["_id"],
        before=before,
        after=_user_out(updated),
        reason="" if body.active else "Suspended by store owner",
        tenant_id=tenant_id,
    )
    return {"ok": True, "user": _user_out(updated)}


@router.delete("/users/{user_id}")
async def delete_user(
    user_id: str,
    user: dict = Depends(require_roles("owner_admin")),
) -> dict[str, Any]:
    """Tombstone a staff account instead of erasing it.

    Receipts, drawer shifts and audit rows name this id permanently, so the document and its display
    name stay and only the credentials go — a removed account must not stay signable-in from a hash
    some device still holds a copy of.
    """
    db = get_db()
    tenant_id = await resolve_tenant_id(db, user)
    target = await _load_target(db, tenant_id, user_id)
    _refuse_self(target, user, "remove")
    await _guard_last_owner(db, tenant_id, target, "removed")
    ts = now_iso()
    before = _user_out(target)
    await db.users.update_one(
        {"_id": target["_id"], "tenant_id": tenant_id},
        {
            "$set": {"deleted": True, "active": False, "deleted_at": ts, "updated_at": ts},
            "$unset": {"password_hash": "", "pin_salt": "", "pin_hash": "", "pin_updated_at": ""},
        },
    )
    updated = await db.users.find_one({"_id": target["_id"], "tenant_id": tenant_id})
    await log_audit(
        db,
        user,
        "user_deleted",
        "user",
        target["_id"],
        before=before,
        after=_user_out(updated),
        tenant_id=tenant_id,
    )
    return {"ok": True, "user": _user_out(updated)}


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
