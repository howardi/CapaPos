"""Public receipt & warranty verification.

Unauthenticated single-receipt lookup for the QR code printed on receipts.
The response is built from an explicit whitelist — cost prices, profit
margins, customer contact details, staff names/PINs and audit data never
leave this endpoint, no matter what the underlying sale document contains.
"""
import calendar
from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, HTTPException

from ..db import get_db
from ..security import settings_doc_id

router = APIRouter(prefix="/api/verify", tags=["verify"])

_UNIT_SAFE_FIELDS = ("brand", "model", "storage", "color", "condition")


def _mask(value: Any, keep: int = 4) -> str:
    text = str(value or "").strip()
    if not text:
        return ""
    if len(text) <= keep:
        return "*" * len(text)
    return "*" * keep + text[-keep:]


def _add_months(dt: datetime, months: int) -> datetime:
    """Mirror JS Date#setMonth (clamps the day to the target month's length)."""
    month_index = dt.month - 1 + months
    year = dt.year + month_index // 12
    month = month_index % 12 + 1
    day = min(dt.day, calendar.monthrange(year, month)[1])
    return dt.replace(year=year, month=month, day=day)


def _parse_iso(value: Any) -> datetime | None:
    try:
        text = str(value or "")
        return datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return None


def _warranty_info(sold_at: Any, warranty_months: Any) -> dict[str, Any]:
    months = int(warranty_months or 0)
    purchased = _parse_iso(sold_at)
    if months <= 0 or purchased is None:
        return {"status": "none", "expires_at": None}
    purchased = purchased.astimezone(timezone.utc)
    expires = _add_months(purchased.replace(tzinfo=None), months).replace(tzinfo=timezone.utc)
    status = "active" if datetime.now(timezone.utc) < expires else "expired"
    return {"status": status, "expires_at": expires.isoformat(timespec="milliseconds").replace("+00:00", "Z")}


@router.get("/{receipt_code}")
async def verify_receipt(receipt_code: str) -> dict[str, Any]:
    db = get_db()
    sale = await db.sales.find_one({"receipt_no": receipt_code.strip()})
    if sale is None:
        raise HTTPException(status_code=404, detail="Receipt not found")

    tenant_id = sale.get("tenant_id") or ""
    if tenant_id:
        settings_doc = (
            await db.settings.find_one({"_id": settings_doc_id(tenant_id, sale.get("branch_id"))})
            or await db.settings.find_one({"tenant_id": tenant_id})
            or {}
        )
    else:
        # Pre-tenant single-store sales still verify against the one settings doc;
        # a stamped sale can never reach this branch.
        settings_doc = (
            await db.settings.find_one({"_id": sale.get("branch_id") or "MAIN"})
            or await db.settings.find_one(sort=[("updated_at", -1)])
            or {}
        )

    unit_ids = [
        item.get("entity_id")
        for item in sale.get("items") or []
        if item.get("type") == "serialized" and item.get("entity_id")
    ]
    units: dict[str, dict[str, Any]] = {}
    if unit_ids:
        unit_query = {"_id": {"$in": unit_ids}}
        if tenant_id:
            unit_query["tenant_id"] = tenant_id
        cursor = db.serialized_units.find(unit_query)
        units = {u["_id"]: u async for u in cursor}

    items = []
    for item in sale.get("items") or []:
        is_serialized = item.get("type") == "serialized"
        unit = units.get(item.get("entity_id")) or {}
        identifier = str(item.get("serial_or_sku") or "")
        items.append(
            {
                "name": item.get("name") or "",
                "qty": int(item.get("qty") or 1),
                # IMEI / serial numbers are masked for serialized devices; SKUs
                # for bulk accessories are catalog codes, not personal data.
                "identifier": _mask(identifier) if is_serialized else identifier,
                "unit": {k: unit.get(k) for k in _UNIT_SAFE_FIELDS if unit.get(k)} if is_serialized else None,
                "warranty": _warranty_info(sale.get("created_at"), item.get("warranty_months")),
            }
        )

    return {
        "store": {
            "name": settings_doc.get("store_name") or "",
            "logo_url": settings_doc.get("store_logo_url") or "",
            "phone": settings_doc.get("phone") or "",
            # Lets the visitor's WhatsApp link dial a locally-typed store number correctly.
            "dial_code": settings_doc.get("dial_code") or "",
            "currency_code": settings_doc.get("currency_code") or "",
        },
        "receipt_no": sale.get("receipt_no") or "",
        "purchased_at": sale.get("created_at") or "",
        "currency_symbol": sale.get("currency_symbol") or settings_doc.get("currency_symbol") or "",
        "total": sale.get("total"),
        "items": items,
    }