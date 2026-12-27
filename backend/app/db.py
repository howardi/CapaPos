import logging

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


async def ensure_indexes() -> None:
    db = get_db()
    await db.events.create_index("client_event_id", unique=True)
    await db.users.create_index("username", unique=True)
    await db.products.create_index([("branch_id", 1), ("sku", 1)], unique=True)
    await db.products.create_index([("branch_id", 1), ("barcode", 1)], sparse=True)
    await db.serialized_units.create_index(
        "imei_1", unique=True, partialFilterExpression={"imei_1": {"$type": "string"}}
    )
    await db.serialized_units.create_index(
        "serial_number",
        unique=True,
        partialFilterExpression={"serial_number": {"$type": "string"}},
    )
    await db.sales.create_index("created_at")
    await db.sales.create_index("receipt_no")
    await db.credit_accounts.create_index("sale_id", unique=True)
    await db.credit_accounts.create_index("created_at")
    await db.credit_accounts.create_index("updated_at")
    await db.credit_payments.create_index([("account_id", 1), ("created_at", 1)])
    await db.credit_payments.create_index("created_at")
    await db.vendor_credits.create_index("updated_at")
    await db.vendor_credits.create_index("status")
    await db.vendor_credit_payments.create_index([("vendor_credit_id", 1), ("created_at", 1)])
    await db.vendor_credit_payments.create_index("created_at")
    await db.audit_logs.create_index("created_at")
    await db.stock_ledger.create_index([("product_id", 1), ("created_at", 1)])
    await db.stock_ledger.create_index("created_at")
    await db.customers.create_index("created_at")
    await db.serialized_units.create_index("updated_at")
    await db.products.create_index("updated_at")
    await db.sales.create_index("updated_at")
    # Public QR verification looks up one receipt at a time.
    await db.sales.create_index("receipt_no")
    await db.customers.create_index("updated_at")
    await db.settings.create_index("updated_at")
    await db.users.create_index("updated_at")
    await db.repair_tickets.create_index("ticket_number", unique=True)
    await db.repair_tickets.create_index("status")
    await db.repair_tickets.create_index("updated_at")
    await db.suppliers.create_index("name")
    await db.suppliers.create_index("updated_at")
    await db.purchase_orders.create_index("po_number", unique=True)
    await db.purchase_orders.create_index("status")
    await db.purchase_orders.create_index("updated_at")
    await db.subscriptions.create_index("tenant_id", unique=True)
    await db.subscriptions.create_index("status")
    await db.subscriptions.create_index("updated_at")
    await db.billing_transactions.create_index("reference", unique=True)
    await db.billing_transactions.create_index("tenant_id")
    await db.billing_transactions.create_index("created_at")
    await db.expenses.create_index("date")
    await db.expenses.create_index("created_at")
    await db.expenses.create_index("updated_at")
    await db.cash_drawer_shifts.create_index("staff_id")
    await db.cash_drawer_shifts.create_index("status")
    await db.cash_drawer_shifts.create_index("created_at")
    await db.cash_drawer_shifts.create_index("updated_at")
    await db.customers.create_index("customer_type")
    await db.customers.create_index([("tenant_id", 1), ("customer_type", 1)], sparse=True)
