"""Seed the database with one self-owned store: an owner_admin login plus settings.

Stores normally sign up at /register, so this exists for a private installation that
wants its first owner to already exist when the app boots. Credentials come from the
environment only — no password is ever committed, and a production boot with a blank
PIN refuses to create a guessable account.

Usage: BOOTSTRAP_ADMIN_EMAIL=... BOOTSTRAP_ADMIN_PASSWORD=... BOOTSTRAP_ADMIN_PIN=... python -m app.seed
Legacy ADMIN_USERNAME/ADMIN_PASSWORD/ADMIN_PIN names still work.
"""

import asyncio
import logging

from pymongo.errors import ConnectionFailure

from .config import get_settings
from .db import connect, disconnect, ensure_indexes, get_db
from .plans import FOUNDING_BETA_TRIAL_DAYS
from .routes.auth import _new_store_settings
from .routes.billing import _ensure_subscription
from .security import hash_password, is_valid_pin, make_pin_hash, new_id, now_iso, settings_doc_id

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(levelname)s %(message)s")
logger = logging.getLogger("capapos.seed")

# Only ever used off-production, where a throwaway PIN beats an extra setup step.
FALLBACK_PIN = "1234"


def resolve_credentials() -> dict | None:
    """Read the bootstrap owner from env, or return None when seeding is not configured."""
    settings = get_settings()
    password = (settings.bootstrap_admin_password or settings.admin_password).strip()
    if not password:
        return None

    username = (settings.bootstrap_admin_username or settings.admin_username).strip()
    if not username:
        raise SystemExit("BOOTSTRAP_ADMIN_USERNAME (or ADMIN_USERNAME) is required alongside the password")
    if len(password) < 8:
        raise SystemExit("BOOTSTRAP_ADMIN_PASSWORD must be at least 8 characters")

    pin = (settings.bootstrap_admin_pin or settings.admin_pin).strip()
    if not pin:
        if settings.is_production:
            logger.error(
                "Refusing to seed in production without BOOTSTRAP_ADMIN_PIN: a shared "
                "database must not end up with a guessable offline PIN."
            )
            return None
        pin = FALLBACK_PIN
    if not is_valid_pin(pin):
        raise SystemExit("BOOTSTRAP_ADMIN_PIN must be 4-6 digits")

    email = settings.bootstrap_admin_email.strip()
    return {
        "username": username,
        "email": email or username,
        "password": password,
        "pin": pin,
        "store_name": settings.bootstrap_admin_store_name.strip() or "My Store",
        "currency_code": (settings.bootstrap_admin_currency_code.strip() or "NGN").upper(),
        "super_admin": settings.bootstrap_admin_super_admin,
    }


async def seed_admin(db, creds: dict) -> str:
    """Create the bootstrap owner and its store, or repair a partial earlier run.

    Safe on every boot: an existing username is reused and only missing fields are
    backfilled, so a restart never resets a password the operator has since changed.
    """
    existing = await db.users.find_one({"username": creds["username"]})
    tenant_id = (existing or {}).get("tenant_id") or ""
    if existing:
        logger.info("Admin user '%s' already exists (tenant %s)", creds["username"], tenant_id or "unset")
        if not tenant_id:
            tenant_id = new_id()
            await db.users.update_one(
                {"_id": existing["_id"]},
                {"$set": {"tenant_id": tenant_id, "updated_at": now_iso()}},
            )
            logger.info("Backfilled tenant %s for '%s'", tenant_id, creds["username"])

        patch: dict[str, object] = {}
        if creds["email"] and not existing.get("email"):
            patch["email"] = creds["email"]
        if creds["super_admin"] and not existing.get("is_super_admin"):
            patch["is_super_admin"] = True
        if patch:
            patch["updated_at"] = now_iso()
            await db.users.update_one({"_id": existing["_id"]}, {"$set": patch})
            logger.info("Updated %s for '%s'", ", ".join(sorted(patch)), creds["username"])
    else:
        tenant_id = new_id()
        uid = new_id()
        salt, pin_hash = make_pin_hash(creds["pin"])
        ts = now_iso()
        await db.users.insert_one(
            {
                "_id": uid,
                "id": uid,
                "tenant_id": tenant_id,
                "username": creds["username"],
                "display_name": "Owner Admin",
                "email": creds["email"],
                "role": "owner_admin",
                "password_hash": hash_password(creds["password"]),
                "pin_salt": salt,
                "pin_hash": pin_hash,
                "is_super_admin": creds["super_admin"],
                "active": True,
                "created_at": ts,
                "updated_at": ts,
            }
        )
        logger.info("Created owner_admin user '%s' for tenant %s", creds["username"], tenant_id)

    if await db.settings.find_one({"_id": settings_doc_id(tenant_id, "MAIN")}):
        logger.info("Store settings already exist, skipping")
    else:
        await db.settings.insert_one(
            _new_store_settings(tenant_id, creds["store_name"], creds["currency_code"])
        )
        logger.info("Created store settings for %s in %s", creds["store_name"], creds["currency_code"])

    await _ensure_subscription(db, tenant_id, FOUNDING_BETA_TRIAL_DAYS)
    return "skipped" if existing else "seeded"


async def seed_on_startup() -> None:
    """Boot-time seed check: one Atlas read when configured, no-op otherwise."""
    settings = get_settings()
    if not settings.bootstrap_on_startup:
        return
    try:
        creds = resolve_credentials()
    except SystemExit as exc:
        logger.error("Bootstrap seed misconfigured: %s", exc)
        return
    if creds is None:
        return
    logger.info("Bootstrap admin %s", await seed_admin(get_db(), creds))


async def seed() -> None:
    creds = resolve_credentials()
    if creds is None:
        logger.info("Nothing to do: no bootstrap password set. Public beta stores sign up at /register.")
        return

    await connect()
    await ensure_indexes()
    try:
        result = await seed_admin(get_db(), creds)
    finally:
        await disconnect()
    logger.info("Seed %s", result)


if __name__ == "__main__":
    try:
        asyncio.run(seed())
    except (ConnectionFailure, OSError) as exc:
        # A transient Atlas failure during a release step must not stop the web process
        # from booting — /api/health reports database status and the app recovers on retry.
        logger.error("Seed skipped, MongoDB unreachable: %s", exc)
