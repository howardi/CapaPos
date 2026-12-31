"""Public receipt & warranty verification.

Unauthenticated single-receipt lookup for the QR code printed on receipts.
The response is built from an explicit whitelist — cost prices, profit
margins, customer contact details, staff names/PINs and audit data never
leave this endpoint, no matter what the underlying sale document contains.

The two write routes at the bottom are held to the same rule and a stricter one: they are the only
public paths that change a sale, so between them they move two counters and three signature fields,
and a receipt that already carries a mark cannot have it replaced from here.
"""
import calendar
from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, HTTPException, Request

from ..audit import log_audit
from ..db import get_db
from ..models import (
    ALREADY_SIGNED_DETAIL,
    MAX_SIGNATURE_CHARS,
    SIGNATURE_IMAGE_PREFIXES,
    SignatureSubmitIn,
    already_signed,
)
from ..security import (
    clear_failed_attempts,
    client_ip,
    now_iso,
    record_failed_attempt,
    refuse_locked_out,
    store_settings_for,
)
from ..webhooks import RECEIPT_DOWNLOADED, RECEIPT_SIGNED, fire_receipt_event

router = APIRouter(prefix="/api/verify", tags=["verify"])

_UNIT_SAFE_FIELDS = ("brand", "model", "storage", "color", "condition")

# A visitor can refresh and download again, so the counter only has to stay useful to the owner,
# not hold an honest total. Ceil it and a scripted run cannot inflate the number into nonsense.
_DOWNLOAD_COUNT_CEILING = 999

# The mark occupies three fields; writing any of them from a public page is the whole exposure,
# so a name is bounded to what the pad stores and the image to the same ceiling a till obeys.
_MAX_SIGNED_NAME_CHARS = 120


def _mark_error(signature: str, signed_name: str) -> str | None:
    """Why this mark cannot be stored, or None when it can.

    The same ceilings the till's own signature push enforces: a customer on their phone must never
    get a looser rule than a cashier, or the public page becomes the way around it.
    """
    if not signature and not signed_name:
        return "Sign in the box, or type the name to print"
    if signature and not signature.startswith(SIGNATURE_IMAGE_PREFIXES):
        # A bare `data:image/` test admits SVG, which is markup a viewer will execute rather than
        # the pixels a canvas produces.
        return "The signature must be a PNG or WebP image"
    if len(signature) > MAX_SIGNATURE_CHARS:
        return "That signature is too large to store"
    return None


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


async def _sole_sale(db, code: str, attempt_key: str) -> dict[str, Any]:
    """The one sale a receipt code names, or a 404 that publishes nothing.

    Codes are generated per till, so two stores can theoretically mint the same one. Serving
    whichever Mongo happens to yield first would publish the wrong store's receipt — and stamping
    the wrong sale would be worse — so an ambiguous code verifies nothing at all.
    """
    matches = await db.sales.find({"receipt_no": code}).limit(2).to_list(2)
    if not matches or len(matches) > 1:
        await record_failed_attempt(db, attempt_key)
        raise HTTPException(status_code=404, detail="Receipt not found")
    return matches[0]


@router.get("/{receipt_code}")
async def verify_receipt(receipt_code: str, request: Request) -> dict[str, Any]:
    db = get_db()
    # Guessing a code used to be a ten-thousand-shot exercise; the throttle is what stops
    # the remaining space from being walked at all from one address.
    attempt_key = f"verify:{client_ip(request)}"
    await refuse_locked_out(db, attempt_key)
    sale = await _sole_sale(db, receipt_code.strip(), attempt_key)

    tenant_id = sale.get("tenant_id") or ""
    settings_doc = await store_settings_for(db, sale)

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
            # The till that rang the sale up, because a chain's warranty cover is answered branch by
            # branch. Settings are keyed by branch, so this is the selling branch's own name.
            "branch_name": settings_doc.get("branch_name") or "",
            "logo_url": settings_doc.get("store_logo_url") or "",
            "phone": settings_doc.get("phone") or "",
            # Lets the visitor's WhatsApp link dial a locally-typed store number correctly.
            "dial_code": settings_doc.get("dial_code") or "",
            "currency_code": settings_doc.get("currency_code") or "",
            # The same cover the printed receipt states, so the page can answer "what does my
            # warranty say?" without the customer hunting for the slip.
            "warranty_terms": settings_doc.get("warranty_terms") or "",
        },
        "receipt_no": sale.get("receipt_no") or "",
        "purchased_at": sale.get("created_at") or "",
        "currency_symbol": sale.get("currency_symbol") or settings_doc.get("currency_symbol") or "",
        "total": sale.get("total"),
        # Whether the acceptance mark is already on file, so the page shows it instead of asking the
        # buyer to sign twice. The name is the one they or a receiver typed; nothing else moves.
        "signed_name": str(sale.get("customer_signed_name") or "")[:_MAX_SIGNED_NAME_CHARS],
        "signed_at": str(sale.get("customer_signed_at") or "")[:40],
        "items": items,
    }


def _sale_key(sale: dict[str, Any]) -> dict[str, Any]:
    """Address the sale this endpoint just read, by its own id and its own tenant stamp.

    The id came off the document, so it cannot point at another store's record. The tenant is added
    as a second lock when the sale carries one, and left out for pre-tenant rows that carry none —
    an empty string there would simply stop the write from matching anything.
    """
    key = {"_id": sale.get("_id")}
    if sale.get("tenant_id"):
        key["tenant_id"] = sale["tenant_id"]
    return key


@router.post("/{receipt_code}/downloaded")
async def record_receipt_download(receipt_code: str, request: Request) -> dict[str, Any]:
    """Stamp the moment a buyer took their own copy of the receipt.

    The till cannot see this happen: it is the customer's phone, days after the counter closed. Two
    counters move and nothing else, and the reply is a literal of three keys, so even a caller who
    guessed the code learns nothing the printed receipt did not already say.
    """
    db = get_db()
    attempt_key = f"verify:{client_ip(request)}"
    await refuse_locked_out(db, attempt_key)
    sale = await _sole_sale(db, receipt_code.strip(), attempt_key)
    ts = now_iso()
    count = min(int(sale.get("receipt_download_count") or 0) + 1, _DOWNLOAD_COUNT_CEILING)
    # First touch wins the timestamp, because what the owner wants is proof the buyer ever got it.
    # How many times they came back is the count's job.
    first = {} if sale.get("receipt_downloaded_at") else {"receipt_downloaded_at": ts}
    # `updated_at` stays untouched on purpose: this is not the store editing its own record, and a
    # bumped clock there makes a till's later re-push of the sale look stale. `synced_at` is what the
    # pull cursor reads, so it alone tells every till to come and collect the new count.
    await db.sales.update_one(_sale_key(sale), {"$set": {"receipt_download_count": count, "synced_at": ts, **first}})
    await fire_receipt_event(
        await store_settings_for(db, sale),
        RECEIPT_DOWNLOADED,
        str(sale.get("receipt_no") or ""),
        download_count=count,
    )
    await clear_failed_attempts(db, attempt_key)
    return {
        "receipt_no": sale.get("receipt_no") or "",
        "downloaded_at": sale.get("receipt_downloaded_at") or ts,
        "download_count": count,
    }


@router.post("/{receipt_code}/sign")
async def sign_received_receipt(
    receipt_code: str, body: SignatureSubmitIn, request: Request
) -> dict[str, Any]:
    """The buyer's own acceptance mark, taken on the public page instead of a link the store minted.

    Three fields, onto a receipt that carries none. A signature is evidence, so whoever read a code
    off a paper slip must not be able to replace the mark the store already holds — but the first
    mark needs no staff session to arrive, which is what lets a customer confirm at 9pm without
    waiting for someone at the counter to send a link.
    """
    db = get_db()
    attempt_key = f"verify:{client_ip(request)}"
    await refuse_locked_out(db, attempt_key)
    sale = await _sole_sale(db, receipt_code.strip(), attempt_key)

    signature = (body.customer_signature or "").strip()
    signed_name = (body.customer_signed_name or "").strip()[:_MAX_SIGNED_NAME_CHARS]
    mark_error = _mark_error(signature, signed_name)
    if mark_error:
        # An empty box is a customer who tapped too soon, not a guesser. Only a mark that looks like
        # markup — the kind this page's canvas cannot produce — counts against the address.
        if signature:
            await record_failed_attempt(db, attempt_key)
        raise HTTPException(status_code=400, detail=mark_error)
    if already_signed(sale):
        raise HTTPException(status_code=409, detail=ALREADY_SIGNED_DETAIL)

    settings_doc = await store_settings_for(db, sale)
    ts = now_iso()
    # The guard sits inside the write, not only before it: two people opening one receipt at the same
    # instant must still produce one signature, and this filter is the line that decides which one.
    written = await db.sales.update_one(
        {
            **_sale_key(sale),
            "customer_signature": {"$in": [None, ""]},
            "customer_signed_name": {"$in": [None, ""]},
        },
        {"$set": {
            "customer_signature": signature,
            "customer_signed_name": signed_name,
            "customer_signed_at": ts,
            "synced_at": ts,
        }},
    )
    if written.matched_count == 0:
        holder = await db.sales.find_one(
            _sale_key(sale), {"customer_signature": 1, "customer_signed_name": 1}
        )
        if holder is None:
            raise HTTPException(status_code=404, detail="Receipt not found")
        raise HTTPException(status_code=409, detail=ALREADY_SIGNED_DETAIL)

    await log_audit(
        db, None, "sale_signed_public", "sale", str(sale.get("_id") or ""),
        after={"signed": True, "drawn": bool(signature), "typed_name": not signature},
        reason=f"public verify receipt {sale.get('receipt_no') or ''}",
        tenant_id=str(sale.get("tenant_id") or ""),
    )
    await fire_receipt_event(
        settings_doc,
        RECEIPT_SIGNED,
        str(sale.get("receipt_no") or ""),
        download_count=int(sale.get("receipt_download_count") or 0),
        signed_name=signed_name,
    )
    await clear_failed_attempts(db, attempt_key)
    return {
        "status": "signed",
        "receipt_no": sale.get("receipt_no") or "",
        "signed_at": ts,
        "signed_name": signed_name,
    }