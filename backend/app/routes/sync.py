import logging
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pymongo.errors import DuplicateKeyError

from ..db import get_db
from ..models import SyncEventIn, SyncPushIn, SyncPushOut, SyncPushResult
from ..plans import enforce_limit
from ..security import current_tenant_id, current_user, new_id, now_iso

logger = logging.getLogger("capapos.sync")

router = APIRouter(prefix="/api/sync", tags=["sync"])

# Entity types a cashier may push; managers/admins can push everything.
CASHIER_ALLOWED = {"sale", "customer"}


def _conflict(event_id: str, message: str) -> SyncPushResult:
    return SyncPushResult(client_event_id=event_id, status="conflict", message=message)


async def _claim_event(db, tenant_id: str, event: SyncEventIn) -> bool:
    """Atomically claim a client_event_id within the tenant via the unique
    compound index. False means this tenant already claimed or applied it, so
    the caller must not apply it again (offline re-push idempotency)."""
    try:
        await db.events.insert_one(
            {
                "_id": f"{tenant_id}:{event.client_event_id}",
                "tenant_id": tenant_id,
                "client_event_id": event.client_event_id,
                "entity_type": event.entity_type,
                "action": event.action,
                "payload": event.payload,
                "created_at": event.created_at,
                "processed_at": now_iso(),
                "status": "processing",
                "message": "",
                "processed_by": "server",
            }
        )
        return True
    except DuplicateKeyError:
        return False


async def _finalize_event(db, tenant_id: str, event: SyncEventIn, result_status: str, message: str) -> None:
    await db.events.update_one(
        {"_id": f"{tenant_id}:{event.client_event_id}"},
        {"$set": {"status": result_status, "message": message, "processed_at": now_iso()}},
    )


async def _upsert_with_staleness(
    db, tenant_id: str, collection: str, payload: dict[str, Any]
) -> tuple[bool, str]:
    """Insert or replace a doc inside the tenant; refuse to overwrite newer server state."""
    doc_id = payload.get("id")
    if not doc_id:
        return False, "Payload is missing 'id'"
    incoming_updated = payload.get("updated_at") or ""
    existing = await db[collection].find_one({"_id": doc_id, "tenant_id": tenant_id})
    if existing and (existing.get("updated_at") or "") > incoming_updated:
        return False, "Stale write rejected: a newer version exists on the server"
    doc = {
        **payload,
        "_id": doc_id,
        "tenant_id": tenant_id,
        "updated_at": incoming_updated or now_iso(),
    }
    try:
        await db[collection].replace_one({"_id": doc_id, "tenant_id": tenant_id}, doc, upsert=True)
    except DuplicateKeyError:
        return False, "Duplicate unique field (SKU, barcode, IMEI or serial number) in this store"
    return True, ""


async def _apply_sale(
    db, tenant_id: str, event: SyncEventIn, payload: dict[str, Any]
) -> SyncPushResult:
    sale = payload.get("sale") or payload
    items = sale.get("items") or []
    if not items:
        return _conflict(event.client_event_id, "Sale has no line items")

    serialized_items = [i for i in items if i.get("type") == "serialized"]
    accessory_items = [i for i in items if i.get("type") == "accessory"]

    # Pre-flight checks (standalone-friendly alternative to multi-doc transactions).
    unit_ids = [i["entity_id"] for i in serialized_items if i.get("entity_id")]
    units = {}
    if unit_ids:
        cursor = db.serialized_units.find({"_id": {"$in": unit_ids}, "tenant_id": tenant_id})
        units = {u["_id"]: u async for u in cursor}
    for item in serialized_items:
        unit = units.get(item.get("entity_id"))
        label = item.get("serial_or_sku") or item.get("entity_id")
        if unit is None:
            return _conflict(event.client_event_id, f"Device {label} not found on the server")
        if unit.get("status") != "in_stock":
            return _conflict(
                event.client_event_id,
                f"Device {label} is not in stock on the server (status: {unit.get('status')})",
            )

    for item in accessory_items:
        product = await db.products.find_one({"_id": item.get("entity_id"), "tenant_id": tenant_id})
        if product is None:
            return _conflict(
                event.client_event_id,
                f"Accessory {item.get('name') or item.get('entity_id')} not found on the server",
            )
        qty = int(item.get("qty") or 0)
        if int(product.get("quantity_on_hand") or 0) < qty:
            return _conflict(
                event.client_event_id,
                f"Insufficient stock for {item.get('name')}: "
                f"server has {product.get('quantity_on_hand')}, sale needs {qty}",
            )

    # Apply: mark serialized units sold.
    sold_at = now_iso()
    for item in serialized_items:
        await db.serialized_units.update_one(
            {"_id": item["entity_id"], "tenant_id": tenant_id},
            {
                "$set": {
                    "status": "sold",
                    "sale_id": sale.get("id"),
                    "sold_at": sold_at,
                    "updated_at": sold_at,
                }
            },
        )

    # Apply: register traded-in devices (pending manager check; insert-only so an
    # already-known IMEI/unit id on the server is never clobbered).
    for unit in payload.get("trade_in_units") or []:
        unit_id = unit.get("id")
        if not unit_id:
            continue
        existing_unit = await db.serialized_units.find_one({"_id": unit_id, "tenant_id": tenant_id})
        if existing_unit is None:
            doc = {**unit, "_id": unit_id, "tenant_id": tenant_id, "updated_at": unit.get("updated_at") or sold_at}
            try:
                await db.serialized_units.replace_one(
                    {"_id": unit_id, "tenant_id": tenant_id}, doc, upsert=True
                )
            except DuplicateKeyError:
                pass

    # Apply: decrement accessories and write ledger entries (deltas, never blind overwrites).
    for item in accessory_items:
        await db.products.update_one(
            {"_id": item["entity_id"], "tenant_id": tenant_id},
            {"$inc": {"quantity_on_hand": -int(item.get("qty") or 0)}, "$set": {"updated_at": sold_at}},
        )
    ledger_entries = payload.get("ledger_entries") or []
    for entry in ledger_entries:
        doc = {
            **entry,
            "_id": entry.get("id") or new_id(),
            "tenant_id": tenant_id,
            "created_at": entry.get("created_at") or sale.get("created_at") or sold_at,
        }
        try:
            await db.stock_ledger.replace_one({"_id": doc["_id"], "tenant_id": tenant_id}, doc, upsert=True)
        except DuplicateKeyError:
            pass

    sale_doc = {
        **sale,
        "_id": sale.get("id") or new_id(),
        "tenant_id": tenant_id,
        "status": "completed",
        "updated_at": sold_at,
    }
    try:
        await db.sales.replace_one({"_id": sale_doc["_id"], "tenant_id": tenant_id}, sale_doc, upsert=True)
    except DuplicateKeyError:
        pass
    return SyncPushResult(client_event_id=event.client_event_id, status="applied")


async def _apply_sale_update(
    db, tenant_id: str, event: SyncEventIn, payload: dict[str, Any]
) -> SyncPushResult:
    """Return/refund: payload carries the updated sale plus restock instructions."""
    sale = payload.get("sale") or payload
    sale_id = sale.get("id")
    if not sale_id:
        return _conflict(event.client_event_id, "Return is missing sale id")
    existing = await db.sales.find_one({"_id": sale_id, "tenant_id": tenant_id})
    if existing is None:
        return _conflict(event.client_event_id, "Original sale not found on the server")
    if existing.get("status") == "returned":
        return _conflict(event.client_event_id, "Sale was already returned on the server")

    ts = now_iso()
    restock_units = payload.get("restock_units") or []
    for spec in restock_units:
        unit = await db.serialized_units.find_one(
            {"_id": spec.get("unit_id"), "tenant_id": tenant_id}
        )
        if unit is not None:
            await db.serialized_units.update_one(
                {"_id": spec["unit_id"], "tenant_id": tenant_id},
                {"$set": {"status": spec.get("new_status") or "returned", "updated_at": ts}},
            )

    ledger_entries = payload.get("ledger_entries") or []
    for entry in ledger_entries:
        await db.products.update_one(
            {"_id": entry.get("product_id"), "tenant_id": tenant_id},
            {"$inc": {"quantity_on_hand": int(entry.get("change") or 0)}, "$set": {"updated_at": ts}},
        )
        doc = {
            **entry,
            "_id": entry.get("id") or new_id(),
            "tenant_id": tenant_id,
            "created_at": entry.get("created_at") or ts,
        }
        try:
            await db.stock_ledger.replace_one({"_id": doc["_id"], "tenant_id": tenant_id}, doc, upsert=True)
        except DuplicateKeyError:
            pass

    sale_doc = {**sale, "_id": sale_id, "tenant_id": tenant_id, "updated_at": ts}
    await db.sales.replace_one({"_id": sale_id, "tenant_id": tenant_id}, sale_doc, upsert=True)
    return SyncPushResult(client_event_id=event.client_event_id, status="applied")


async def _apply_stock_ledger(
    db, tenant_id: str, event: SyncEventIn, payload: dict[str, Any]
) -> SyncPushResult:
    product_id = payload.get("product_id")
    change = int(payload.get("change") or 0)
    product = await db.products.find_one({"_id": product_id, "tenant_id": tenant_id})
    if product is None:
        return _conflict(event.client_event_id, f"Product {product_id} not found on the server")
    current = int(product.get("quantity_on_hand") or 0)
    if current + change < 0:
        return _conflict(
            event.client_event_id,
            f"Adjustment of {change:+d} would make stock negative (current: {current})",
        )
    ts = now_iso()
    await db.products.update_one(
        {"_id": product_id, "tenant_id": tenant_id},
        {"$inc": {"quantity_on_hand": change}, "$set": {"updated_at": ts}},
    )
    doc = {
        **payload,
        "_id": payload.get("id") or new_id(),
        "tenant_id": tenant_id,
        "created_at": payload.get("created_at") or ts,
    }
    try:
        await db.stock_ledger.replace_one({"_id": doc["_id"], "tenant_id": tenant_id}, doc, upsert=True)
    except DuplicateKeyError:
        pass
    return SyncPushResult(client_event_id=event.client_event_id, status="applied")


def _collection_for(entity_type: str) -> str:
    return {
        "credit_account": "credit_accounts",
        "credit_payment": "credit_payments",
        "audit_log": "audit_logs",
    }[entity_type]


async def process_event(
    db, tenant_id: str, event: SyncEventIn, user_role: str
) -> SyncPushResult:
    # Zero-trust: the tenant on the event must match the JWT's tenant.
    if event.tenant_id != tenant_id:
        return _conflict(
            event.client_event_id,
            "Event tenant mismatch: queued event does not belong to this store",
        )

    # Claim the id first: if anything was recorded before, do not re-apply.
    if not await _claim_event(db, tenant_id, event):
        existing = await db.events.find_one(
            {"tenant_id": tenant_id, "client_event_id": event.client_event_id}
        )
        if existing is not None and existing.get("status") == "applied":
            return SyncPushResult(
                client_event_id=event.client_event_id, status="duplicate", message="Already applied"
            )
        if existing is not None and existing.get("status") == "processing":
            return _conflict(
                event.client_event_id,
                "A previous attempt did not complete; use Retry after confirming the server state",
            )
        return _conflict(event.client_event_id, (existing or {}).get("message") or "Previously conflicted")

    try:
        if event.entity_type not in CASHIER_ALLOWED and user_role == "cashier":
            result = _conflict(
                event.client_event_id,
                "Cashiers cannot push stock changes; ask a manager to perform this action online",
            )
        else:
            payload = event.payload or {}
            if event.entity_type == "sale" and event.action == "create":
                result = await _apply_sale(db, tenant_id, event, payload)
            elif event.entity_type == "sale" and event.action == "update":
                result = await _apply_sale_update(db, tenant_id, event, payload)
            elif event.entity_type == "stock_ledger" and event.action == "adjust":
                result = await _apply_stock_ledger(db, tenant_id, event, payload)
            elif event.entity_type == "product":
                if event.action == "create":
                    device_count = await db.serialized_units.count_documents({"tenant_id": tenant_id}) \
                        + await db.products.count_documents({"tenant_id": tenant_id})
                    try:
                        await enforce_limit(tenant_id, "max_devices", device_count)
                    except HTTPException as exc:
                        result = _conflict(event.client_event_id, exc.detail)
                        await _finalize_event(db, tenant_id, event, result.status, result.message)
                        return result
                elif event.action == "update":
                    payload = {**payload}
                    payload.pop("quantity_on_hand", None)  # quantities only change via ledger deltas
                ok, message = await _upsert_with_staleness(db, tenant_id, "products", payload)
                result = (
                    SyncPushResult(client_event_id=event.client_event_id, status="applied")
                    if ok
                    else _conflict(event.client_event_id, message)
                )
            elif event.entity_type == "serialized_unit":
                if event.action == "create":
                    device_count = await db.serialized_units.count_documents({"tenant_id": tenant_id}) \
                        + await db.products.count_documents({"tenant_id": tenant_id})
                    try:
                        await enforce_limit(tenant_id, "max_devices", device_count)
                    except HTTPException as exc:
                        result = _conflict(event.client_event_id, exc.detail)
                        await _finalize_event(db, tenant_id, event, result.status, result.message)
                        return result
                ok, message = await _upsert_with_staleness(db, tenant_id, "serialized_units", payload)
                result = (
                    SyncPushResult(client_event_id=event.client_event_id, status="applied")
                    if ok
                    else _conflict(event.client_event_id, message)
                )
            elif event.entity_type == "customer":
                ok, message = await _upsert_with_staleness(db, tenant_id, "customers", payload)
                result = (
                    SyncPushResult(client_event_id=event.client_event_id, status="applied")
                    if ok
                    else _conflict(event.client_event_id, message)
                )
            elif event.entity_type == "transfer":
                ok, message = await _upsert_with_staleness(db, tenant_id, "transfers", payload)
                result = (
                    SyncPushResult(client_event_id=event.client_event_id, status="applied")
                    if ok
                    else _conflict(event.client_event_id, message)
                )
            elif event.entity_type == "settings":
                ok, message = await _upsert_with_staleness(db, tenant_id, "settings", payload)
                result = (
                    SyncPushResult(client_event_id=event.client_event_id, status="applied")
                    if ok
                    else _conflict(event.client_event_id, message)
                )
            elif event.entity_type in ("credit_account", "credit_payment", "audit_log"):
                ok, message = await _upsert_with_staleness(
                    db, tenant_id, _collection_for(event.entity_type), payload
                )
                result = (
                    SyncPushResult(client_event_id=event.client_event_id, status="applied")
                    if ok
                    else _conflict(event.client_event_id, message)
                )
            else:
                result = _conflict(
                    event.client_event_id,
                    f"Unsupported combination: {event.entity_type}/{event.action}",
                )
    except Exception as exc:  # noqa: BLE001 - one bad event must not kill the batch
        logger.exception("Failed to process event %s", event.client_event_id)
        result = _conflict(event.client_event_id, f"Server error: {exc}")

    await _finalize_event(db, tenant_id, event, result.status, result.message)
    return result


@router.post("/push", response_model=SyncPushOut)
async def sync_push(
    body: SyncPushIn,
    user: dict = Depends(current_user),
    tenant_id: str = Depends(current_tenant_id),
) -> SyncPushOut:
    db = get_db()
    results: list[SyncPushResult] = []
    # Earlier timestamps win: process in chronological order so the first
    # terminal to sell an IMEI is the one the server accepts.
    for event in sorted(body.events, key=lambda e: e.created_at):
        try:
            results.append(await process_event(db, tenant_id, event, user["role"]))
        except Exception as exc:  # noqa: BLE001 - safety net for claim-time DB errors
            logger.exception("Failed to process event %s", event.client_event_id)
            results.append(_conflict(event.client_event_id, f"Server error: {exc}"))
    return SyncPushOut(results=results, server_time=now_iso())


def _parse_since(since: str) -> str:
    if not since:
        return ""
    if len(since) < 10 or "T" not in since:
        raise HTTPException(status_code=422, detail="'since' must be an ISO-8601 timestamp")
    return since


@router.get("/pull")
async def sync_pull(
    since: str = Query(default="", description="ISO-8601 timestamp of last successful pull"),
    user: dict = Depends(current_user),
    tenant_id: str = Depends(current_tenant_id),
) -> dict[str, Any]:
    db = get_db()
    since = _parse_since(since)

    async def _fetch(collection: str, ts_field: str = "updated_at") -> list[dict[str, Any]]:
        docs = []
        query = {"tenant_id": tenant_id}
        if since:
            query[ts_field] = {"$gt": since}
        cursor = db[collection].find(query)
        async for doc in cursor:
            doc.pop("_id", None)
            docs.append(doc)
        return docs

    if user["role"] == "cashier":
        users_out = []
    else:
        users_out = [
            {k: u.get(k) for k in ("id", "username", "display_name", "role", "active", "updated_at")}
            for u in await _fetch("users")
        ]

    return {
        "server_time": now_iso(),
        "tenant_id": tenant_id,
        "products": await _fetch("products"),
        "serialized_units": await _fetch("serialized_units"),
        "sales": await _fetch("sales"),
        "customers": await _fetch("customers"),
        "stock_ledger": await _fetch("stock_ledger", ts_field="created_at"),
        "users": users_out,
        "settings": await _fetch("settings"),
        "transfers": await _fetch("transfers"),
    }
