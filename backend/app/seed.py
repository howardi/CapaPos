"""Seed the database with the default owner_admin account and store settings.

Usage: python -m app.seed
"""

import asyncio
import logging

from pymongo.errors import ConnectionFailure

from .config import get_settings
from .db import connect, disconnect, ensure_indexes, get_db
from .security import hash_password, is_valid_pin, make_pin_hash, new_id, now_iso

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(levelname)s %(message)s")
logger = logging.getLogger("capapos.seed")


async def seed() -> None:
    settings = get_settings()
    await connect()
    await ensure_indexes()
    db = get_db()

    if await db.users.find_one({"username": settings.admin_username}):
        logger.info("Admin user '%s' already exists, skipping", settings.admin_username)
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
        logger.info("Created owner_admin user '%s'", settings.admin_username)

    if await db.settings.find_one({"_id": "MAIN"}):
        logger.info("Store settings already exist, skipping")
    else:
        ts = now_iso()
        await db.settings.insert_one(
            {
                "_id": "MAIN",
                "id": "MAIN",
                "branch_id": "MAIN",
                "branch_name": "Main Branch",
                "store_name": "My Store",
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
        )
        logger.info("Created default store settings")

    await disconnect()
    logger.info("Seed complete")


if __name__ == "__main__":
    try:
        asyncio.run(seed())
    except (ConnectionFailure, OSError) as exc:
        # A transient Atlas failure during a release step must not stop the web process
        # from booting — /api/health reports database status and the app recovers on retry.
        logger.error("Seed skipped, MongoDB unreachable: %s", exc)
