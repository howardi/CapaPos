from typing import Any

from fastapi import APIRouter, Depends, HTTPException, status
from pymongo.errors import DuplicateKeyError

from ..db import get_db
from ..models import LoginRequest, RegisterRequest
from ..plans import FOUNDING_BETA_TRIAL_DAYS
from ..security import (
    create_token,
    current_user,
    hash_password,
    is_valid_pin,
    make_pin_hash,
    new_id,
    now_iso,
    settings_doc_id,
    user_is_super_admin,
    verify_password,
)
from .billing import _ensure_subscription

router = APIRouter(prefix="/api/auth", tags=["auth"])

CURRENCY_SYMBOLS = {
    "NGN": "₦",
    "USD": "$",
    "GBP": "£",
    "EUR": "€",
    "GHS": "₵",
    "KES": "KSh",
    "ZAR": "R",
    "CAD": "C$",
}


def _public_user(user: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": user["id"],
        "username": user["username"],
        "display_name": user.get("display_name", user["username"]),
        "role": user["role"],
        "is_super_admin": user_is_super_admin(user),
    }


def _offline_user(user: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": user["_id"],
        "username": user["username"],
        "display_name": user.get("display_name", user["username"]),
        "role": user["role"],
        "is_super_admin": user_is_super_admin(user),
        "pin_salt": user.get("pin_salt", ""),
        "pin_hash": user.get("pin_hash", ""),
        "updated_at": user.get("updated_at", ""),
    }


def _new_store_settings(tenant_id: str, store_name: str, currency_code: str) -> dict[str, Any]:
    """Seed the settings document a fresh store needs before its first push."""
    ts = now_iso()
    code = (currency_code or "NGN").upper()
    return {
        "_id": settings_doc_id(tenant_id, "MAIN"),
        "id": "MAIN",
        "tenant_id": tenant_id,
        "branch_id": "MAIN",
        "branch_name": "Main Branch",
        "store_name": store_name,
        "store_logo_url": "",
        "tagline": "",
        "address": "",
        "phone": "",
        "phone_secondary": "",
        "email": "",
        "website": "",
        "tax_reg_no": "",
        "currency_symbol": CURRENCY_SYMBOLS.get(code, "₦"),
        "currency_code": code,
        "currency_decimal_places": 2,
        "bank_accounts": [],
        "receipt_templates": [],
        "receipt_footer": "Thank you for shopping with us!",
        "warranty_terms": "Warranty covers manufacturer defects only.",
        "google_sheet_id": "",
        "onboarding_completed": False,
        "created_at": ts,
        "updated_at": ts,
    }


async def _login_payload(db, user: dict[str, Any]) -> dict[str, Any]:
    tenant_id = user.get("tenant_id") or ""
    offline_users = []
    if tenant_id:
        async for u in db.users.find({"tenant_id": tenant_id, "active": {"$ne": False}}):
            if u.get("pin_hash"):
                offline_users.append(_offline_user(u))

    settings_out = None
    if tenant_id:
        settings_doc = await db.settings.find_one({"tenant_id": tenant_id})
        if settings_doc is not None:
            settings_doc.pop("_id", None)
            settings_out = settings_doc

    return {
        "access_token": create_token(user),
        "token_type": "bearer",
        "user": _public_user(user),
        "offline_users": offline_users,
        "settings": settings_out,
        "server_time": now_iso(),
    }


@router.post("/login")
async def login(body: LoginRequest) -> dict[str, Any]:
    db = get_db()
    user = await db.users.find_one({"username": body.username})
    if user is None or not verify_password(body.password, user.get("password_hash", "")):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid username or password")
    if not user.get("active", True):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="User account is deactivated")

    return await _login_payload(db, user)


@router.post("/register", status_code=status.HTTP_201_CREATED)
async def register(body: RegisterRequest) -> dict[str, Any]:
    """Self-serve store creation: one tenant, one owner login, one trial subscription."""
    db = get_db()
    business_name = body.business_name.strip()
    username = body.username.strip()
    if not is_valid_pin(body.pin):
        raise HTTPException(status_code=422, detail="PIN must be 4-6 digits")
    if await db.users.find_one({"username": username}):
        raise HTTPException(status_code=409, detail="That username is taken — pick another")

    ts = now_iso()
    tenant_id = new_id()
    uid = new_id()
    salt, pin_hash = make_pin_hash(body.pin)
    user_doc = {
        "_id": uid,
        "id": uid,
        "tenant_id": tenant_id,
        "username": username,
        "display_name": body.owner_name.strip() or business_name,
        "email": body.email.strip(),
        "phone": body.phone.strip(),
        "role": "owner_admin",
        "password_hash": hash_password(body.password),
        "pin_salt": salt,
        "pin_hash": pin_hash,
        "active": True,
        "created_at": ts,
        "updated_at": ts,
    }
    try:
        await db.users.insert_one(user_doc)
    except DuplicateKeyError:
        raise HTTPException(status_code=409, detail="That username is taken — pick another")

    await db.settings.insert_one(_new_store_settings(tenant_id, business_name, body.currency_code))
    await _ensure_subscription(db, tenant_id, FOUNDING_BETA_TRIAL_DAYS)

    payload = await _login_payload(db, user_doc)
    payload["trial_days"] = FOUNDING_BETA_TRIAL_DAYS
    return payload


@router.get("/me")
async def me(user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    return _public_user(user)
