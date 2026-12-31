import hashlib
import hmac
import re
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

import bcrypt
import jwt
from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from .config import get_settings
from .db import get_db

ROLES = {"cashier", "store_manager", "owner_admin"}
# Only these two may clear a manager override, so a cashier PIN can never approve its own sale.
MANAGER_ROLES = ("store_manager", "owner_admin")
PIN_RE = re.compile(r"^\d{4,6}$")

# A till sits behind one office IP, so counting failures per IP + identifier stops online
# password/PIN guessing (a 4-digit PIN is only 10k combinations) without letting a spammer
# lock a real shopkeeper out of their own account.
LOGIN_WINDOW_SECONDS = 900
LOGIN_MAX_ATTEMPTS = 10
LOGIN_LOCKOUT_SECONDS = 900

bearer_scheme = HTTPBearer(auto_error=False)


def settings_doc_id(tenant_id: str, branch_id: str | None) -> str:
    """Server-side key for a store settings doc.

    Clients keep 'MAIN' as the visible id because it is their IndexedDB primary
    key, so the tenant has to be part of the Mongo _id or every store would
    overwrite one shared settings document.
    """
    return f"{tenant_id}::{branch_id or 'MAIN'}"


async def store_settings_for(db, sale: dict[str, Any]) -> dict[str, Any]:
    """The settings document describing the branch that rang a given sale up.

    Public endpoints need it with no session, so the tenant is read off the sale rather than a token.
    A sale with no tenant stamp gets no "newest settings doc" fallback: this answers strangers, and
    guessing the shop behind an unstamped receipt would publish another store's name, logo and phone.
    Blank branding is the correct answer there.
    """
    tenant_id = sale.get("tenant_id") or ""
    if tenant_id:
        return (
            await db.settings.find_one({"_id": settings_doc_id(tenant_id, sale.get("branch_id"))})
            or await db.settings.find_one({"tenant_id": tenant_id})
            or {}
        )
    return await db.settings.find_one({"_id": sale.get("branch_id") or "MAIN"}) or {}


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def new_id() -> str:
    return uuid.uuid4().hex


def _fmt(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _parse(dt: Any) -> datetime | None:
    try:
        return datetime.fromisoformat(str(dt).replace("Z", "+00:00"))
    except (TypeError, ValueError):
        return None


def client_ip(request: Request) -> str:
    """The caller's address as the edge proxy saw it.

    Vercel overwrites x-forwarded-for at its edge, so the first entry cannot be forged
    by the client the way a bare X-Forwarded-For on an unprotected origin could.
    """
    forwarded = request.headers.get("x-forwarded-for") or ""
    if forwarded.strip():
        return forwarded.split(",")[0].strip()
    return request.client.host if request.client else "unknown"


async def lockout_seconds_left(db, key: str) -> int:
    doc = await db.login_attempts.find_one({"_id": key})
    until = _parse((doc or {}).get("locked_until"))
    if until is None:
        return 0
    return max(0, int((until - datetime.now(timezone.utc)).total_seconds()))


async def record_failed_attempt(db, key: str) -> None:
    now = datetime.now(timezone.utc)
    doc = await db.login_attempts.find_one({"_id": key}) or {}
    window = _parse(doc.get("window_started_at"))
    counting = window is not None and (now - window).total_seconds() <= LOGIN_WINDOW_SECONDS
    attempts = int(doc.get("count") or 0) + 1 if counting else 1
    updates: dict[str, Any] = {
        "count": attempts,
        "window_started_at": _fmt(window if counting and window else now),
        "updated_at": _fmt(now),
        # A real BSON date, because the TTL index only reads that type — it is what keeps
        # this collection from accumulating one row per guessed username forever.
        "expires_at": now + timedelta(seconds=LOGIN_WINDOW_SECONDS + LOGIN_LOCKOUT_SECONDS),
    }
    if attempts >= LOGIN_MAX_ATTEMPTS:
        updates["locked_until"] = _fmt(now + timedelta(seconds=LOGIN_LOCKOUT_SECONDS))
        updates["count"] = 0
    await db.login_attempts.update_one({"_id": key}, {"$set": updates}, upsert=True)


async def clear_failed_attempts(db, key: str) -> None:
    await db.login_attempts.delete_one({"_id": key})


async def refuse_locked_out(db, key: str) -> None:
    seconds = await lockout_seconds_left(db, key)
    if seconds:
        raise HTTPException(
            status_code=429,
            detail=f"Too many failed attempts. Try again in {seconds} seconds.",
            headers={"Retry-After": str(seconds)},
        )


def hash_password(password: str) -> str:
    return bcrypt.hashpw(password.encode("utf-8"), bcrypt.gensalt()).decode("utf-8")


def verify_password(password: str, hashed: str) -> bool:
    try:
        return bcrypt.checkpw(password.encode("utf-8"), hashed.encode("utf-8"))
    except ValueError:
        return False


def make_pin_hash(pin: str, salt: str | None = None) -> tuple[str, str]:
    """Salted SHA-256 so the same hash verifies offline in the browser."""
    salt = salt or uuid.uuid4().hex
    digest = hashlib.sha256(f"{salt}:{pin}".encode("utf-8")).hexdigest()
    return salt, digest


def verify_pin(pin: str, salt: str, expected: str) -> bool:
    _, digest = make_pin_hash(pin, salt)
    return hmac.compare_digest(digest, expected)


def is_valid_pin(pin: str) -> bool:
    return bool(PIN_RE.match(pin))


def auth_version(user: dict[str, Any]) -> int:
    """How many times this account's credentials were withdrawn.

    A JWT stays valid until it expires, so an admin resetting a password has to be able to end the
    sessions minted before it. Accounts predating this field simply count as version zero.
    """
    return int(user.get("auth_version") or 0)


def create_token(user: dict[str, Any]) -> str:
    settings = get_settings()
    expires = datetime.now(timezone.utc) + timedelta(minutes=settings.jwt_expire_minutes)
    payload = {"sub": user["id"], "role": user["role"], "av": auth_version(user), "exp": expires}
    return jwt.encode(payload, settings.jwt_secret, algorithm=settings.jwt_algorithm)


def create_refresh_token(user: dict[str, Any]) -> tuple[str, str]:
    """Long-lived credential that only mints access tokens.

    A terminal that signed in once should be able to re-establish its session after
    weeks offline (or after the 24h access token expires) without the operator
    retyping a password, which is what keeps an offline session usable.
    """
    settings = get_settings()
    expires = datetime.now(timezone.utc) + timedelta(days=settings.refresh_token_expire_days)
    payload = {
        "sub": user["id"],
        "role": user["role"],
        "type": "refresh",
        "av": auth_version(user),
        "exp": expires,
    }
    token = jwt.encode(payload, settings.jwt_secret, algorithm=settings.jwt_algorithm)
    return token, expires.isoformat(timespec="seconds").replace("+00:00", "Z")


def read_refresh_token(token: str) -> tuple[str, int]:
    """Who this refresh token belongs to, and the credential version it was minted against."""
    settings = get_settings()
    try:
        payload = jwt.decode(token, settings.jwt_secret, algorithms=[settings.jwt_algorithm])
    except jwt.PyJWTError:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Refresh token expired")
    if payload.get("type") != "refresh":
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Not a refresh token")
    return str(payload.get("sub") or ""), int(payload.get("av") or 0)


async def current_user(
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
) -> dict[str, Any]:
    if credentials is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Missing bearer token")
    settings = get_settings()
    try:
        payload = jwt.decode(
            credentials.credentials, settings.jwt_secret, algorithms=[settings.jwt_algorithm]
        )
    except jwt.PyJWTError:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid or expired token")
    if payload.get("type") == "refresh":
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Refresh token cannot authorize an API call")
    db = get_db()
    user = await db.users.find_one({"_id": payload["sub"]})
    if user is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="User no longer exists")
    if not user.get("active", True):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="User account is deactivated")
    if int(payload.get("av") or 0) != auth_version(user):
        # A password reset or removal withdraws every session minted before it, so a stolen or
        # forgotten tablet cannot keep trading on a token issued to the old credentials.
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="This session was ended. Sign in again.",
        )
    return user


def require_roles(*roles: str):
    async def dependency(user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
        if user["role"] not in roles:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Insufficient permissions for this action",
            )
        return user

    return dependency


def user_is_super_admin(user: dict[str, Any]) -> bool:
    """Platform-level flag, separate from the tenant owner_admin role."""
    if user.get("is_super_admin"):
        return True
    settings = get_settings()
    names = {name.strip().lower() for name in settings.super_admin_usernames.split(",") if name.strip()}
    return (user.get("username") or "").lower() in names


def is_reserved_username(username: str) -> bool:
    """Names the self-serve signup flow must never hand out.

    user_is_super_admin() recognises a platform admin purely by username, so letting a
    stranger register one of these would be a one-request path to the whole fleet.
    """
    name = (username or "").strip().lower()
    if not name:
        return False
    settings = get_settings()
    reserved = {x.strip().lower() for x in settings.super_admin_usernames.split(",") if x.strip()}
    reserved |= {x.strip().lower() for x in settings.bootstrap_admin_username.split(",") if x.strip()}
    return name in reserved


async def require_super_admin(user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    if not user_is_super_admin(user):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Super admin access required",
        )
    return user
