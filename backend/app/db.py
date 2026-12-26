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


async def _drop_legacy_indexes(db: AsyncIOMotorDatabase) -> None:
    """Remove pre-multi-tenant global-unique indexes so identical SKUs/IMEIs can
    exist in different tenants. Ignored when the index does not exist."""
    legacy = {
        "users": ["username_1"],
        "events": ["client_event_id_1"],
        "products": ["branch_id_1_sku_1", "branch_id_1_barcode_1"],
        "serialized_units": ["imei_1_1", "serial_number_1"],
        "sales": ["receipt_no_1"],
    }
    for collection, names in legacy.items():
        for name in names:
            try:
                await db[collection].drop_index(name)
                logger.info("Dropped legacy index %s.%s", collection, name)
            except Exception:  # noqa: BLE001 - index may not exist
                pass


async def ensure_indexes() -> None:
    db = get_db()
    await _drop_legacy_indexes(db)

    # Platform-level collections
    await db.tenants.create_index("slug", unique=True)
    await db.tenants.create_index("created_at")

    # Staff users: username uniqueness is scoped to the tenant (super_admin has
    # no tenant_id, so the sparse index leaves platform accounts unconstrained).
    await db.users.create_index(
        [("tenant_id", 1), ("username", 1)], unique=True, sparse=True
    )
    await db.users.create_index("tenant_id")
    await db.users.create_index("updated_at")

    # Sync idempotency per tenant
    await db.events.create_index([("tenant_id", 1), ("client_event_id", 1)], unique=True)
    await db.events.create_index("tenant_id")

    # Serialized devices: IMEI/serial uniqueness is per-tenant
    await db.serialized_units.create_index(
        [("tenant_id", 1), ("imei_1", 1)],
        unique=True,
        partialFilterExpression={"imei_1": {"$type": "string"}},
    )
    await db.serialized_units.create_index(
        [("tenant_id", 1), ("serial_number", 1)],
        unique=True,
        partialFilterExpression={"serial_number": {"$type": "string"}},
    )
    await db.serialized_units.create_index("tenant_id")
    await db.serialized_units.create_index("updated_at")

    # Accessories: SKU/barcode uniqueness is per-tenant
    await db.products.create_index([("tenant_id", 1), ("sku", 1)], unique=True)
    await db.products.create_index([("tenant_id", 1), ("barcode", 1)], sparse=True)
    await db.products.create_index("tenant_id")
    await db.products.create_index("updated_at")

    # Sales: receipt numbers are unique within a tenant
    await db.sales.create_index(
        [("tenant_id", 1), ("receipt_no", 1)],
        unique=True,
        partialFilterExpression={"receipt_no": {"$type": "string"}},
    )
    await db.sales.create_index([("tenant_id", 1), ("created_at", 1)])
    await db.sales.create_index("updated_at")

    await db.stock_ledger.create_index([("tenant_id", 1), ("created_at", 1)])
    await db.customers.create_index([("tenant_id", 1), ("created_at", 1)])
    await db.customers.create_index([("tenant_id", 1), ("updated_at", 1)])
    await db.transfers.create_index([("tenant_id", 1), ("created_at", 1)])
    await db.transfers.create_index("tenant_id")
    await db.settings.create_index("tenant_id")
    await db.settings.create_index("updated_at")
    await db.branches.create_index([("tenant_id", 1), ("name", 1)])
    await db.audit_logs.create_index([("tenant_id", 1), ("created_at", 1)])
    await db.credit_accounts.create_index([("tenant_id", 1), ("customer_id", 1)], unique=True)
    await db.credit_payments.create_index([("tenant_id", 1), ("created_at", 1)])
