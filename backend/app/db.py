import logging
from typing import Any

from motor.motor_asyncio import AsyncIOMotorClient, AsyncIOMotorDatabase

from .config import get_settings

logger = logging.getLogger("capapos.db")

_client: AsyncIOMotorClient | None = None
_db: AsyncIOMotorDatabase | None = None


async def connect() -> None:
    global _client, _db
    settings = get_settings()
    _client = AsyncIOMotorClient(settings.mongo_uri, serverSelectionTimeoutMS=5000)
    _db = _client[settings.mongo_db]
    await _client.admin.command("ping")
    logger.info("Connected to MongoDB database '%s'", settings.mongo_db)


async def disconnect() -> None:
    global _client, _db
    if _client is not None:
        _client.close()
    _client = None
    _db = None


def get_db() -> AsyncIOMotorDatabase:
    if _db is None:
        raise ConnectionError("Database is not connected")
    return _db


_INDEXES: list[tuple[str, Any, dict[str, Any]]] = [
    ("events", "client_event_id", {"unique": True}),
    ("users", "username", {"unique": True}),
    ("users", "updated_at", {}),
    ("products", [("branch_id", 1), ("sku", 1)], {"unique": True}),
    ("products", [("branch_id", 1), ("barcode", 1)], {"sparse": True}),
    ("products", "updated_at", {}),
    ("serialized_units", "imei_1", {"unique": True, "partialFilterExpression": {"imei_1": {"$type": "string"}}}),
    ("serialized_units", "serial_number", {"unique": True, "partialFilterExpression": {"serial_number": {"$type": "string"}}}),
    ("serialized_units", "updated_at", {}),
    ("sales", "created_at", {}),
    # Public QR verification looks up one receipt at a time.
    ("sales", "receipt_no", {}),
    ("sales", "updated_at", {}),
    ("credit_accounts", "sale_id", {"unique": True}),
    ("credit_accounts", "created_at", {}),
    ("credit_accounts", "updated_at", {}),
    ("credit_payments", [("account_id", 1), ("created_at", 1)], {}),
    ("credit_payments", "created_at", {}),
    ("vendor_credits", "updated_at", {}),
    ("vendor_credits", "status", {}),
    ("vendor_credit_payments", [("vendor_credit_id", 1), ("created_at", 1)], {}),
    ("vendor_credit_payments", "created_at", {}),
    ("audit_logs", "created_at", {}),
    ("stock_ledger", [("product_id", 1), ("created_at", 1)], {}),
    ("stock_ledger", "created_at", {}),
    ("customers", "created_at", {}),
    ("customers", "updated_at", {}),
    ("customers", "customer_type", {}),
    ("customers", [("tenant_id", 1), ("customer_type", 1)], {"sparse": True}),
    ("settings", "updated_at", {}),
    ("repair_tickets", "ticket_number", {"unique": True}),
    ("repair_tickets", "status", {}),
    ("repair_tickets", "updated_at", {}),
    ("suppliers", "name", {}),
    ("suppliers", "updated_at", {}),
    ("purchase_orders", "po_number", {"unique": True}),
    ("purchase_orders", "status", {}),
    ("purchase_orders", "updated_at", {}),
    ("subscriptions", "tenant_id", {"unique": True}),
    ("subscriptions", "status", {}),
    ("subscriptions", "updated_at", {}),
    ("billing_transactions", "reference", {"unique": True}),
    ("billing_transactions", "tenant_id", {}),
    ("billing_transactions", "created_at", {}),
    ("expenses", "date", {}),
    ("expenses", "created_at", {}),
    ("expenses", "updated_at", {}),
    ("cash_drawer_shifts", "staff_id", {}),
    ("cash_drawer_shifts", "status", {}),
    ("cash_drawer_shifts", "created_at", {}),
    ("cash_drawer_shifts", "updated_at", {}),
]


async def ensure_indexes() -> None:
    """Create every index, one at a time.

    A single pre-existing conflict (duplicate SKU, index with the same name and
    different options) must not stop the remaining indexes from being built.
    """
    db = get_db()
    for collection, keys, kwargs in _INDEXES:
        try:
            await db[collection].create_index(keys, **kwargs)
        except Exception as exc:  # noqa: BLE001 - keep boot resilient on a shared cluster
            logger.warning("Could not ensure index on %s %s: %s", collection, keys, exc)
