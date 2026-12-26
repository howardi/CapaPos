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

TENANT_ROLES = {"cashier", "store_manager", "owner_admin"}
ALL_ROLES = TENANT_ROLES | {"super_admin"}
PIN_RE = re.compile(r"^\d{4,6}$")

bearer_scheme = HTTPBearer(auto_error=False)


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
    # tenant_id is embedded in the token so the server can scope every query to
    # the caller's tenant WITHOUT trusting any tenant value sent by the client.
    if user.get("tenant_id"):
        payload["tenant_id"] = user["tenant_id"]
    return jwt.encode(payload, settings.jwt_secret, algorithm=settings.jwt_algorithm)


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
    db = get_db()
    user = await db.users.find_one({"_id": payload["sub"]})
    if user is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="User no longer exists")
    if not user.get("active", True):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="User account is deactivated")
    # Token must agree with the user document: a token issued before a role or
    # tenant change must not keep working.
    if payload.get("role") != user.get("role"):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Token is out of date; log in again")
    if (payload.get("tenant_id") or "") != (user.get("tenant_id") or ""):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Token is out of date; log in again")
    if user.get("tenant_id"):
        tenant = await db.tenants.find_one({"_id": user["tenant_id"]})
        if tenant is None:
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Tenant no longer exists")
        if (tenant.get("plan") or {}).get("status") != "active":
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="This store account is suspended. Contact CapaPOS support.",
            )
    return user


async def current_tenant_id(user: dict[str, Any] = Depends(current_user)) -> str:
    """Tenant id taken from the verified JWT-backed user doc — never from the request."""
    tenant_id = user.get("tenant_id") or ""
    if not tenant_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="This account is not attached to a store",
        )
    return tenant_id


def require_roles(*roles: str):
    async def dependency(user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
        if user["role"] not in roles:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Insufficient permissions for this action",
            )
        return user

    return dependency


def require_super_admin(user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    if user["role"] != "super_admin":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Super admin access only",
        )
    return user
