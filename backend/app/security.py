import hashlib
import hmac
import re
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

import bcrypt
import jwt
from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from .config import get_settings
from .db import get_db

ROLES = {"cashier", "store_manager", "owner_admin"}
PIN_RE = re.compile(r"^\d{4,6}$")

bearer_scheme = HTTPBearer(auto_error=False)


def settings_doc_id(tenant_id: str, branch_id: str | None) -> str:
    """Server-side key for a store settings doc.

    Clients keep 'MAIN' as the visible id because it is their IndexedDB primary
    key, so the tenant has to be part of the Mongo _id or every store would
    overwrite one shared settings document.
    """
    return f"{tenant_id}::{branch_id or 'MAIN'}"


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def new_id() -> str:
    return uuid.uuid4().hex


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


def create_token(user: dict[str, Any]) -> str:
    settings = get_settings()
    expires = datetime.now(timezone.utc) + timedelta(minutes=settings.jwt_expire_minutes)
    payload = {"sub": user["id"], "role": user["role"], "exp": expires}
    return jwt.encode(payload, settings.jwt_secret, algorithm=settings.jwt_algorithm)


def create_refresh_token(user: dict[str, Any]) -> tuple[str, str]:
    """Long-lived credential that only mints access tokens.

    A terminal that signed in once should be able to re-establish its session after
    weeks offline (or after the 24h access token expires) without the operator
    retyping a password, which is what keeps an offline session usable.
    """
    settings = get_settings()
    expires = datetime.now(timezone.utc) + timedelta(days=settings.refresh_token_expire_days)
    payload = {"sub": user["id"], "role": user["role"], "type": "refresh", "exp": expires}
    token = jwt.encode(payload, settings.jwt_secret, algorithm=settings.jwt_algorithm)
    return token, expires.isoformat(timespec="seconds").replace("+00:00", "Z")


def read_refresh_token(token: str) -> str:
    settings = get_settings()
    try:
        payload = jwt.decode(token, settings.jwt_secret, algorithms=[settings.jwt_algorithm])
    except jwt.PyJWTError:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Refresh token expired")
    if payload.get("type") != "refresh":
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Not a refresh token")
    return str(payload.get("sub") or "")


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


async def require_super_admin(user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    if not user_is_super_admin(user):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Super admin access required",
        )
    return user
