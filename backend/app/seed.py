"""Seed the database with one self-owned store: an owner_admin login plus settings.

Stores normally sign up at /register, so this exists only for a private single-store
installation. It refuses to run without explicit ADMIN_* credentials — a shared
database must never end up with a guessable owner account.

Usage: ADMIN_USERNAME=... ADMIN_PASSWORD=... ADMIN_PIN=... python -m app.seed
"""

import asyncio
import logging

from pymongo.errors import ConnectionFailure

from .config import get_settings
from .db import connect, disconnect, ensure_indexes, get_db
from .routes.billing import _ensure_subscription
from .security import hash_password, is_valid_pin, make_pin_hash, new_id, now_iso, settings_doc_id

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(levelname)s %(message)s")
logger = logging.getLogger("capapos.seed")


def _store_settings(tenant_id: str, store_name: str) -> dict:
    ts = now_iso()
    return {
        # The client keeps 'MAIN' as its visible id (it is the IndexedDB primary key),
        # so the tenant has to live in the Mongo _id for stores to stay separate.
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
        "currency_symbol": "₦",
        "currency_code": "NGN",
        "currency_decimal_places": 2,
        "bank_accounts": [],
        "receipt_templates": [],
        "receipt_footer": "Thank you for shopping with us!",
        "warranty_terms": "Warranty covers manufacturer defects only.",
        "google_sheet_id": "",
        "print": {
            "format": "thermal_58mm",
            "auto_print": False,
            "copies": 1,
            "show_logo": True,
            "show_tagline": True,
            "show_address": True,
            "show_phone": True,
            "show_email": True,
            "show_website_or_social": True,
            "show_tax_reg_no": True,
            "show_cashier_name": True,
            "show_customer_info": True,
            "show_imei_and_serial": True,
            "show_warranty_terms": True,
            "show_qr_code": True,
            "show_trade_in_details": True,
            "show_signature_line": True,
            "show_bank_details_58": False,
            "show_bank_details_80": False,
            "show_bank_details_a4": True,
            "show_bank_only_for_transfer_or_credit": False,
            "margin_mm": 4,
            "font_scale": "Normal",
        },
        "theme": "dark",
        "auto_lock_minutes": 15,
        "allow_negative_stock": False,
        "max_cashier_discount_pct": None,
        "min_model_stock": 2,
        "model_stock_thresholds": {},
        "created_at": ts,
        "updated_at": ts,
    }


async def seed() -> None:
    settings = get_settings()
    username = settings.admin_username.strip()
    password = settings.admin_password
    pin = settings.admin_pin
    if not (username and password and pin):
        logger.error(
            "Nothing to do: seeding needs ADMIN_USERNAME, ADMIN_PASSWORD and ADMIN_PIN set. "
            "Public beta stores create their account at /register instead."
        )
        return
    if len(password) < 8:
        raise SystemExit("ADMIN_PASSWORD must be at least 8 characters")
    if not is_valid_pin(pin):
        raise SystemExit("ADMIN_PIN must be 4-6 digits")

    await connect()
    await ensure_indexes()
    db = get_db()

    existing = await db.users.find_one({"username": username})
    if existing:
        tenant_id = existing.get("tenant_id") or ""
        logger.info("Admin user '%s' already exists (tenant %s)", username, tenant_id or "unset")
        if not tenant_id:
            tenant_id = new_id()
            await db.users.update_one({"_id": existing["_id"]}, {"$set": {"tenant_id": tenant_id}})
            logger.info("Backfilled tenant %s for '%s'", tenant_id, username)
    else:
        tenant_id = new_id()
        ts = now_iso()
        uid = new_id()
        salt, pin_hash = make_pin_hash(pin)
        await db.users.insert_one(
            {
                "_id": uid,
                "id": uid,
                "tenant_id": tenant_id,
                "username": username,
                "display_name": "Owner Admin",
                "role": "owner_admin",
                "password_hash": hash_password(password),
                "pin_salt": salt,
                "pin_hash": pin_hash,
                "active": True,
                "created_at": ts,
                "updated_at": ts,
            }
        )
        logger.info("Created owner_admin user '%s' for tenant %s", username, tenant_id)

    if await db.settings.find_one({"_id": settings_doc_id(tenant_id, "MAIN")}):
        logger.info("Store settings already exist, skipping")
    else:
        await db.settings.insert_one(_store_settings(tenant_id, "My Store"))
        logger.info("Created default store settings")

    await _ensure_subscription(db, tenant_id)
    await disconnect()
    logger.info("Seed complete")


if __name__ == "__main__":
    try:
        asyncio.run(seed())
    except (ConnectionFailure, OSError) as exc:
        # A transient Atlas failure during a release step must not stop the web process
        # from booting — /api/health reports database status and the app recovers on retry.
        logger.error("Seed skipped, MongoDB unreachable: %s", exc)
