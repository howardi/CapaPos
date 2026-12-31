import re
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pymongo.errors import DuplicateKeyError

from ..db import get_db
from ..models import LoginRequest, ProfileUpdate, RefreshRequest, RegisterRequest
from ..plans import FOUNDING_BETA_TRIAL_DAYS
from ..security import (
    auth_version,
    clear_failed_attempts,
    client_ip,
    create_refresh_token,
    create_token,
    current_user,
    hash_password,
    is_reserved_username,
    is_valid_pin,
    make_pin_hash,
    new_id,
    now_iso,
    read_refresh_token,
    record_failed_attempt,
    refuse_locked_out,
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
    "AED": "AED",
    "GHS": "GH₵",
    "KES": "KSh",
    "ZAR": "R",
    "CAD": "C$",
}

# The client squeezes an avatar down to 160px and 40KB before sending, and a profile travels inside
# the login payload, so the ceiling is enforced here too rather than trusted.
AVATAR_MAX_CHARS = 40 * 1024
# Raster data URLs only: an SVG can carry a script and a remote URL would make an offline till phone
# home just to paint a face.
AVATAR_DATA_URL = re.compile(r"\Adata:image/(?:webp|jpeg);base64,[A-Za-z0-9+/=]+\Z")


def _clean_avatar(value: str | None) -> str:
    if value is None or value.strip() == "":
        return ""
    if len(value) > AVATAR_MAX_CHARS:
        raise HTTPException(status_code=422, detail="That photo is still too large — try a smaller one")
    if not AVATAR_DATA_URL.match(value):
        raise HTTPException(status_code=422, detail="A profile photo must be a WebP or JPEG image")
    return value


def _public_user(user: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": user["id"],
        "username": user["username"],
        "display_name": user.get("display_name", user["username"]),
        "email": user.get("email", ""),
        "role": user["role"],
        "tenant_id": user.get("tenant_id") or "",
        "branch_id": user.get("branch_id") or "MAIN",
        "is_super_admin": user_is_super_admin(user),
        "avatar_url": user.get("avatar_url") or "",
    }


def _offline_user(user: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": user["_id"],
        "username": user["username"],
        "display_name": user.get("display_name", user["username"]),
        "email": user.get("email", ""),
        "role": user["role"],
        "tenant_id": user.get("tenant_id") or "",
        "branch_id": user.get("branch_id") or "MAIN",
        "is_super_admin": user_is_super_admin(user),
        "pin_salt": user.get("pin_salt", ""),
        "pin_hash": user.get("pin_hash", ""),
        "pin_updated_at": user.get("pin_updated_at", ""),
        "active": True,
        "updated_at": user.get("updated_at", ""),
    }


def _revoked_user(user: dict[str, Any]) -> dict[str, Any]:
    """A staff row sent so a till can *remove* someone, never to unlock with.

    The roster is what keeps an offline pad usable, so a disabled or removed account has to be
    named here with its PIN material stripped — silence would leave the old hash on the device.
    """
    return {
        "id": user["_id"],
        "username": user["username"],
        "display_name": user.get("display_name", user["username"]),
        "role": user["role"],
        "tenant_id": user.get("tenant_id") or "",
        "branch_id": user.get("branch_id") or "MAIN",
        "pin_salt": "",
        "pin_hash": "",
        "active": False,
        "deleted": bool(user.get("deleted")),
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
        # Enterprise defaults for a brand-new store: a cashier discount above 5% needs a manager's
        # PIN, and a drawer variance needs a written note (null threshold = no PIN demanded).
        "max_cashier_discount_pct": 5,
        "shift_variance_pin_threshold": None,
        "onboarding_completed": False,
        "created_at": ts,
        "updated_at": ts,
    }


async def _login_payload(db, user: dict[str, Any]) -> dict[str, Any]:
    tenant_id = user.get("tenant_id") or ""
    offline_users = []
    if tenant_id:
        async for u in db.users.find({"tenant_id": tenant_id}):
            if not u.get("active", True) or u.get("deleted"):
                offline_users.append(_revoked_user(u))
            elif u.get("pin_hash"):
                offline_users.append(_offline_user(u))
    if not any(u["id"] == user["_id"] for u in offline_users):
        offline_users.append(_offline_user(user))

    settings_out = None
    if tenant_id:
        settings_doc = await db.settings.find_one({"tenant_id": tenant_id})
        if settings_doc is not None:
            settings_doc.pop("_id", None)
            settings_out = settings_doc

    refresh_token, refresh_expires_at = create_refresh_token(user)
    return {
        "access_token": create_token(user),
        "refresh_token": refresh_token,
        "refresh_expires_at": refresh_expires_at,
        "token_type": "bearer",
        "user": _public_user(user),
        "offline_users": offline_users,
        "settings": settings_out,
        "server_time": now_iso(),
    }


async def _find_login_candidates(db, identifier: str) -> list[dict[str, Any]]:
    """Staff may present a username or an email, in any capitalisation.

    Both fields are looked up case-insensitively and several rows can come back, because
    emails are not unique across tenants; the caller verifies the password against each.
    """
    ident = identifier.strip()
    if not ident:
        return []
    pattern = f"^{re.escape(ident)}$"
    docs: list[dict[str, Any]] = []
    async for u in db.users.find(
        {"$or": [{"username": {"$regex": pattern, "$options": "i"}}, {"email": {"$regex": pattern, "$options": "i"}}]}
    ).limit(10):
        docs.append(u)
    docs.sort(key=lambda u: 0 if (u.get("username") or "").lower() == ident.lower() else 1)
    return docs


@router.post("/login")
async def login(body: LoginRequest, request: Request) -> dict[str, Any]:
    db = get_db()
    # Keyed on IP + what was typed, so guessing one account cannot lock out the others
    # behind the same office IP, and one person cannot spray passwords across accounts.
    attempt_key = f"login:{client_ip(request)}:{body.username.strip().lower()}"
    await refuse_locked_out(db, attempt_key)
    user = None
    for candidate in await _find_login_candidates(db, body.username):
        if verify_password(body.password, candidate.get("password_hash", "")):
            user = candidate
            break
    if user is None:
        await record_failed_attempt(db, attempt_key)
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid username or password")
    if not user.get("active", True):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="User account is deactivated")

    await clear_failed_attempts(db, attempt_key)
    return await _login_payload(db, user)


@router.post("/refresh")
async def refresh(body: RefreshRequest) -> dict[str, Any]:
    """Exchange a stored refresh token for a live session, no password required.

    This is what lets a terminal that unlocked offline with a PIN resume syncing after
    its access token expired, instead of dumping the operator back at a login wall.
    """
    db = get_db()
    user_id, token_av = read_refresh_token(body.refresh_token)
    user = await db.users.find_one({"_id": user_id})
    if user is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="User no longer exists")
    if not user.get("active", True):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="User account is deactivated")
    if token_av != auth_version(user):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="This session was ended. Sign in again.",
        )
    return await _login_payload(db, user)


@router.post("/register", status_code=status.HTTP_201_CREATED)
async def register(body: RegisterRequest, request: Request) -> dict[str, Any]:
    """Self-serve store creation: one tenant, one owner login, one trial subscription."""
    db = get_db()
    business_name = body.business_name.strip()
    username = body.username.strip()
    # Unauthenticated and it creates billable tenants, so it needs the same per-IP ceiling
    # as login — otherwise one script can fill the cluster with trial stores.
    attempt_key = f"register:{client_ip(request)}"
    await refuse_locked_out(db, attempt_key)
    if not is_valid_pin(body.pin):
        raise HTTPException(status_code=422, detail="PIN must be 4-6 digits")
    if is_reserved_username(username):
        await record_failed_attempt(db, attempt_key)
        raise HTTPException(status_code=403, detail="That username is reserved")
    if await db.users.find_one({"username": username}):
        # Not counted: a person trying to pick a free handle is doing the intended thing.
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


@router.patch("/me")
async def update_me(
    body: ProfileUpdate, user: dict[str, Any] = Depends(current_user)
) -> dict[str, Any]:
    """Self-service profile edit: staff may change their own picture and nothing else.

    Deliberately un-audited — an audit snapshot travels to every device that pulls audit_logs, so
    pasting a 40KB avatar in there would multiply the payload across the whole store.
    """
    if "avatar_url" not in body.model_fields_set:
        raise HTTPException(status_code=422, detail="Nothing to update")
    db = get_db()
    avatar_url = _clean_avatar(body.avatar_url)
    result = await db.users.update_one(
        {"_id": user["_id"], "tenant_id": user.get("tenant_id")},
        {"$set": {"avatar_url": avatar_url, "updated_at": now_iso()}},
    )
    if result.matched_count == 0:
        raise HTTPException(status_code=404, detail="User not found")
    return _public_user({**user, "avatar_url": avatar_url})
