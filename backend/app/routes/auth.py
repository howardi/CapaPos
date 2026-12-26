from typing import Any

from fastapi import APIRouter, Depends, HTTPException, status

from ..db import get_db
from ..models import LoginRequest
from ..security import create_token, current_user, now_iso, user_is_super_admin, verify_password

router = APIRouter(prefix="/api/auth", tags=["auth"])


def _public_user(user: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": user["_id"],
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


@router.post("/login")
async def login(body: LoginRequest) -> dict[str, Any]:
    db = get_db()
    user = await db.users.find_one({"username": body.username})
    if user is None or not verify_password(body.password, user.get("password_hash", "")):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid username or password")
    if not user.get("active", True):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="User account is deactivated")

    offline_users = []
    async for u in db.users.find({"active": {"$ne": False}}):
        if u.get("pin_hash"):
            offline_users.append(_offline_user(u))

    settings_doc = await db.settings.find_one(sort=[("updated_at", -1)])
    settings_out = None
    if settings_doc is not None:
        settings_out = {k: v for k, v in settings_doc.items() if k != "_id"}

    return {
        "access_token": create_token(user),
        "token_type": "bearer",
        "user": _public_user(user),
        "offline_users": offline_users,
        "settings": settings_out,
        "server_time": now_iso(),
    }


@router.get("/me")
async def me(user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    return _public_user(user)
