import asyncio
import json
import logging
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pymongo.errors import DuplicateKeyError

from ..audit import log_audit
from ..db import get_db
from ..models import (
    MAX_SIGNATURE_CHARS,
    SIGNATURE_IMAGE_PREFIXES,
    SyncEventIn,
    SyncPushIn,
    SyncPushOut,
    SyncPushResult,
)
from ..security import current_user, new_id, now_iso, settings_doc_id
from .billing import resolve_tenant_id

logger = logging.getLogger("uchpos.sync")

router = APIRouter(prefix="/api/sync", tags=["sync"])

# Entity types a cashier may push; managers/admins can push everything.
# credit_account updates (terms/waivers) are deliberately excluded.
# vendor_credit is excluded too: recording items collected moves stock,
# which is a manager action. Cashiers may still record vendor payments.
# audit_log is insert-only and can never be edited, so cashiers may append it.
# Cashiers open/close their own drawer, so cash_drawer_shift is allowed;
# expenses stay manager+.
# rider + sale_delivery are allowed: sending a parcel out and walking it through the
# statuses is counter work. Settling the money a rider owes stays a manager action and
# is gated in the app, not here.
CASHIER_ALLOWED = {
    "sale",
    "sale_signature",
    "sale_delivery",
    "customer",
    "credit_payment",
    "vendor_credit_payment",
    "audit_log",
    "cash_drawer_shift",
    "rider",
}

DELIVERY_STATUSES = {"pending_dispatch", "out_for_delivery", "delivered", "failed"}

# Length caps on the dispatch snapshot: the rider's name and phone are copied onto the sale so a
# reprint years later still says who carried the box, and an unbounded string here would park
# arbitrary text on every sale document.
_DELIVERY_FIELD_LIMITS = {
    "rider_id": 64,
    "rider_name": 120,
    "rider_phone": 40,
    "delivery_address": 400,
    # Proof of delivery. The recipient and the staff account that tapped confirm are one line each;
    # the note is a doorstep sentence, and `pod_by_name` is the copy that survives the staff member
    # later leaving the roster.
    "pod_recipient": 120,
    "pod_note": 300,
    "pod_by": 64,
    "pod_by_name": 120,
}

# How an expense left the shop. Absent means "recorded before this field existed", which the app shows
# as Unspecified; anything else is either a client bug or a push built to corrupt the Money Out ledger.
EXPENSE_PAYMENT_METHODS = {"cash", "bank_transfer", "pos_card", "other"}

# The item picker squeezes a photo to 320px and 50KB before it is queued, so a longer string is not
# an image this app made. Bounding it here is what stops a hostile client from parking megabytes of
# arbitrary base64 on every product or device document a store owns.
_MAX_ITEM_IMAGE_CHARS = 52_000

# What a canvas can encode. A bare `data:image/` test still admits SVG, which is markup rather than
# pixels, so an item photo is accepted only as one of the raster types the picker can produce.
_ITEM_IMAGE_PREFIXES = ("data:image/png", "data:image/webp", "data:image/jpeg")

# The two images a delivery confirmation can carry, each capped at what the app's own compression
# helper produces. A base64 blob parked on a sale document is downloaded by every till that pulls it,
# so an unbounded field here would stall a whole store's outbox behind one rider's phone photo.
_DELIVERY_IMAGE_LIMITS = {
    "pod_signature": (MAX_SIGNATURE_CHARS, "signature"),
    "pod_photo": (_MAX_ITEM_IMAGE_CHARS, "photo"),
}


class _ForeignRecordError(Exception):
    """A sync write tried to overwrite a record that another store owns."""


class _StampedCollection:
    """Pass-through collection that stamps server receipt time onto every write.

    A terminal records a sale offline with its own clock, so the document can arrive
    days later carrying an `updated_at` that is already behind the watermark its peers
    pulled. Replication therefore keys on `synced_at`, which only this server writes.

    Every `replace_one` keyed by a client-supplied `_id` also has to prove ownership:
    an upsert on a foreign id would otherwise hand that record to the attacker's store
    and delete it from its real owner's pulls.
    """

    def __init__(self, collection: Any, stamp: str, tenant_id: str = "", name: str = "") -> None:
        self._collection = collection
        self._stamp = stamp
        self._tenant_id = tenant_id
        self._name = name

    def __getattr__(self, name: str) -> Any:
        if name == "replace_one":
            return self._replace_one
        if name == "update_one":
            return self._update_one
        if name == "insert_one":
            return self._insert_one
        return getattr(self._collection, name)

    async def _reject_foreign_id(self, spec: dict) -> None:
        if not self._tenant_id or "tenant_id" in spec:
            return
        record_id = spec.get("_id")
        if not isinstance(record_id, str):
            return
        owner = await self._collection.find_one({"_id": record_id}, {"tenant_id": 1})
        foreign = (owner or {}).get("tenant_id")
        if foreign not in (None, "", self._tenant_id):
            raise _ForeignRecordError(
                f"Refused: that {self._name or 'record'} id belongs to another store"
            )

    async def _replace_one(self, spec: dict, doc: dict, *args: Any, **kwargs: Any) -> Any:
        await self._reject_foreign_id(spec)
        return await self._collection.replace_one(spec, {**doc, "synced_at": self._stamp}, *args, **kwargs)

    async def _update_one(self, spec: dict, update: dict, *args: Any, **kwargs: Any) -> Any:
        await self._reject_foreign_id(spec)
        if isinstance(update, dict):
            set_clause = dict(update.get("$set") or {})
            set_clause["synced_at"] = self._stamp
            update = {**update, "$set": set_clause}
        return await self._collection.update_one(spec, update, *args, **kwargs)

    async def _insert_one(self, doc: dict, *args: Any, **kwargs: Any) -> Any:
        return await self._collection.insert_one({**doc, "synced_at": self._stamp}, *args, **kwargs)


class _StampedDB:
    """Every document written during one push batch shares one receipt stamp."""

    def __init__(self, db: Any, stamp: str, tenant_id: str = "") -> None:
        self._db = db
        self._stamp = stamp
        self._tenant_id = tenant_id

    def __getattr__(self, name: str) -> Any:
        return _StampedCollection(getattr(self._db, name), self._stamp, self._tenant_id, name)

    def __getitem__(self, name: str) -> _StampedCollection:
        return _StampedCollection(self._db[name], self._stamp, self._tenant_id, name)


VOLATILE_FIELDS = {"updated_at", "created_at", "synced_at", "_id", "tenant_id", "device_id"}

NO_OP_MESSAGE = "No-op skipped: the server already holds these values"


def _conflict(event_id: str, message: str, server_doc: dict[str, Any] | None = None) -> SyncPushResult:
    return SyncPushResult(
        client_event_id=event_id, status="conflict", message=message, server_doc=_outward(server_doc)
    )


def _outward(doc: dict[str, Any] | None) -> dict[str, Any] | None:
    """Turn a Mongo document into the shape the client stores: no _id, plain JSON values."""
    if doc is None:
        return None
    out = {**doc}
    key = out.pop("_id", None)
    out.setdefault("id", key if isinstance(key, str) else "")
    return json.loads(json.dumps(out, default=str))


def _comparable(value: Any) -> Any:
    """Normalise a field so a re-pushed identical value compares equal across transports.

    Terminals write through JSON, so 5 and 5.0 are the same number, and keys the server
    stamps on its own must never be part of the comparison.
    """
    if isinstance(value, dict):
        return {k: _comparable(v) for k, v in sorted(value.items()) if k not in VOLATILE_FIELDS}
    if isinstance(value, (list, tuple)):
        return [_comparable(v) for v in value]
    if isinstance(value, bool):
        return int(value)
    if isinstance(value, (int, float)):
        return round(float(value), 6)
    return value


def _changed_fields(existing: dict[str, Any] | None, payload: dict[str, Any]) -> list[str]:
    """Names of the payload fields that would actually change the stored document."""
    if existing is None:
        return sorted(k for k in payload if k not in VOLATILE_FIELDS)
    return sorted(
        key
        for key, value in payload.items()
        if key not in VOLATILE_FIELDS and _comparable(existing.get(key)) != _comparable(value)
    )


def _staleness_verdict(existing: dict[str, Any] | None, payload: dict[str, Any]) -> tuple[str, str]:
    """Decide a write against the stored doc: 'ok', 'noop' or 'stale'.

    A backdated write of values the server already has is a no-op, not a conflict: the
    terminal is replaying a change another terminal already landed, and surfacing it for
    a human to resolve is noise that hides the real conflicts.
    """
    if existing is None:
        return "ok", ""
    incoming_updated = payload.get("updated_at") or ""
    existing_updated = existing.get("updated_at") or ""
    if existing_updated <= incoming_updated:
        return "ok", ""
    if not _changed_fields(existing, payload):
        return "noop", NO_OP_MESSAGE
    return (
        "stale",
        f"Stale write rejected: the server copy is newer ({existing_updated}) than this "
        f"terminal's ({incoming_updated or 'unknown'})",
    )


async def _claim_event(db, event: SyncEventIn, tenant_id: str) -> bool:
    """Atomically claim a client_event_id via the unique index.

    False means another request already claimed or applied this event, so the
    caller must not apply it again (offline re-push idempotency guarantee).
    """
    try:
        await db.events.insert_one(
            {
                # Scoped by tenant as well as id: two stores must not be able to
                # swallow each other's event by reusing a client_event_id.
                "_id": f"{tenant_id}::{event.client_event_id}",
                "client_event_id": event.client_event_id,
                "tenant_id": tenant_id,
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


async def _finalize_event(db, event: SyncEventIn, tenant_id: str, result_status: str, message: str) -> None:
    await db.events.update_one(
        {"_id": f"{tenant_id}::{event.client_event_id}"},
        {"$set": {"status": result_status, "message": message, "processed_at": now_iso()}},
    )


async def _upsert_with_staleness(
    db, collection: str, payload: dict[str, Any], tenant_id: str, doc_id: str | None = None,
    preserve: tuple[str, ...] = (),
) -> tuple[str, str, dict[str, Any] | None]:
    """Insert or replace a doc inside the caller's tenant; refuse to overwrite newer server state.

    Returns ('applied' | 'noop' | 'conflict', message, server_doc). The server document
    travels back on a conflict so the terminal can show what it is fighting against.

    `preserve` names fields a caller deliberately stripped from the payload; the replace
    carries the stored values over so "the client may not set this" never means "delete it".

    tenant_id is always taken from the authenticated user, never from the payload,
    so a client cannot write itself into another store's partition.
    """
    key = doc_id or payload.get("id")
    if not key:
        return "conflict", "Payload is missing 'id'", None
    existing = await db[collection].find_one({"_id": key})
    if existing and existing.get("tenant_id") != tenant_id:
        return "conflict", "Refused: that record belongs to another store", None
    verdict, message = _staleness_verdict(existing, payload)
    if verdict == "noop":
        return "noop", message, existing
    if verdict == "stale":
        return "conflict", message, existing
    incoming_updated = payload.get("updated_at") or ""
    doc = {
        **payload,
        "_id": key,
        "tenant_id": tenant_id,
        "updated_at": incoming_updated or now_iso(),
    }
    for field in preserve:
        if existing and field in existing:
            doc[field] = existing[field]
    try:
        await db[collection].replace_one({"_id": key}, doc, upsert=True)
    except DuplicateKeyError:
        return "conflict", "Duplicate unique field (SKU, barcode, IMEI or serial number)", existing
    return "applied", "", None


async def _apply_staleness_upsert(
    db, event: SyncEventIn, payload: dict[str, Any], tenant_id: str, collection: str,
    doc_id: str | None = None, preserve: tuple[str, ...] = (),
) -> tuple[SyncPushResult, bool]:
    """Run a guarded upsert and translate the verdict into a push result.

    The bool says whether the write landed, so callers that audit on success (settings)
    can stay silent on a no-op instead of logging a change that never happened.
    """
    outcome, message, server_doc = await _upsert_with_staleness(
        db, collection, payload, tenant_id, doc_id, preserve
    )
    if outcome == "noop":
        return SyncPushResult(client_event_id=event.client_event_id, status="duplicate", message=message), False
    if outcome == "conflict":
        return _conflict(event.client_event_id, message, server_doc), False
    return SyncPushResult(client_event_id=event.client_event_id, status="applied"), True


# What the public pages own on a sale document. A sale push is a whole-document replace, so a till
# that cached the receipt before the buyer touched it would erase the evidence by re-sending only
# what it knows. The mark may legitimately come from either place (a cashier captures it at the
# counter), so an incoming one wins and a blank one cannot delete a stored one; the download trail
# exists only on the customer's side, so the server's numbers always stand.
_CUSTOMER_MARK_FIELDS = ("customer_signature", "customer_signed_name", "customer_signed_at")
_CUSTOMER_OWNED_FIELDS = ("receipt_downloaded_at", "receipt_download_count")
_SALE_MARK_PROJECTION = {
    "tenant_id": 1,
    **{field: 1 for field in _CUSTOMER_MARK_FIELDS + _CUSTOMER_OWNED_FIELDS},
}


def _carry_customer_marks(
    sale_doc: dict[str, Any], existing: dict[str, Any] | None
) -> dict[str, Any]:
    if not existing:
        return sale_doc
    for field in _CUSTOMER_MARK_FIELDS:
        if not sale_doc.get(field) and existing.get(field):
            sale_doc[field] = existing[field]
    if existing.get("receipt_downloaded_at") and not sale_doc.get("receipt_downloaded_at"):
        sale_doc["receipt_downloaded_at"] = existing["receipt_downloaded_at"]
    server_count = int(existing.get("receipt_download_count") or 0)
    if server_count > int(sale_doc.get("receipt_download_count") or 0):
        sale_doc["receipt_download_count"] = server_count
    return sale_doc


async def _apply_sale(
    db, event: SyncEventIn, payload: dict[str, Any], user: dict[str, Any]
) -> SyncPushResult:
    sale = payload.get("sale") or payload
    items = sale.get("items") or []
    if not items:
        return _conflict(event.client_event_id, "Sale has no line items")

    tenant_id = await resolve_tenant_id(db, user)
    # Checked before anything is written: a sale keyed on another store's id must be refused
    # here rather than midway, after the accessory decrement below has already landed.
    sale_id = sale.get("id")
    existing_sale = None
    if sale_id:
        existing_sale = await db.sales.find_one({"_id": sale_id}, _SALE_MARK_PROJECTION)
        if existing_sale and existing_sale.get("tenant_id") not in (None, "", tenant_id):
            return _conflict(event.client_event_id, "Refused: that sale belongs to another store")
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

    branch_settings = (
        await db.settings.find_one({"_id": settings_doc_id(tenant_id, sale.get("branch_id"))}) or {}
    )
    allow_negative = bool(branch_settings.get("allow_negative_stock"))

    accessory_products: dict[str, dict[str, Any]] = {}
    for item in accessory_items:
        product = await db.products.find_one({"_id": item.get("entity_id"), "tenant_id": tenant_id})
        accessory_products[item.get("entity_id")] = product
        if product is None:
            return _conflict(
                event.client_event_id,
                f"Accessory {item.get('name') or item.get('entity_id')} not found on the server",
            )
        qty = int(item.get("qty") or 0)
        if int(product.get("quantity_on_hand") or 0) < qty and not allow_negative:
            return _conflict(
                event.client_event_id,
                f"Insufficient stock for {item.get('name')}: "
                f"server has {product.get('quantity_on_hand')}, sale needs {qty}",
            )

    # A traded-in device photo is inserted verbatim with the rest of the unit below, so it is
    # bounded here — the sale push path must not be a side door around the device update guard.
    for trade_in in payload.get("trade_in_units") or []:
        image_error = _item_image_error(trade_in, label="Device")
        if image_error:
            return _conflict(event.client_event_id, image_error)

    # Apply authoritative server cost prices so client-sent values cannot be spoofed.
    for item in serialized_items:
        unit = units.get(item.get("entity_id"))
        if unit is not None and unit.get("cost_price") is not None:
            item["cost_price"] = unit["cost_price"]
    for item in accessory_items:
        product = accessory_products.get(item.get("entity_id"))
        if product is not None and product.get("cost_price") is not None:
            item["cost_price"] = product["cost_price"]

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
            doc = {
                **unit,
                "_id": unit_id,
                "tenant_id": tenant_id,
                "updated_at": unit.get("updated_at") or sold_at,
            }
            try:
                await db.serialized_units.replace_one({"_id": unit_id}, doc, upsert=True)
            except DuplicateKeyError:
                pass
            await log_audit(
                db, user, "trade_in_registered", "serialized_unit", unit_id,
                after={"status": unit.get("status"), "imei_1": unit.get("imei_1")},
            )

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
            await db.stock_ledger.replace_one({"_id": doc["_id"]}, doc, upsert=True)
        except DuplicateKeyError:
            pass

    sale_doc = _carry_customer_marks({
        **sale,
        "_id": sale.get("id") or new_id(),
        "tenant_id": tenant_id,
        "status": "completed",
        "updated_at": sold_at,
    }, existing_sale)
    try:
        await db.sales.replace_one({"_id": sale_doc["_id"]}, sale_doc, upsert=True)
    except DuplicateKeyError:
        pass

    # Apply: credit account embedded in the sale payload (cashier credit sale is one event).
    credit = payload.get("credit_account")
    if credit:
        total = float(credit.get("total_amount") or 0)
        down = float(credit.get("down_payment_amount") or 0)
        remaining = max(0.0, round(total - down, 2))
        account_id = credit.get("id") or new_id()
        account_doc = {
            **credit,
            "_id": account_id,
            "id": account_id,
            "tenant_id": tenant_id,
            "sale_id": sale.get("id"),
            "remaining_balance": remaining,
            "payment_status": "paid_off" if remaining <= 0 else "partial",
            "updated_at": credit.get("updated_at") or sold_at,
        }
        try:
            await db.credit_accounts.replace_one({"_id": account_id}, account_doc, upsert=True)
        except DuplicateKeyError:
            pass
        await log_audit(
            db, user, "credit_account_opened", "credit_account", account_id,
            after={
                "sale_id": sale.get("id"),
                "total_amount": total,
                "down_payment_amount": down,
                "remaining_balance": remaining,
                "installment_plan": credit.get("installment_plan"),
                "due_date": credit.get("due_date"),
            },
        )

    await log_audit(
        db, user, "sale_created", "sale", sale_doc["_id"],
        after={
            "receipt_no": sale.get("receipt_no"),
            "status": sale_doc["status"],
            "total_amount": sale.get("total_amount"),
            "items": [
                {
                    "type": i.get("type"),
                    "entity_id": i.get("entity_id"),
                    "serial_or_sku": i.get("serial_or_sku"),
                    "qty": i.get("qty"),
                }
                for i in items
            ],
        },
    )
    return SyncPushResult(client_event_id=event.client_event_id, status="applied")


async def _apply_sale_update(
    db, event: SyncEventIn, payload: dict[str, Any], user: dict[str, Any]
) -> SyncPushResult:
    """Return/refund: payload carries the updated sale plus restock instructions."""
    sale = payload.get("sale") or payload
    sale_id = sale.get("id")
    if not sale_id:
        return _conflict(event.client_event_id, "Return is missing sale id")
    tenant_id = await resolve_tenant_id(db, user)
    existing = await db.sales.find_one({"_id": sale_id})
    if existing is None:
        return _conflict(event.client_event_id, "Original sale not found on the server")
    if existing.get("tenant_id") != tenant_id:
        return _conflict(event.client_event_id, "Refused: that sale belongs to another store")
    if existing.get("status") == "returned":
        return _conflict(event.client_event_id, "Sale was already returned on the server", existing)

    ts = now_iso()
    restock_units = payload.get("restock_units") or []
    for spec in restock_units:
        unit = await db.serialized_units.find_one({"_id": spec.get("unit_id"), "tenant_id": tenant_id})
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
            await db.stock_ledger.replace_one({"_id": doc["_id"]}, doc, upsert=True)
        except DuplicateKeyError:
            pass

    sale_doc = _carry_customer_marks(
        {**sale, "_id": sale_id, "tenant_id": tenant_id, "updated_at": ts}, existing
    )
    await db.sales.replace_one({"_id": sale_id}, sale_doc, upsert=True)

    account = await db.credit_accounts.find_one({"sale_id": sale_id, "tenant_id": tenant_id})
    if account is not None and account.get("payment_status") not in ("closed", "returned"):
        await db.credit_accounts.update_one(
            {"_id": account["_id"], "tenant_id": tenant_id},
            {"$set": {"remaining_balance": 0, "payment_status": "returned", "updated_at": ts}},
        )

    await log_audit(
        db, user,
        # A void is a full return, so it travels the same handler; the flag is what keeps the two
        # distinguishable in the audit trail.
        "sale_voided" if sale_doc.get("voided") else "sale_returned",
        "sale", sale_id,
        before={"status": existing.get("status")},
        after={"status": sale_doc.get("status"), "restock_units": len(restock_units)},
        reason=sale.get("void_reason") or sale.get("override_reason") or "",
        override={
            "requested_by": user.get("id", ""),
            "requested_by_name": user.get("display_name") or user.get("username", ""),
            "approved_by": sale.get("approved_by") or "",
            "approved_by_name": sale.get("approved_by_name") or "",
            "reference_id": sale_id,
        },
    )
    return SyncPushResult(client_event_id=event.client_event_id, status="applied")


async def _apply_sale_signature(
    db, event: SyncEventIn, payload: dict[str, Any], user: dict[str, Any]
) -> SyncPushResult:
    """Acceptance mark on a finished sale: three fields, and deliberately nothing else.

    A signature cannot go through `sale`/`update` because that handler is built for returns — it zeroes
    a credit account's balance and marks it returned. This one sets the mark, the stamp and the typed
    name on the sale document and leaves every figure and status exactly where it was.
    """
    sale_id = payload.get("sale_id")
    if not sale_id:
        return _conflict(event.client_event_id, "Signature is missing a sale id")
    tenant_id = await resolve_tenant_id(db, user)
    existing = await db.sales.find_one({"_id": sale_id, "tenant_id": tenant_id})
    if existing is None:
        return _conflict(event.client_event_id, "Sale not found on the server for this store")

    signature = payload.get("customer_signature") or ""
    if not isinstance(signature, str):
        return _conflict(event.client_event_id, "Signature must be a data URL string")
    if len(signature) > MAX_SIGNATURE_CHARS:
        return _conflict(event.client_event_id, "Signature image is too large to store")
    signed_name = str(payload.get("customer_signed_name") or "")[:120]
    signed_at = str(payload.get("customer_signed_at") or "")[:40] or now_iso()
    if signature and not signature.startswith(SIGNATURE_IMAGE_PREFIXES):
        # A bare `data:image/` test admits SVG, which is markup a viewer will execute rather than the
        # pixels a canvas produces.
        return _conflict(event.client_event_id, "Signature must be an image data URL")

    ts = now_iso()
    # `synced_at` is left to the stamped collection: every write in one push batch shares the server's
    # single receipt stamp, which is what peers' pull cursors compare against.
    await db.sales.update_one(
        {"_id": sale_id, "tenant_id": tenant_id},
        {
            "$set": {
                "customer_signature": signature,
                "customer_signed_at": signed_at,
                "customer_signed_name": signed_name,
                "updated_at": ts,
            }
        },
    )
    await log_audit(
        db, user, "sale_signed", "sale", sale_id,
        before={"signed": bool(existing.get("customer_signature") or existing.get("customer_signed_name"))},
        after={"signed": True, "typed_name": bool(signature == "" and signed_name)},
    )
    return SyncPushResult(client_event_id=event.client_event_id, status="applied")


async def _apply_sale_delivery(
    db, event: SyncEventIn, payload: dict[str, Any], user: dict[str, Any]
) -> SyncPushResult:
    """Dispatch progress on a finished sale: delivery fields only, never the money.

    A status tap cannot ride `sale`/`update` because that handler is the returns path — it replaces
    the whole document, so a dispatch update from the counter would wipe a proof-of-delivery
    signature that another till captured in the meantime. This one sets named fields and leaves
    totals, tender and the return status exactly where they were.
    """
    sale_id = payload.get("sale_id")
    if not sale_id:
        return _conflict(event.client_event_id, "Delivery update is missing a sale id")
    tenant_id = await resolve_tenant_id(db, user)
    existing = await db.sales.find_one({"_id": sale_id, "tenant_id": tenant_id})
    if existing is None:
        return _conflict(event.client_event_id, "Sale not found on the server for this store")

    changes: dict[str, Any] = {}
    status = payload.get("delivery_status")
    if status is not None:
        if status not in DELIVERY_STATUSES:
            return _conflict(event.client_event_id, "Unknown delivery status")
        changes["delivery_status"] = status
    for key, limit in _DELIVERY_FIELD_LIMITS.items():
        if payload.get(key) is not None:
            changes[key] = str(payload[key])[:limit]
    for key, (limit, label) in _DELIVERY_IMAGE_LIMITS.items():
        if payload.get(key) is None:
            continue
        image = payload[key]
        if not isinstance(image, str) or len(image) > limit:
            return _conflict(
                event.client_event_id,
                f"Delivery {label} is missing or larger than this store may keep",
            )
        if image and not image.startswith(SIGNATURE_IMAGE_PREFIXES):
            return _conflict(event.client_event_id, f"Delivery {label} must be a PNG, WebP or JPEG image")
        changes[key] = image
    for key in ("payment_on_delivery", "pod_settled", "delivery_archived"):
        if key in payload:
            changes[key] = bool(payload[key])
    if changes.get("pod_settled") and not existing.get("pod_settled"):
        # Saying the rider brought the cash back closes a shortfall in the till, so the owner —
        # not the person who sent the parcel out — has to be the one who says it.
        if user["role"] == "cashier":
            return _conflict(
                event.client_event_id, "Only a manager or owner can mark POD money settled"
            )
    if changes.get("delivery_archived") and not existing.get("delivery_archived"):
        # Hiding a parcel takes it out of the queue every till works from, so the person who sent it
        # out cannot be the one who makes it vanish — and a parcel whose cash has not come back
        # cannot leave the list, or the figure owed at closing disappears with it.
        if user["role"] == "cashier":
            return _conflict(
                event.client_event_id, "Only a manager or owner can archive a delivery"
            )
        if existing.get("payment_on_delivery") and not existing.get("pod_settled"):
            return _conflict(
                event.client_event_id,
                "Settle the rider's cash back before archiving this delivery",
            )
    if payload.get("pod_amount_due") is not None:
        try:
            changes["pod_amount_due"] = max(0.0, round(float(payload["pod_amount_due"]), 2))
        except (TypeError, ValueError):
            return _conflict(event.client_event_id, "POD amount must be a number")
    for key in ("dispatched_at", "delivered_at"):
        stamp = str(payload.get(key) or "")[:40]
        # The first tap wins: whoever marked the parcel out keeps that moment, so a second
        # till replaying the same advance later cannot backdate the dispatch trail.
        if stamp and not existing.get(key):
            changes[key] = stamp
    if not changes:
        return SyncPushResult(client_event_id=event.client_event_id, status="applied")

    ts = now_iso()
    await db.sales.update_one(
        {"_id": sale_id, "tenant_id": tenant_id},
        {"$set": {**changes, "updated_at": ts}},
    )
    await log_audit(
        db, user, "delivery_updated", "sale", sale_id,
        before={k: existing.get(k) for k in changes},
        after=changes,
    )
    return SyncPushResult(client_event_id=event.client_event_id, status="applied")


async def _apply_stock_ledger(
    db, event: SyncEventIn, payload: dict[str, Any], user: dict[str, Any]
) -> SyncPushResult:
    product_id = payload.get("product_id")
    change = int(payload.get("change") or 0)
    tenant_id = await resolve_tenant_id(db, user)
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
        await db.stock_ledger.replace_one({"_id": doc["_id"]}, doc, upsert=True)
    except DuplicateKeyError:
        pass
    await log_audit(
        db, user, "stock_adjusted", "product", product_id,
        before={"quantity_on_hand": current},
        after={"quantity_on_hand": current + change, "change": change},
        reason=payload.get("reason") or payload.get("note") or "",
    )
    return SyncPushResult(client_event_id=event.client_event_id, status="applied")


async def _apply_credit_payment(
    db, event: SyncEventIn, payload: dict[str, Any], user: dict[str, Any]
) -> SyncPushResult:
    account_id = payload.get("account_id")
    tenant_id = await resolve_tenant_id(db, user)
    account = await db.credit_accounts.find_one({"_id": account_id, "tenant_id": tenant_id})
    if account is None:
        return _conflict(event.client_event_id, "Credit account not found on the server")

    payment_id = payload.get("id") or new_id()
    if await db.credit_payments.find_one({"_id": payment_id, "tenant_id": tenant_id}) is None:
        doc = {
            **payload,
            "_id": payment_id,
            "tenant_id": tenant_id,
            "created_at": payload.get("created_at") or now_iso(),
        }
        try:
            await db.credit_payments.insert_one(doc)
        except DuplicateKeyError:
            pass

    # Server-side balance recompute: remaining = total - down - waived - sum(payments).
    paid = 0.0
    cursor = db.credit_payments.find({"account_id": account_id, "tenant_id": tenant_id})
    async for p in cursor:
        paid += float(p.get("amount") or 0)
    total = float(account.get("total_amount") or 0)
    down = float(account.get("down_payment_amount") or 0)
    waived = float(account.get("waived_amount") or 0)
    remaining = max(0.0, round(total - down - waived - paid, 2))
    await db.credit_accounts.update_one(
        {"_id": account_id, "tenant_id": tenant_id},
        {
            "$set": {
                "remaining_balance": remaining,
                "payment_status": "paid_off" if remaining <= 0 else "partial",
                "updated_at": now_iso(),
            }
        },
    )
    await log_audit(
        db, user, "credit_payment", "credit_payment", payment_id,
        before={"remaining_balance": account.get("remaining_balance")},
        after={"amount": payload.get("amount"), "remaining_balance": remaining},
        reason=payload.get("method") or "",
    )
    return SyncPushResult(client_event_id=event.client_event_id, status="applied")


async def _apply_credit_account_create(
    db, event: SyncEventIn, payload: dict[str, Any], user: dict[str, Any]
) -> SyncPushResult:
    """
    An imported opening balance is a debt that predates any sale, so it arrives as its own
    event with a blank sale_id instead of riding along inside a sale payload.
    """
    account_id = payload.get("id")
    if not account_id:
        return _conflict(event.client_event_id, "Credit account is missing 'id'")
    tenant_id = await resolve_tenant_id(db, user)
    existing = await db.credit_accounts.find_one({"_id": account_id})
    if existing is not None and existing.get("tenant_id") != tenant_id:
        return _conflict(event.client_event_id, "Refused: that credit account belongs to another store")

    total = float(payload.get("total_amount") or 0)
    down = float(payload.get("down_payment_amount") or 0)
    paid = 0.0
    cursor = db.credit_payments.find({"account_id": account_id, "tenant_id": tenant_id})
    async for payment in cursor:
        paid += float(payment.get("amount") or 0)
    remaining = max(0.0, round(total - down - paid, 2))
    doc = {
        **payload,
        "_id": account_id,
        "id": account_id,
        "tenant_id": tenant_id,
        "remaining_balance": remaining,
        "payment_status": "paid_off" if remaining <= 0 else "partial",
        "updated_at": payload.get("updated_at") or now_iso(),
    }
    try:
        await db.credit_accounts.replace_one({"_id": account_id}, doc, upsert=True)
    except DuplicateKeyError:
        return _conflict(event.client_event_id, "Duplicate credit account (sale already has an account)")
    await log_audit(
        db, user, "credit_account_opened", "credit_account", account_id,
        after={
            "sale_id": payload.get("sale_id") or "",
            "total_amount": total,
            "remaining_balance": remaining,
            "customer_name": payload.get("customer_name") or "",
        },
        reason="Imported opening balance" if payload.get("is_opening_balance") else "",
    )
    return SyncPushResult(client_event_id=event.client_event_id, status="applied")


async def _apply_credit_account_update(
    db, event: SyncEventIn, payload: dict[str, Any], user: dict[str, Any]
) -> SyncPushResult:
    account_id = payload.get("id")
    if not account_id:
        return _conflict(event.client_event_id, "Credit account update is missing 'id'")
    tenant_id = await resolve_tenant_id(db, user)
    existing = await db.credit_accounts.find_one({"_id": account_id, "tenant_id": tenant_id})
    if existing is None:
        return _conflict(event.client_event_id, "Credit account not found on the server")
    incoming_updated = payload.get("updated_at") or ""
    verdict, staleness_message = _staleness_verdict(existing, payload)
    if verdict == "noop":
        return SyncPushResult(client_event_id=event.client_event_id, status="duplicate", message=staleness_message)
    if verdict == "stale":
        return _conflict(event.client_event_id, staleness_message, existing)

    # Balances are always recomputed server-side; terms and waivers come from the payload.
    waived = float(
        payload.get("waived_amount")
        if payload.get("waived_amount") is not None
        else (existing.get("waived_amount") or 0)
    )
    total = float(existing.get("total_amount") or 0)
    down = float(existing.get("down_payment_amount") or 0)
    paid = 0.0
    cursor = db.credit_payments.find({"account_id": account_id, "tenant_id": tenant_id})
    async for p in cursor:
        paid += float(p.get("amount") or 0)
    remaining = max(0.0, round(total - down - waived - paid, 2))
    doc = {
        **payload,
        "_id": account_id,
        "tenant_id": tenant_id,
        "waived_amount": waived,
        "remaining_balance": remaining,
        "payment_status": "paid_off" if remaining <= 0 else "partial",
        "updated_at": incoming_updated or now_iso(),
    }
    try:
        await db.credit_accounts.replace_one({"_id": account_id}, doc)
    except DuplicateKeyError:
        return _conflict(event.client_event_id, "Duplicate credit account (sale already has an account)")
    await log_audit(
        db, user,
        "credit_waived" if payload.get("waive_reason") else "credit_terms_updated",
        "credit_account", account_id,
        before={
            "installment_plan": existing.get("installment_plan"),
            "due_date": existing.get("due_date"),
            "waived_amount": existing.get("waived_amount"),
            "remaining_balance": existing.get("remaining_balance"),
        },
        after={
            "installment_plan": doc.get("installment_plan"),
            "due_date": doc.get("due_date"),
            "waived_amount": waived,
            "remaining_balance": remaining,
        },
        reason=payload.get("waive_reason") or payload.get("reason") or "",
    )
    return SyncPushResult(client_event_id=event.client_event_id, status="applied")


async def _vendor_balance_recompute(
    db, record_id: str, existing: dict[str, Any] | None, tenant_id: str
) -> tuple[float, float]:
    """Return (amount_paid, net_balance) computed from the append-only payments log."""
    deposit = float(existing.get("deposit_amount") or 0) if existing else 0.0
    paid = deposit
    cursor = db.vendor_credit_payments.find({"vendor_credit_id": record_id, "tenant_id": tenant_id})
    async for p in cursor:
        paid += float(p.get("amount") or 0)
    paid = round(paid, 2)
    they = float((existing or {}).get("item_they_collected", {}).get("total_value") or 0)
    we = float((existing or {}).get("item_we_collected", {}).get("total_value") or 0)
    net = round(they - we - paid, 2)
    return paid, net


async def _apply_vendor_credit(
    db, event: SyncEventIn, payload: dict[str, Any], user: dict[str, Any]
) -> SyncPushResult:
    record_id = payload.get("id")
    if not record_id:
        return _conflict(event.client_event_id, "Vendor credit is missing 'id'")
    tenant_id = await resolve_tenant_id(db, user)
    existing = await db.vendor_credits.find_one({"_id": record_id})
    if existing is not None and existing.get("tenant_id") != tenant_id:
        return _conflict(event.client_event_id, "Refused: that vendor record belongs to another store")
    incoming_updated = payload.get("updated_at") or ""
    verdict, staleness_message = _staleness_verdict(existing, payload)
    if verdict == "noop":
        return SyncPushResult(client_event_id=event.client_event_id, status="duplicate", message=staleness_message)
    if verdict == "stale":
        return _conflict(event.client_event_id, staleness_message, existing)

    # Balances are always recomputed server-side from the payments log.
    paid, net = await _vendor_balance_recompute(db, record_id, existing if existing else payload, tenant_id)
    status = payload.get("status")
    if status != "returned":
        status = "paid" if abs(net) < 0.005 else ("partial" if paid > 0 else "unpaid")
    doc = {
        **payload,
        "_id": record_id,
        "tenant_id": tenant_id,
        "amount_paid": paid,
        "net_balance": net,
        "status": status,
        "updated_at": incoming_updated or now_iso(),
    }
    try:
        await db.vendor_credits.replace_one({"_id": record_id}, doc, upsert=True)
    except DuplicateKeyError:
        return _conflict(event.client_event_id, "Duplicate vendor credit record")
    await log_audit(
        db, user,
        "vendor_credit_updated" if existing else "vendor_credit_created",
        "vendor_credit", record_id,
        before={"net_balance": existing.get("net_balance")} if existing else None,
        after={
            "vendor_name": doc.get("vendor_name"),
            "direction": doc.get("direction"),
            "net_balance": net,
            "status": status,
        },
    )
    return SyncPushResult(client_event_id=event.client_event_id, status="applied")


async def _apply_vendor_credit_payment(
    db, event: SyncEventIn, payload: dict[str, Any], user: dict[str, Any]
) -> SyncPushResult:
    record_id = payload.get("vendor_credit_id")
    tenant_id = await resolve_tenant_id(db, user)
    record = await db.vendor_credits.find_one({"_id": record_id, "tenant_id": tenant_id})
    if record is None:
        return _conflict(event.client_event_id, "Vendor credit record not found on the server")

    payment_id = payload.get("id") or new_id()
    if await db.vendor_credit_payments.find_one({"_id": payment_id, "tenant_id": tenant_id}) is None:
        doc = {
            **payload,
            "_id": payment_id,
            "tenant_id": tenant_id,
            "created_at": payload.get("created_at") or now_iso(),
        }
        try:
            await db.vendor_credit_payments.insert_one(doc)
        except DuplicateKeyError:
            pass

    paid, net = await _vendor_balance_recompute(db, record_id, record, tenant_id)
    status = "paid" if abs(net) < 0.005 else "partial"
    await db.vendor_credits.update_one(
        {"_id": record_id, "tenant_id": tenant_id},
        {"$set": {"amount_paid": paid, "net_balance": net, "status": status, "updated_at": now_iso()}},
    )
    await log_audit(
        db, user, "vendor_credit_payment", "vendor_credit", record_id,
        before={"net_balance": record.get("net_balance")},
        after={"amount": payload.get("amount"), "direction": payload.get("direction"), "net_balance": net},
        reason=payload.get("method") or "",
    )
    return SyncPushResult(client_event_id=event.client_event_id, status="applied")


async def _apply_creditor_payment(
    db, event: SyncEventIn, payload: dict[str, Any], user: dict[str, Any]
) -> SyncPushResult:
    """Settlement of a purchase order. Append-only, so a payment can never rewrite another."""
    order_id = payload.get("purchase_order_id")
    tenant_id = await resolve_tenant_id(db, user)
    order = await db.purchase_orders.find_one({"_id": order_id, "tenant_id": tenant_id})
    if order is None:
        return _conflict(event.client_event_id, "Purchase order not found on the server")
    amount = float(payload.get("amount") or 0)
    if amount <= 0:
        return _conflict(event.client_event_id, "Payment amount must be greater than zero")

    payment_id = payload.get("id") or new_id()
    if await db.creditor_payments.find_one({"_id": payment_id, "tenant_id": tenant_id}) is None:
        doc = {
            **payload,
            "_id": payment_id,
            "tenant_id": tenant_id,
            "created_at": payload.get("created_at") or now_iso(),
        }
        try:
            await db.creditor_payments.insert_one(doc)
        except DuplicateKeyError:
            pass

    settled = 0.0
    async for row in db.creditor_payments.find({"purchase_order_id": order_id, "tenant_id": tenant_id}):
        settled += float(row.get("amount") or 0)
    outstanding = round(float(order.get("total_cost") or 0) - settled, 2)
    await log_audit(
        db, user, "creditor_payment", "purchase_order", order_id,
        after={
            "po_number": order.get("po_number"),
            "amount": round(amount, 2),
            "method": payload.get("method"),
            "outstanding": outstanding,
        },
        reason=payload.get("reference") or "",
    )
    return SyncPushResult(client_event_id=event.client_event_id, status="applied")


async def _apply_audit_log(
    db, event: SyncEventIn, payload: dict[str, Any], user: dict[str, Any]
) -> SyncPushResult:
    """Append-only: client audit entries are inserted once and can never overwrite."""
    doc_id = payload.get("id") or new_id()
    tenant_id = await resolve_tenant_id(db, user)
    if await db.audit_logs.find_one({"_id": doc_id, "tenant_id": tenant_id}) is not None:
        return SyncPushResult(
            client_event_id=event.client_event_id, status="duplicate", message="Audit entry already exists"
        )
    doc = {
        **payload,
        "_id": doc_id,
        "tenant_id": tenant_id,
        "created_at": payload.get("created_at") or now_iso(),
    }
    await db.audit_logs.insert_one(doc)
    return SyncPushResult(client_event_id=event.client_event_id, status="applied")


async def _apply_repair_ticket(
    db, event: SyncEventIn, payload: dict[str, Any], user: dict[str, Any]
) -> SyncPushResult:
    ticket_id = payload.get("id")
    if not ticket_id:
        return _conflict(event.client_event_id, "Repair ticket is missing 'id'")
    if not (payload.get("customer_name") or "").strip():
        return _conflict(event.client_event_id, "Repair ticket is missing the customer name")
    tenant_id = await resolve_tenant_id(db, user)
    existing = await db.repair_tickets.find_one({"_id": ticket_id})
    if existing is not None and existing.get("tenant_id") != tenant_id:
        return _conflict(event.client_event_id, "Refused: that ticket belongs to another store")
    incoming_updated = payload.get("updated_at") or ""
    verdict, staleness_message = _staleness_verdict(existing, payload)
    if verdict == "noop":
        return SyncPushResult(client_event_id=event.client_event_id, status="duplicate", message=staleness_message)
    if verdict == "stale":
        return _conflict(event.client_event_id, staleness_message, existing)

    # Balances are always recomputed server-side from the payments list.
    payments = payload.get("payments") or []
    deposit = sum(
        float(p.get("amount") or 0)
        for p in payments
        if isinstance(p, dict) and p.get("kind") == "deposit"
    )
    final = sum(
        float(p.get("amount") or 0)
        for p in payments
        if isinstance(p, dict) and p.get("kind") == "final"
    )
    total = float(payload.get("estimated_total") or 0)
    balance = max(0.0, round(total - deposit - final, 2))
    doc = {
        **payload,
        "_id": ticket_id,
        "tenant_id": tenant_id,
        "deposit_paid": round(deposit, 2),
        "balance_due": balance,
        "updated_at": incoming_updated or now_iso(),
    }
    try:
        await db.repair_tickets.replace_one({"_id": ticket_id}, doc, upsert=True)
    except DuplicateKeyError:
        return _conflict(
            event.client_event_id,
            f"Ticket number {payload.get('ticket_number') or ''} already exists on the server",
        )
    return SyncPushResult(client_event_id=event.client_event_id, status="applied")


async def _apply_supplier(
    db, event: SyncEventIn, payload: dict[str, Any], user: dict[str, Any]
) -> SyncPushResult:
    result, _ = await _apply_staleness_upsert(
        db, event, payload, await resolve_tenant_id(db, user), "suppliers"
    )
    return result


async def _apply_purchase_order(
    db, event: SyncEventIn, payload: dict[str, Any], user: dict[str, Any]
) -> SyncPushResult:
    po_id = payload.get("id")
    if not po_id:
        return _conflict(event.client_event_id, "Purchase order is missing 'id'")
    tenant_id = await resolve_tenant_id(db, user)
    existing = await db.purchase_orders.find_one({"_id": po_id})
    if existing is not None and existing.get("tenant_id") != tenant_id:
        return _conflict(event.client_event_id, "Refused: that purchase order belongs to another store")
    incoming_updated = payload.get("updated_at") or ""
    verdict, staleness_message = _staleness_verdict(existing, payload)
    if verdict == "noop":
        return SyncPushResult(client_event_id=event.client_event_id, status="duplicate", message=staleness_message)
    if verdict == "stale":
        return _conflict(event.client_event_id, staleness_message, existing)

    # Totals are always recomputed server-side from the line items.
    items = payload.get("items") or []
    total = sum(
        float(i.get("unit_cost") or 0) * int(i.get("ordered_qty") or 0)
        for i in items
        if isinstance(i, dict)
    )
    total = round(total + float(payload.get("shipping_other_cost") or 0), 2)
    doc = {
        **payload,
        "_id": po_id,
        "tenant_id": tenant_id,
        "total_cost": total,
        "updated_at": incoming_updated or now_iso(),
    }
    try:
        await db.purchase_orders.replace_one({"_id": po_id}, doc, upsert=True)
    except DuplicateKeyError:
        return _conflict(
            event.client_event_id,
            f"PO number {payload.get('po_number') or ''} already exists on the server",
        )
    return SyncPushResult(client_event_id=event.client_event_id, status="applied")


CUSTOMER_TYPES = {
    "walk_in", "regular", "dealer", "sub_dealer", "corporate",
    "credit", "repair_tech", "online_order", "vip", "staff",
}
PRICE_TIERS = {"retail", "wholesale"}


def default_customer_types() -> dict[str, bool]:
    """POS shows every structured customer type until the owner hides some."""
    return {name: True for name in sorted(CUSTOMER_TYPES)}


async def _apply_customer(
    db, event: SyncEventIn, payload: dict[str, Any], user: dict[str, Any]
) -> SyncPushResult:
    """Structured customer records: normalised type/tier, tenant-scoped, server-rounded limit."""
    customer_id = payload.get("id")
    if not customer_id:
        return _conflict(event.client_event_id, "Customer is missing 'id'")
    if not (payload.get("name") or "").strip():
        return _conflict(event.client_event_id, "Customer name is required")

    cust_type = payload.get("customer_type") or "walk_in"
    if cust_type not in CUSTOMER_TYPES:
        return _conflict(event.client_event_id, f"Unknown customer type: {cust_type}")
    tier = payload.get("default_price_tier") or "retail"
    if tier not in PRICE_TIERS:
        return _conflict(event.client_event_id, f"Unknown price tier: {tier}")
    try:
        credit_limit = round(float(payload.get("credit_limit") or 0), 2)
    except (TypeError, ValueError):
        return _conflict(event.client_event_id, "Credit limit must be a number")

    tenant_id = await resolve_tenant_id(db, user)
    payload = {
        **payload,
        "customer_type": cust_type,
        "default_price_tier": tier,
        "credit_limit": max(credit_limit, 0.0),
        "tenant_id": tenant_id,
    }
    result, _ = await _apply_staleness_upsert(db, event, payload, tenant_id, "customers")
    return result


async def _apply_expense(
    db, event: SyncEventIn, payload: dict[str, Any], user: dict[str, Any]
) -> SyncPushResult:
    if not payload.get("id"):
        return _conflict(event.client_event_id, "Expense is missing 'id'")
    method = payload.get("payment_method")
    if method is not None and (not isinstance(method, str) or method not in EXPENSE_PAYMENT_METHODS):
        return _conflict(event.client_event_id, "Expense payment method is not recognised")
    # Deleted expenses are tombstones: amount is zeroed and reports skip them.
    if payload.get("deleted"):
        payload = {**payload, "amount": 0}
    else:
        if float(payload.get("amount") or 0) <= 0:
            return _conflict(event.client_event_id, "Expense amount must be positive")
        if not (payload.get("category") or "").strip():
            return _conflict(event.client_event_id, "Expense category is required")
    result, _ = await _apply_staleness_upsert(
        db, event, payload, await resolve_tenant_id(db, user), "expenses"
    )
    return result


async def _apply_cash_drawer_shift(
    db, event: SyncEventIn, payload: dict[str, Any], user: dict[str, Any]
) -> SyncPushResult:
    shift_id = payload.get("id")
    if not shift_id:
        return _conflict(event.client_event_id, "Shift is missing 'id'")
    tenant_id = await resolve_tenant_id(db, user)
    existing = await db.cash_drawer_shifts.find_one({"_id": shift_id})
    if existing is not None and existing.get("tenant_id") != tenant_id:
        return _conflict(event.client_event_id, "Refused: that shift belongs to another store")
    incoming_updated = payload.get("updated_at") or ""
    verdict, staleness_message = _staleness_verdict(existing, payload)
    if verdict == "noop":
        return SyncPushResult(client_event_id=event.client_event_id, status="duplicate", message=staleness_message)
    if verdict == "stale":
        return _conflict(event.client_event_id, staleness_message, existing)
    # A closed shift is a signed-off cash count, so it may be replayed but never rewritten.
    # Without this guard, an 'open' event still queued when the drawer got closed lands
    # afterwards and replaces the document — wiping counted cash, variance and notes.
    if existing is not None and existing.get("status") == "closed":
        # 'variance' is derived from counted_cash minus expected_cash, and both of those are
        # compared anyway, so it leaves the comparison: a till replaying its own close with its
        # own arithmetic would otherwise read as an edit of a signed-off document.
        if not _changed_fields(existing, {k: v for k, v in payload.items() if k != "variance"}):
            return SyncPushResult(
                client_event_id=event.client_event_id, status="duplicate", message=NO_OP_MESSAGE
            )
        return _conflict(event.client_event_id, "Refused: that shift is closed and locked", existing)

    # Money numbers are recomputed server-side; the client-supplied variance is ignored.
    opening_float = round(float(payload.get("opening_float") or 0), 2)
    expected_cash = round(float(payload.get("expected_cash") or 0), 2)
    counted_cash = round(float(payload.get("counted_cash") or 0), 2)
    if opening_float < 0 or expected_cash < 0 or counted_cash < 0:
        return _conflict(event.client_event_id, "Shift amounts cannot be negative")
    status_ = payload.get("status")
    if status_ not in ("open", "closed"):
        return _conflict(event.client_event_id, "Shift status must be 'open' or 'closed'")

    doc = {
        **payload,
        "_id": shift_id,
        "tenant_id": tenant_id,
        "opening_float": opening_float,
        "expected_cash": expected_cash,
        "counted_cash": counted_cash,
        "variance": round(counted_cash - expected_cash, 2),
        "updated_at": incoming_updated or now_iso(),
    }
    if "counted_pos" in payload:
        counted_pos = round(float(payload.get("counted_pos") or 0), 2)
        if counted_pos < 0:
            return _conflict(event.client_event_id, "Shift amounts cannot be negative")
        doc["counted_pos"] = counted_pos
    await db.cash_drawer_shifts.replace_one({"_id": shift_id}, doc, upsert=True)

    if status_ == "closed":
        try:
            await log_audit(
                db, user, "shift_closed", "cash_drawer_shift", shift_id,
                before={"staff_name": payload.get("staff_name") or "", "expected_cash": expected_cash},
                after={
                    "counted_cash": counted_cash,
                    "variance": round(counted_cash - expected_cash, 2),
                    "counted_pos": doc.get("counted_pos"),
                },
                reason=payload.get("notes") or "",
                # The variance is the money the PIN was keyed over, so it belongs in its own column.
                override={
                    "requested_by": user.get("id", ""),
                    "requested_by_name": user.get("display_name") or user.get("username", ""),
                    "approved_by": payload.get("approved_by") or "",
                    "approved_by_name": payload.get("approved_by_name") or "",
                    "reference_id": shift_id,
                    "amount_delta": round(counted_cash - expected_cash, 2),
                },
            )
        except Exception:  # noqa: BLE001 - audit must never block the drawer close
            logger.exception("Failed to write shift_closed audit for %s", shift_id)
    return SyncPushResult(client_event_id=event.client_event_id, status="applied")


async def _apply_warranty_claim(
    db, event: SyncEventIn, payload: dict[str, Any], user: dict[str, Any]
) -> SyncPushResult:
    result, _ = await _apply_staleness_upsert(
        db, event, payload, await resolve_tenant_id(db, user), "warranty_claims"
    )
    return result


async def _apply_rider(
    db, event: SyncEventIn, payload: dict[str, Any], user: dict[str, Any]
) -> SyncPushResult:
    """The store's rider directory. The replace-upsert refuses a foreign id, and the tenant
    it is stamped with comes from the token — a payload that names another store's rider row
    is rejected rather than adopted.
    """
    if not str(payload.get("name") or "").strip():
        return _conflict(event.client_event_id, "Rider name is required")
    if not str(payload.get("phone") or "").strip():
        return _conflict(event.client_event_id, "Rider phone number is required")
    payload = {
        **payload,
        "name": str(payload["name"]).strip()[:120],
        "phone": str(payload["phone"]).strip()[:40],
        "company_or_plate": str(payload.get("company_or_plate") or "")[:120],
        "notes": str(payload.get("notes") or "")[:1000],
        "active": bool(payload.get("active", True)),
        "deleted": bool(payload.get("deleted")),
    }
    fee = payload.get("default_fee")
    if fee is None or fee == "":
        payload.pop("default_fee", None)
    else:
        try:
            payload["default_fee"] = max(0.0, round(float(fee), 2))
        except (TypeError, ValueError):
            return _conflict(event.client_event_id, "Rider default fee must be a number")
    result, _ = await _apply_staleness_upsert(
        db, event, payload, await resolve_tenant_id(db, user), "riders"
    )
    return result


def _item_image_error(payload: dict[str, Any], *, label: str = "Product") -> str | None:
    """An item photo is optional, small and an image — anything else is refused before it is stored.

    A record without the key is normal (every row created before the photo picker exists), so absence is
    not an error; an empty string is how the app says "remove the photo", which the replace-upsert then drops.
    Products and serialized units arrive through different write paths but share one budget and one check.
    """
    image = payload.get("image_url")
    if image is None or image == "":
        return None
    if not isinstance(image, str) or not image.startswith(_ITEM_IMAGE_PREFIXES):
        return f"{label} image must be an image data URL"
    if len(image) > _MAX_ITEM_IMAGE_CHARS:
        return f"{label} image is too large to store"
    return None


async def process_event(db, event: SyncEventIn, user: dict[str, Any]) -> SyncPushResult:
    # Resolved once per event; every write below is stamped with this, never with
    # a tenant_id the client might have put in its payload.
    tenant_id = await resolve_tenant_id(db, user)
    # Claim the id first: if anything was recorded before, do not re-apply.
    if not await _claim_event(db, event, tenant_id):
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
        if event.entity_type not in CASHIER_ALLOWED and user["role"] == "cashier":
            result = _conflict(
                event.client_event_id,
                "Cashiers cannot push stock or credit term changes; ask a manager to perform this action online",
            )
        else:
            payload = event.payload or {}
            if event.entity_type == "sale" and event.action == "create":
                result = await _apply_sale(db, event, payload, user)
            elif event.entity_type == "sale" and event.action == "update":
                result = await _apply_sale_update(db, event, payload, user)
            elif event.entity_type == "sale_signature":
                result = await _apply_sale_signature(db, event, payload, user)
            elif event.entity_type == "sale_delivery":
                result = await _apply_sale_delivery(db, event, payload, user)
            elif event.entity_type == "stock_ledger" and event.action == "adjust":
                result = await _apply_stock_ledger(db, event, payload, user)
            elif event.entity_type == "credit_payment" and event.action == "create":
                result = await _apply_credit_payment(db, event, payload, user)
            elif event.entity_type == "credit_account" and event.action == "create":
                result = await _apply_credit_account_create(db, event, payload, user)
            elif event.entity_type == "credit_account" and event.action == "update":
                result = await _apply_credit_account_update(db, event, payload, user)
            elif event.entity_type == "vendor_credit" and event.action in ("create", "update"):
                result = await _apply_vendor_credit(db, event, payload, user)
            elif event.entity_type == "vendor_credit_payment" and event.action == "create":
                result = await _apply_vendor_credit_payment(db, event, payload, user)
            elif event.entity_type == "creditor_payment" and event.action == "create":
                result = await _apply_creditor_payment(db, event, payload, user)
            elif event.entity_type == "audit_log" and event.action == "create":
                result = await _apply_audit_log(db, event, payload, user)
            elif event.entity_type == "repair_ticket" and event.action in ("create", "update"):
                result = await _apply_repair_ticket(db, event, payload, user)
            elif event.entity_type == "supplier" and event.action in ("create", "update"):
                result = await _apply_supplier(db, event, payload, user)
            elif event.entity_type == "purchase_order" and event.action in ("create", "update"):
                result = await _apply_purchase_order(db, event, payload, user)
            elif event.entity_type == "expense" and event.action in ("create", "update"):
                result = await _apply_expense(db, event, payload, user)
            elif event.entity_type == "cash_drawer_shift" and event.action in ("create", "update"):
                result = await _apply_cash_drawer_shift(db, event, payload, user)
            elif event.entity_type == "warranty_claim" and event.action in ("create", "update"):
                result = await _apply_warranty_claim(db, event, payload, user)
            elif event.entity_type == "rider" and event.action in ("create", "update"):
                result = await _apply_rider(db, event, payload, user)
            elif event.entity_type == "product":
                image_error = _item_image_error(payload)
                if image_error:
                    result = _conflict(event.client_event_id, image_error)
                else:
                    preserve: tuple[str, ...] = ()
                    if event.action == "update":
                        # Quantities only change via ledger deltas — carry the stored count
                        # across the replace so stripping it cannot delete it.
                        payload = {**payload}
                        payload.pop("quantity_on_hand", None)
                        preserve = ("quantity_on_hand",)
                    result, _ = await _apply_staleness_upsert(
                        db, event, payload, tenant_id, "products", preserve=preserve
                    )
            elif event.entity_type == "serialized_unit":
                image_error = _item_image_error(payload, label="Device")
                if image_error:
                    result = _conflict(event.client_event_id, image_error)
                else:
                    result, _ = await _apply_staleness_upsert(db, event, payload, tenant_id, "serialized_units")
            elif event.entity_type == "customer":
                result = await _apply_customer(db, event, payload, user)
            elif event.entity_type == "transfer":
                result, _ = await _apply_staleness_upsert(db, event, payload, tenant_id, "transfers")
            elif event.entity_type == "settings":
                # Clients key settings by branch ('MAIN'), so the server adds the
                # tenant to the Mongo _id — otherwise every store shares one doc.
                payload = {
                    **payload,
                    "tenant_id": tenant_id,
                    "customer_types": payload.get("customer_types") or default_customer_types(),
                }
                result, wrote = await _apply_staleness_upsert(
                    db,
                    event,
                    payload,
                    tenant_id,
                    "settings",
                    doc_id=settings_doc_id(tenant_id, payload.get("branch_id")),
                )
                if wrote:
                    await log_audit(
                        db, user, "settings_updated", "settings", payload.get("id") or "",
                        after={"branch_name": payload.get("branch_name"), "store_name": payload.get("store_name")},
                    )
            else:
                result = _conflict(
                    event.client_event_id,
                    f"Unsupported combination: {event.entity_type}/{event.action}",
                )
    except _ForeignRecordError as exc:
        logger.warning("Refused cross-tenant sync write for event %s: %s", event.client_event_id, exc)
        result = _conflict(event.client_event_id, str(exc))
    except Exception as exc:  # noqa: BLE001 - one bad event must not kill the batch
        # Only the driver's own text is logged: a Mongo error message can name another
        # tenant's id and index keys, and the terminal stores whatever this returns.
        logger.exception("Failed to process event %s", event.client_event_id)
        result = _conflict(event.client_event_id, f"Server error ({type(exc).__name__})")

    if result.status == "conflict":
        try:
            await log_audit(
                db, user, "sync_conflict", event.entity_type, event.client_event_id,
                reason=result.message,
            )
        except Exception:  # noqa: BLE001 - audit must never block sync
            logger.exception("Failed to write sync conflict audit for %s", event.client_event_id)

    await _finalize_event(db, event, tenant_id, result.status, result.message)
    return result


@router.post("/push", response_model=SyncPushOut)
async def sync_push(body: SyncPushIn, user: dict = Depends(current_user)) -> SyncPushOut:
    # The batch's tenant is resolved from the token once, so every write below can prove
    # the id it is upserting already belongs to this store.
    db = _StampedDB(get_db(), now_iso(), await resolve_tenant_id(get_db(), user))
    results: list[SyncPushResult] = []
    # Earlier timestamps win: process in chronological order so the first
    # terminal to sell an IMEI is the one the server accepts.
    for event in sorted(body.events, key=lambda e: e.created_at):
        try:
            results.append(await process_event(db, event, user))
        except Exception as exc:  # noqa: BLE001 - safety net for claim-time DB errors
            logger.exception("Failed to process event %s", event.client_event_id)
            results.append(_conflict(event.client_event_id, f"Server error ({type(exc).__name__})"))
    return SyncPushOut(results=results, server_time=now_iso())


def _parse_since(since: str) -> str:
    if not since:
        return ""
    if len(since) < 10 or "T" not in since:
        raise HTTPException(status_code=422, detail="'since' must be an ISO-8601 timestamp")
    return since


def _strip_for_cashier(doc: dict[str, Any]) -> dict[str, Any]:
    """Cashiers must never see cost prices, profits or margins in the UI or the API."""
    out: dict[str, Any] = {}
    for key, value in doc.items():
        if key in ("cost_price", "profit", "margin", "purchase_price"):
            continue
        if key == "items" and isinstance(value, list):
            out[key] = [_strip_for_cashier(i) for i in value if isinstance(i, dict)]
        else:
            out[key] = value
    return out


def _strip_vendor_costs(doc: dict[str, Any]) -> dict[str, Any]:
    """Cashiers must never see negotiated credit values (unit costs/prices) on vendor records."""
    out: dict[str, Any] = {}
    for key, value in doc.items():
        if key in ("item_we_collected", "item_they_collected") and isinstance(value, dict):
            item = {k: v for k, v in value.items() if k not in ("unit_cost", "unit_price", "total_value")}
            out[key] = item
        else:
            out[key] = value
    return out


def _strip_repair_costs(doc: dict[str, Any]) -> dict[str, Any]:
    """Cashiers must never see spare-part unit costs on repair tickets."""
    out = dict(doc)
    parts = doc.get("parts_used")
    if isinstance(parts, list):
        out["parts_used"] = [
            {k: v for k, v in part.items() if k != "unit_cost"}
            for part in parts
            if isinstance(part, dict)
        ]
    return out


def _strip_po_costs(doc: dict[str, Any]) -> dict[str, Any]:
    """Cashiers must never see supplier unit costs on purchase orders."""
    out = dict(doc)
    items = doc.get("items")
    if isinstance(items, list):
        out["items"] = [
            {k: v for k, v in item.items() if k != "unit_cost"}
            for item in items
            if isinstance(item, dict)
        ]
    return out


@router.get("/pull")
async def sync_pull(
    since: str = Query(default="", description="ISO-8601 timestamp of last successful pull"),
    user: dict = Depends(current_user),
) -> dict[str, Any]:
    db = get_db()
    # Taken before any read: a write that lands mid-pull must still be ahead of the
    # watermark we hand back, otherwise it is skipped by this client forever.
    pulled_at = now_iso()
    since = _parse_since(since)

    # Every collection is read strictly inside the caller's tenant. Records written
    # before tenant stamping existed stay invisible rather than leak across stores.
    tenant_id = await resolve_tenant_id(db, user)

    async def _fetch(
        collection: str, ts_field: str = "updated_at", extra: dict[str, Any] | None = None
    ) -> list[dict[str, Any]]:
        query: dict[str, Any] = {"tenant_id": tenant_id, **(extra or {})}
        if since:
            # Client clocks can run behind, so a backdated write is only ever found by
            # the server's own receipt stamp. Documents predating that field keep the
            # old comparison instead of vanishing from replication.
            query["$or"] = [
                {"synced_at": {"$gt": since}},
                {"synced_at": {"$exists": False}, ts_field: {"$gt": since}},
            ]
        docs = []
        cursor = db[collection].find(query)
        async for doc in cursor:
            doc.pop("_id", None)
            docs.append(doc)
        return docs

    # Eighteen collections fetched one after another is eighteen Atlas round trips, which is
    # seconds on a cold serverless instance. Issued together a first sync stays well inside
    # the function's wall clock even for a fully stocked store.
    (
        products,
        serialized_units,
        sales,
        customers,
        stock_ledger,
        settings,
        transfers,
        credit_accounts,
        credit_payments,
        vendor_credits,
        vendor_credit_payments,
        creditor_payments,
        repair_tickets,
        suppliers,
        purchase_orders,
        expenses,
        cash_drawer_shifts,
        warranty_claims,
        riders,
        raw_users,
    ) = await asyncio.gather(
        _fetch("products"),
        _fetch("serialized_units"),
        _fetch("sales"),
        _fetch("customers"),
        _fetch("stock_ledger", ts_field="created_at"),
        _fetch("settings"),
        _fetch("transfers"),
        _fetch("credit_accounts"),
        _fetch("credit_payments"),
        _fetch("vendor_credits"),
        _fetch("vendor_credit_payments"),
        _fetch("creditor_payments", ts_field="created_at"),
        _fetch("repair_tickets"),
        _fetch("suppliers"),
        _fetch("purchase_orders"),
        _fetch("expenses"),
        _fetch("cash_drawer_shifts"),
        _fetch("warranty_claims"),
        _fetch("riders"),
        # Pulled for every role, because every role's till has to learn who to stop unlocking. What
        # leaves the process is projected per role below — a cashier sees ids and flags, no roster.
        _fetch("users"),
    )

    if user["role"] == "cashier":
        # A cashier's till still has to learn who to stop unlocking, so it receives the suspended
        # rows and nothing else — an id with its flags, never the roster or any PIN material.
        users_out = [
            {
                "id": u.get("id") or "",
                "active": False,
                "deleted": bool(u.get("deleted")),
                "updated_at": u.get("updated_at") or "",
            }
            for u in raw_users
            if not u.get("active", True) or u.get("deleted")
        ]
        audit_out: list[dict[str, Any]] = []
        products = [_strip_for_cashier(p) for p in products]
        serialized_units = [_strip_for_cashier(u) for u in serialized_units]
        sales = [_strip_for_cashier(s) for s in sales]
        stock_ledger = [_strip_for_cashier(e) for e in stock_ledger]
        # Cashiers never see negotiated credit values on vendor records.
        vendor_credits = [_strip_vendor_costs(v) for v in vendor_credits]
        # Cashiers never see spare-part or supplier unit costs.
        repair_tickets = [_strip_repair_costs(t) for t in repair_tickets]
        purchase_orders = [_strip_po_costs(p) for p in purchase_orders]
        # Expense totals stay manager+ only. Drawer shifts narrow rather than vanish: a cashier needs
        # their own open count so a second till, or one that re-synced after a wipe, can still finish
        # the drawer it started instead of opening a duplicate.
        expenses = []
        cash_drawer_shifts = [s for s in cash_drawer_shifts if s.get("staff_id") == user.get("id")]
    else:
        audit_out = await _fetch("audit_logs")
        users_out = [
            {
                "id": u.get("id") or "",
                "username": u.get("username") or "",
                "display_name": u.get("display_name") or "",
                "role": u.get("role") or "cashier",
                "active": bool(u.get("active", True)),
                "deleted": bool(u.get("deleted")),
                # No hash rides here, only the stamp that lets a till notice its cached PIN is stale.
                "pin_updated_at": u.get("pin_updated_at", ""),
                "updated_at": u.get("updated_at") or "",
            }
            for u in raw_users
        ]

    return {
        "server_time": pulled_at,
        "products": products,
        "serialized_units": serialized_units,
        "sales": sales,
        "customers": customers,
        "stock_ledger": stock_ledger,
        "users": users_out,
        "settings": settings,
        "transfers": transfers,
        "credit_accounts": credit_accounts,
        "credit_payments": credit_payments,
        "vendor_credits": vendor_credits,
        "vendor_credit_payments": vendor_credit_payments,
        "creditor_payments": creditor_payments,
        "audit_logs": audit_out,
        "repair_tickets": repair_tickets,
        "suppliers": suppliers,
        "purchase_orders": purchase_orders,
        "expenses": expenses,
        "cash_drawer_shifts": cash_drawer_shifts,
        "warranty_claims": warranty_claims,
        "riders": riders,
    }


RECORD_COLLECTIONS: dict[str, str] = {
    "sale": "sales",
    "sale_signature": "sales",
    "sale_delivery": "sales",
    "serialized_unit": "serialized_units",
    "stock_ledger": "stock_ledger",
    "product": "products",
    "customer": "customers",
    "settings": "settings",
    "transfer": "transfers",
    "credit_account": "credit_accounts",
    "credit_payment": "credit_payments",
    "vendor_credit": "vendor_credits",
    "vendor_credit_payment": "vendor_credit_payments",
    "creditor_payment": "creditor_payments",
    "audit_log": "audit_logs",
    "repair_ticket": "repair_tickets",
    "supplier": "suppliers",
    "purchase_order": "purchase_orders",
    "expense": "expenses",
    "cash_drawer_shift": "cash_drawer_shifts",
    "warranty_claim": "warranty_claims",
    "rider": "riders",
}

# Recorded conflicts can be older than the snapshot shipping, and a terminal may have
# resolved a record while offline, so the server copy is fetched on demand for the diff view.
@router.get("/record")
async def sync_record(
    entity_type: str = Query(..., description="Sync entity type"),
    record_id: str = Query(..., max_length=128),
    user: dict = Depends(current_user),
) -> dict[str, Any]:
    collection = RECORD_COLLECTIONS.get(entity_type)
    if collection is None:
        raise HTTPException(status_code=422, detail=f"Unknown entity type '{entity_type}'")
    if user["role"] == "cashier" and entity_type in ("expense", "cash_drawer_shift", "audit_log"):
        return {
            "found": False,
            "entity_type": entity_type,
            "collection": collection,
            "record_id": record_id,
            "doc": None,
            # Audit snapshots hold full before/after records, including the cost prices
            # the pull path strips for cashiers, so the record endpoint must refuse them too.
            "reason": "Cashiers cannot read expense, drawer or audit records",
            "server_time": now_iso(),
        }

    db = get_db()
    tenant_id = await resolve_tenant_id(db, user)
    # Clients key settings by branch while the server stores '<tenant>::<branch>',
    # so the plain id field is the fallback for every collection.
    doc = await db[collection].find_one({"_id": record_id, "tenant_id": tenant_id})
    if doc is None:
        doc = await db[collection].find_one({"id": record_id, "tenant_id": tenant_id})

    if doc is not None and user["role"] == "cashier":
        if entity_type in ("product", "serialized_unit", "sale", "stock_ledger"):
            doc = _strip_for_cashier(doc)
        elif entity_type == "vendor_credit":
            doc = _strip_vendor_costs(doc)
        elif entity_type == "repair_ticket":
            doc = _strip_repair_costs(doc)
        elif entity_type == "purchase_order":
            doc = _strip_po_costs(doc)

    return {
        "found": doc is not None,
        "entity_type": entity_type,
        "collection": collection,
        "record_id": record_id,
        "doc": _outward(doc),
        "server_time": now_iso(),
    }
