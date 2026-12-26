import re
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, status
from pymongo.errors import DuplicateKeyError

from ..db import get_db
from ..models import LoginRequest, RegisterRequest
from ..plans import DEFAULT_PLAN
from ..security import (
    create_token,
    current_user,
    hash_password,
    make_pin_hash,
    new_id,
    now_iso,
    verify_password,
)

router = APIRouter(prefix="/api/auth", tags=["auth"])

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9-]{2,62}$")

CURRENCY_SYMBOLS = {
    "NGN": "₦",
    "USD": "$",
    "GHS": "₵",
    "KES": "KSh",
    "ZAR": "R",
    "GBP": "£",
    "EUR": "€",
}


def _public_user(user: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": user["id"],
        "username": user["username"],
        "display_name": user.get("display_name", user["username"]),
        "role": user["role"],
    }


def _offline_user(user: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": user["id"],
        "username": user["username"],
        "display_name": user.get("display_name", user["username"]),
        "role": user["role"],
        "pin_salt": user.get("pin_salt", ""),
        "pin_hash": user.get("pin_hash", ""),
        "updated_at": user.get("updated_at", ""),
    }


def _slugify(value: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", value.lower()).strip("-")
    return slug[:48].strip("-") or "store"


async def _unique_slug(db, base: str) -> str:
    slug = base
    suffix = 1
    while await db.tenants.find_one({"slug": slug}):
        suffix += 1
        slug = f"{base}-{suffix}"
    return slug


def _settings_doc(tenant_id: str, business_name: str, branch_id: str, branch_name: str, currency: str) -> dict[str, Any]:
    ts = now_iso()
    return {
        "id": branch_id,
        "tenant_id": tenant_id,
        "branch_id": branch_id,
        "branch_name": branch_name,
        "store_name": business_name,
        "logo": "",
        "address": "",
        "phone": "",
        "currency_symbol": CURRENCY_SYMBOLS.get(currency.upper(), "₦"),
        "receipt_footer": "Thank you for shopping with us!",
        "warranty_terms": "Warranty covers manufacturer defects only.",
        "google_sheet_id": "",
        "print": {
            "format": "thermal_80mm",
            "auto_print": False,
            "copies": 1,
            "show_logo": True,
            "show_cashier_name": True,
            "show_customer_info": True,
            "show_imei_and_serial": True,
            "show_warranty_terms": True,
            "show_qr_code": True,
            "show_trade_in_details": True,
            "show_signature_line": True,
            "margin_mm": 4,
            "font_scale": "Normal",
            "header_subtitle": "",
        },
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
            settings_out = {k: v for k, v in settings_doc.items() if k != "_id"}

    tenant = await db.tenants.find_one({"_id": tenant_id}) if tenant_id else None

    return {
        "access_token": create_token(user),
        "token_type": "bearer",
        "user": _public_user(user),
        "tenant_id": tenant_id,
        "tenant": {
            "id": tenant_id,
            "business_name": (tenant or {}).get("business_name", ""),
            "slug": (tenant or {}).get("slug", ""),
            "plan": (tenant or {}).get("plan", DEFAULT_PLAN),
        }
        if tenant
        else None,
        "offline_users": offline_users,
        "settings": settings_out,
        "server_time": now_iso(),
    }


@router.post("/login")
async def login(body: LoginRequest) -> dict[str, Any]:
    db = get_db()
    slug = (body.store_slug or "").strip().lower()
    if slug:
        tenant = await db.tenants.find_one({"slug": slug})
        if tenant is None:
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Store not found")
        if (tenant.get("plan") or {}).get("status") != "active":
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="This store account is suspended. Contact CapaPOS support.",
            )
        user = await db.users.find_one({"tenant_id": tenant["_id"], "username": body.username})
    else:
        # No slug: only platform super admins may log in tenant-less.
        user = await db.users.find_one({"username": body.username, "role": "super_admin"})
        if user is None:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid store slug, username or password",
            )
    if user is None or not verify_password(body.password, user.get("password_hash", "")):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid store slug, username or password")
    if not user.get("active", True):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="User account is deactivated")

    return await _login_payload(db, user)


@router.post("/register", status_code=status.HTTP_201_CREATED)
async def register(body: RegisterRequest) -> dict[str, Any]:
    db = get_db()
    if not EMAIL_RE.match(body.email.strip()):
        raise HTTPException(status_code=422, detail="Enter a valid email address")

    business_name = body.business_name.strip()
    slug = (body.store_slug or "").strip().lower() or _slugify(business_name)
    if not SLUG_RE.match(slug):
        raise HTTPException(
            status_code=422,
            detail="Store slug must be 3-64 characters (letters, numbers, dashes)",
        )

    ts = now_iso()
    tenant_id = new_id()
    branch_id = "MAIN"

    tenant_doc = {
        "_id": tenant_id,
        "id": tenant_id,
        "business_name": business_name,
        "slug": slug,
        "owner_email": body.email.strip(),
        "owner_name": body.owner_name.strip(),
        "owner_phone": body.phone.strip(),
        "plan": DEFAULT_PLAN,
        "created_at": ts,
        "updated_at": ts,
    }
    try:
        await db.tenants.insert_one(tenant_doc)
    except DuplicateKeyError:
        # Slug raced another registration; retry with a suffixed slug.
        slug = await _unique_slug(db, slug)
        tenant_doc["slug"] = slug
        await db.tenants.insert_one(tenant_doc)

    branch_name = (body.main_branch_name or "Main Branch").strip()
    bid = new_id()
    await db.branches.insert_one(
        {
            "_id": bid,
            "id": bid,
            "tenant_id": tenant_id,
            "name": branch_name,
            "branch_code": bid[:8].upper(),
            "is_main": True,
            "created_at": ts,
            "updated_at": ts,
        }
    )
    await db.settings.insert_one(_settings_doc(tenant_id, business_name, branch_id, branch_name, body.default_currency))

    uid = new_id()
    salt, pin_hash = make_pin_hash("1234")
    user_doc = {
        "_id": uid,
        "id": uid,
        "tenant_id": tenant_id,
        "username": "owner",
        "display_name": body.owner_name.strip(),
        "role": "owner_admin",
        "password_hash": hash_password(body.password),
        "pin_salt": salt,
        "pin_hash": pin_hash,
        "active": True,
        "created_at": ts,
        "updated_at": ts,
    }
    await db.users.insert_one(user_doc)

    return await _login_payload(db, user_doc)


@router.get("/me")
async def me(user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    return {
        **_public_user(user),
        "tenant_id": user.get("tenant_id") or None,
        "limits": None,
    }
