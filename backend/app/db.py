import logging
from typing import Any

from motor.motor_asyncio import AsyncIOMotorClient, AsyncIOMotorDatabase

from .config import get_settings

logger = logging.getLogger("uchpos.db")

_client: AsyncIOMotorClient | None = None
_db: AsyncIOMotorDatabase | None = None

# A cold serverless instance pays DNS + SRV + TLS to a cluster in another region, which
# regularly takes longer than the driver default; too small a budget shows up as a
# ServerSelectionTimeoutError that looks identical to an unreachable cluster.
_SERVER_SELECTION_TIMEOUT_MS = 15000


def init_client() -> None:
    """Build the driver objects. Cheap and loop-free, so it can run at import time.

    A serverless instance may answer a request before (or without) the ASGI lifespan
    startup event, which used to leave get_db() raising ConnectionError on every call.
    """
    global _client, _db
    if _db is not None:
        return
    settings = get_settings()
    _client = AsyncIOMotorClient(
        settings.mongo_uri, serverSelectionTimeoutMS=_SERVER_SELECTION_TIMEOUT_MS
    )
    _db = _client[settings.mongo_db]


async def connect() -> None:
    init_client()
    await _client.admin.command("ping")
    logger.info("Connected to MongoDB database '%s'", get_settings().mongo_db)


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
    # Idempotency is per tenant: one store must not be able to swallow another
    # store's event by reusing its client_event_id.
    ("events", [("tenant_id", 1), ("client_event_id", 1)], {"unique": True}),
    # Usernames stay global because /api/auth/login resolves a user by username alone.
    ("users", "username", {"unique": True}),
    # Catalog codes are only unique inside a store — two shops may both stock "CHG-01".
    ("products", [("tenant_id", 1), ("branch_id", 1), ("sku", 1)], {"unique": True}),
    ("products", [("tenant_id", 1), ("branch_id", 1), ("barcode", 1)], {"sparse": True}),
    ("serialized_units", [("tenant_id", 1), ("imei_1", 1)],
     {"unique": True, "partialFilterExpression": {"tenant_id": {"$type": "string"}, "imei_1": {"$type": "string"}}}),
    ("serialized_units", [("tenant_id", 1), ("serial_number", 1)],
     {"unique": True, "partialFilterExpression": {"tenant_id": {"$type": "string"}, "serial_number": {"$type": "string"}}}),
    ("repair_tickets", [("tenant_id", 1), ("ticket_number", 1)], {"unique": True}),
    ("purchase_orders", [("tenant_id", 1), ("po_number", 1)], {"unique": True}),
    ("warranty_claims", [("tenant_id", 1), ("claim_number", 1)], {"unique": True}),
    # A public signing token resolves by its hash and exactly once, so the hash is both the
    # lookup key and the thing that must never repeat. Only the digest is ever stored.
    ("signature_links", "token_hash", {"unique": True}),
    ("signature_links", [("tenant_id", 1), ("sale_id", 1)], {}),
    # Every sync pull filters on tenant + watermark, so the delta indexes lead with tenant.
    ("users", [("tenant_id", 1), ("updated_at", 1)], {}),
    ("products", [("tenant_id", 1), ("updated_at", 1)], {}),
    ("serialized_units", [("tenant_id", 1), ("updated_at", 1)], {}),
    ("sales", [("tenant_id", 1), ("updated_at", 1)], {}),
    ("credit_accounts", [("tenant_id", 1), ("updated_at", 1)], {}),
    ("vendor_credits", [("tenant_id", 1), ("updated_at", 1)], {}),
    ("vendor_credit_payments", [("tenant_id", 1), ("updated_at", 1)], {}),
    ("creditor_payments", [("tenant_id", 1), ("created_at", 1)], {}),
    ("audit_logs", [("tenant_id", 1), ("updated_at", 1)], {}),
    ("repair_tickets", [("tenant_id", 1), ("updated_at", 1)], {}),
    ("suppliers", [("tenant_id", 1), ("updated_at", 1)], {}),
    ("purchase_orders", [("tenant_id", 1), ("updated_at", 1)], {}),
    ("expenses", [("tenant_id", 1), ("updated_at", 1)], {}),
    ("cash_drawer_shifts", [("tenant_id", 1), ("updated_at", 1)], {}),
    ("warranty_claims", [("tenant_id", 1), ("updated_at", 1)], {}),
    ("riders", [("tenant_id", 1), ("updated_at", 1)], {}),
    # The POS rider picker only lists active rows, and one store's directory is small —
    # the index is here so the filter never turns into a collection scan on a busy till.
    ("riders", [("tenant_id", 1), ("active", 1)], {}),
    ("customers", [("tenant_id", 1), ("updated_at", 1)], {}),
    ("transfers", [("tenant_id", 1), ("updated_at", 1)], {}),
    ("stock_ledger", [("tenant_id", 1), ("updated_at", 1)], {}),
    ("settings", [("tenant_id", 1), ("updated_at", 1)], {}),
    ("credit_payments", [("tenant_id", 1), ("updated_at", 1)], {}),
    ("sales", "created_at", {}),
    # Public QR verification looks up one receipt at a time.
    ("sales", "receipt_no", {}),
    # One credit account per sale, inside a store. An imported opening balance has no
    # sale behind it (blank sale_id), so the filter skips those instead of letting the
    # first one block every later opening balance.
    ("credit_accounts", [("tenant_id", 1), ("sale_id", 1)],
     {"unique": True,
      "partialFilterExpression": {"tenant_id": {"$type": "string"}, "sale_id": {"$gt": ""}}}),
    ("credit_accounts", "created_at", {}),
    ("credit_payments", [("account_id", 1), ("created_at", 1)], {}),
    ("credit_payments", "created_at", {}),
    ("vendor_credit_payments", [("vendor_credit_id", 1), ("created_at", 1)], {}),
    ("vendor_credit_payments", "created_at", {}),
    ("creditor_payments", [("purchase_order_id", 1), ("created_at", 1)], {}),
    ("vendor_credits", "status", {}),
    ("audit_logs", "created_at", {}),
    ("stock_ledger", [("product_id", 1), ("created_at", 1)], {}),
    ("stock_ledger", "created_at", {}),
    ("customers", "created_at", {}),
    ("customers", [("tenant_id", 1), ("customer_type", 1)], {"sparse": True}),
    ("repair_tickets", "status", {}),
    ("suppliers", "name", {}),
    ("purchase_orders", "status", {}),
    ("subscriptions", "tenant_id", {"unique": True}),
    ("subscriptions", "status", {}),
    ("subscriptions", "updated_at", {}),
    ("billing_transactions", "reference", {"unique": True}),
    ("billing_transactions", "tenant_id", {}),
    ("billing_transactions", "created_at", {}),
    ("expenses", "date", {}),
    ("expenses", "created_at", {}),
    ("cash_drawer_shifts", "staff_id", {}),
    ("cash_drawer_shifts", "status", {}),
    ("cash_drawer_shifts", "created_at", {}),
    # A cashier may only list their own drawer while a manager lists the whole tenant's, so both
    # shift queries lead with tenant_id. The bare indexes above predate tenant stamping.
    ("cash_drawer_shifts", [("tenant_id", 1), ("staff_id", 1), ("status", 1)], {}),
    ("cash_drawer_shifts", [("tenant_id", 1), ("opened_at", 1)], {}),
    # Closing a drawer re-reads exactly the receipts stamped with its shift_id.
    ("sales", [("tenant_id", 1), ("shift_id", 1)], {}),
    # Login throttling rows are only useful for a few minutes; the TTL reaper keeps a
    # guessing run from leaving permanent residue in the cluster.
    ("login_attempts", "expires_at", {"expireAfterSeconds": 0}),
]

# Sync pulls filter every tenant collection on the server's own receipt stamp, so the
# replication cursor needs an index beside the legacy client-clock one above.
_INDEXES += [
    (collection, [("tenant_id", 1), ("synced_at", 1)], {})
    for collection in (
        "users", "products", "serialized_units", "sales", "credit_accounts",
        "vendor_credits", "vendor_credit_payments", "audit_logs", "repair_tickets",
        "suppliers", "purchase_orders", "expenses", "cash_drawer_shifts", "customers",
        "transfers", "stock_ledger", "settings", "credit_payments", "creditor_payments",
        "warranty_claims", "riders",
    )
]

# Single-tenant uniques and bare watermarks from before tenant stamping. They are
# dropped first because Mongo keeps an old index unless told otherwise, and a
# leftover global unique (branch_id, sku) would reject a second store's identical SKU.
_LEGACY_INDEXES: dict[str, list[str]] = {
    "events": ["client_event_id_1"],
    "users": ["updated_at_1"],
    "products": ["branch_id_1_sku_1", "branch_id_1_barcode_1", "updated_at_1"],
    "serialized_units": ["imei_1_1", "serial_number_1", "updated_at_1"],
    "sales": ["updated_at_1"],
    "credit_accounts": ["updated_at_1", "sale_id_1"],
    "credit_payments": ["updated_at_1"],
    "vendor_credits": ["updated_at_1"],
    "vendor_credit_payments": ["updated_at_1"],
    "audit_logs": ["updated_at_1"],
    "repair_tickets": ["ticket_number_1", "updated_at_1"],
    "suppliers": ["updated_at_1"],
    "purchase_orders": ["po_number_1", "updated_at_1"],
    "expenses": ["updated_at_1"],
    "cash_drawer_shifts": ["updated_at_1"],
    "customers": ["updated_at_1", "customer_type_1"],
    "transfers": ["updated_at_1"],
    "stock_ledger": ["updated_at_1"],
    "settings": ["updated_at_1"],
}


async def ensure_indexes() -> None:
    """Drop superseded indexes, then create every index, one at a time.

    A single pre-existing conflict (duplicate SKU, index with the same name and
    different options) must not stop the remaining indexes from being built.
    """
    db = get_db()
    for collection, names in _LEGACY_INDEXES.items():
        for name in names:
            try:
                await db[collection].drop_index(name)
            except Exception:  # noqa: BLE001 - absent legacy index is the normal case
                pass
    for collection, keys, kwargs in _INDEXES:
        try:
            await db[collection].create_index(keys, **kwargs)
        except Exception as exc:  # noqa: BLE001 - keep boot resilient on a shared cluster
            logger.warning("Could not ensure index on %s %s: %s", collection, keys, exc)
