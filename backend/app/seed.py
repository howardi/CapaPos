"""Seed the database with platform + tenant bootstrap data.

Creates (idempotently):
- the default tenant (slug from SEED_TENANT_SLUG, default "main") with its
  owner_admin user and settings, and
- the platform super_admin user (tenant-less).

Usage: python -m app.seed
"""

import asyncio
import logging

from .config import get_settings
from .db import connect, disconnect, ensure_indexes, get_db
from .plans import PLAN_DEFAULTS
from .security import hash_password, is_valid_pin, make_pin_hash, new_id, now_iso

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(levelname)s %(message)s")
logger = logging.getLogger("capapos.seed")

# Collections that carry tenant-scoped business data. Used to migrate a
# pre-multi-tenant database by attaching the seed tenant to existing docs.
TENANTED_COLLECTIONS = (
    "products",
    "serialized_units",
    "sales",
    "customers",
    "stock_ledger",
    "transfers",
    "settings",
    "events",
)


async def _ensure_tenant(db, settings) -> str:
    """Create the default tenant + branch + settings if missing, return tenant id."""
    existing = await db.tenants.find_one({"slug": settings.seed_tenant_slug})
    if existing is not None:
        return existing["_id"]

    ts = now_iso()
    tenant_id = new_id()
    await db.tenants.insert_one(
        {
            "_id": tenant_id,
            "id": tenant_id,
            "business_name": settings.seed_tenant_business_name,
            "slug": settings.seed_tenant_slug,
            "owner_email": "",
            "owner_name": "Owner Admin",
            "owner_phone": "",
            "plan": {
                "plan_name": "pro",
                "status": "active",
                "limits": PLAN_DEFAULTS["pro"],
            },
            "created_at": ts,
            "updated_at": ts,
        }
    )
    await db.branches.insert_one(
        {
            "_id": new_id(),
            "id": new_id(),
            "tenant_id": tenant_id,
            "name": "Main Branch",
            "branch_code": "MAIN",
            "is_main": True,
            "created_at": ts,
            "updated_at": ts,
        }
    )
    logger.info("Created tenant '%s' (%s)", settings.seed_tenant_business_name, settings.seed_tenant_slug)
    return tenant_id


async def _ensure_super_admin(db, settings) -> None:
    if await db.users.find_one({"username": settings.super_admin_username}):
        return
    if not is_valid_pin(settings.super_admin_pin):
        raise SystemExit("SUPER_ADMIN_PIN must be 4-6 digits")
    ts = now_iso()
    uid = new_id()
    salt, pin_hash = make_pin_hash(settings.super_admin_pin)
    await db.users.insert_one(
        {
            "_id": uid,
            "id": uid,
            "username": settings.super_admin_username,
            "display_name": "Platform Admin",
            "role": "super_admin",
            "password_hash": hash_password(settings.super_admin_password),
            "pin_salt": salt,
            "pin_hash": pin_hash,
            "active": True,
            "created_at": ts,
            "updated_at": ts,
        }
    )
    logger.info("Created super_admin user '%s'", settings.super_admin_username)


async def _migrate_legacy_docs(db, tenant_id: str) -> None:
    """Attach the seed tenant to pre-multi-tenant docs that lack tenant_id."""
    for collection in TENANTED_COLLECTIONS:
        result = await db[collection].update_many(
            {"tenant_id": {"$exists": False}}, {"$set": {"tenant_id": tenant_id}}
        )
        if result.modified_count:
            logger.info("Migrated %s docs in '%s' to tenant", result.modified_count, collection)


async def seed() -> None:
    settings = get_settings()
    await connect()
    await ensure_indexes()
    db = get_db()

    await _ensure_super_admin(db, settings)
    tenant_id = await _ensure_tenant(db, settings)
    await _migrate_legacy_docs(db, tenant_id)

    admin = await db.users.find_one({"tenant_id": tenant_id, "username": settings.admin_username})
    if admin:
        logger.info("Tenant admin '%s' already exists, skipping", settings.admin_username)
    else:
        if not is_valid_pin(settings.admin_pin):
            raise SystemExit("ADMIN_PIN must be 4-6 digits")
        ts = now_iso()
        uid = new_id()
        salt, pin_hash = make_pin_hash(settings.admin_pin)
        await db.users.insert_one(
            {
                "_id": uid,
                "id": uid,
                "tenant_id": tenant_id,
                "username": settings.admin_username,
                "display_name": "Owner Admin",
                "role": "owner_admin",
                "password_hash": hash_password(settings.admin_password),
                "pin_salt": salt,
                "pin_hash": pin_hash,
                "active": True,
                "created_at": ts,
                "updated_at": ts,
            }
        )
        logger.info("Created tenant owner_admin '%s'", settings.admin_username)

    if await db.settings.find_one({"tenant_id": tenant_id}):
        logger.info("Store settings already exist, skipping")
    else:
        ts = now_iso()
        await db.settings.insert_one(
            {
                "_id": "MAIN",
                "id": "MAIN",
                "tenant_id": tenant_id,
                "branch_id": "MAIN",
                "branch_name": "Main Branch",
                "store_name": settings.seed_tenant_business_name,
                "logo": "",
                "address": "",
                "phone": "",
                "currency_symbol": "₦",
                "receipt_footer": "Thank you for shopping with us!",
                "warranty_terms": "Warranty covers manufacturer defects only.",
                "google_sheet_id": "",
                "print": {
                    "format": "thermal_58mm",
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
        )
        logger.info("Created default store settings")

    await disconnect()
    logger.info("Seed complete")


if __name__ == "__main__":
    asyncio.run(seed())
