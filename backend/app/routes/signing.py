"""One-time public signing links for receipts the customer never stood in the shop to sign.

An online order, a waybill, a corporate buyer: the goods leave the counter before the mark
does. A staff member mints a single-use link, the customer opens it on their own phone, and
the signature lands on the sale document so the store's next sync pull carries it to every
till and every printed receipt.

Three rules hold the door. The token exists on the server only as a SHA-256 hash, so a read
of this collection cannot hand out live signing links. The invoice a stranger sees is built
from an explicit whitelist — cost prices, margins, staff identity and internal notes never
leave this endpoint no matter what the sale document holds. And the mark is consumed once:
signing through one link retires every link that receipt still has, and a receipt that already
carries a mark accepts no second one.
"""
import hashlib
import secrets
from datetime import datetime, timedelta, timezone
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request

from ..audit import log_audit
from ..config import get_settings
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
    current_user,
    new_id,
    now_iso,
    record_failed_attempt,
    refuse_locked_out,
    store_settings_for,
)
from ..webhooks import RECEIPT_SIGNED, fire_receipt_event
from .billing import resolve_tenant_id

link_router = APIRouter(prefix="/api/sales", tags=["signing"])
public_router = APIRouter(prefix="/api/public/sign", tags=["signing"])

# A week, because the customer may open the link days after the parcel arrives — and a link
# that never expires is a receipt left readable to whoever the WhatsApp message gets forwarded to.
LINK_TTL_DAYS = 7

# The pad truncates here and the sale document stores the same width, so a longer name buys nothing.
_MAX_NAME_CHARS = 120

# Used when a caller arrives with no Origin header at all — server-to-server, or the in-process
# test client. Production browsers send their own origin, so this is a last resort rather than a default.
_FALLBACK_LINK_ORIGIN = "https://uchpos.vercel.app"


def _fmt(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _parse(value: Any) -> datetime | None:
    try:
        return datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except (TypeError, ValueError):
        return None


def _token_hash(token: str) -> str:
    """Only ever the digest is stored or compared, never the token a customer holds."""
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _number(value: Any) -> float:
    try:
        return round(float(value or 0), 2)
    except (TypeError, ValueError):
        return 0.0


def _link_origin(request: Request) -> str:
    """Where /#/sign/<token> should be opened from.

    FRONTEND_ORIGIN pins it for a deploy. Otherwise the caller's own Origin is the page the
    link will be pasted back into, which keeps a preview or a localhost session from handing
    out production URLs. A header alone cannot be trusted to be a *page* origin, so it is only
    ever used to build a link the store itself then shares — nothing on this server redirects to it.
    """
    configured = get_settings().frontend_origin.strip().rstrip("/")
    if configured:
        return configured
    header = (request.headers.get("origin") or "").strip().rstrip("/")
    if header.startswith(("http://", "https://")):
        return header
    return _FALLBACK_LINK_ORIGIN


def _expired(expires_at: Any) -> bool:
    until = _parse(expires_at)
    if until is None:
        # A link with no readable expiry is a link that can never be proved dead. Retire it.
        return True
    return until <= datetime.now(timezone.utc)


def _is_used(link: dict[str, Any]) -> bool:
    return bool(link.get("used_at"))


def _safe_invoice(sale: dict[str, Any], store: dict[str, Any]) -> dict[str, Any]:
    """The customer-facing half of a receipt, rebuilt key by key.

    Nothing is copied wholesale from the sale document: a field the app starts storing next
    month — cost price, margin, staff note — stays invisible here until someone adds it.
    """
    items: list[dict[str, Any]] = []
    for raw in sale.get("items") or []:
        if not isinstance(raw, dict):
            continue
        qty = _number(raw.get("qty"))
        unit_price = _number(raw.get("unit_price"))
        items.append({
            "name": str(raw.get("name") or "")[:160],
            "qty": qty,
            "unit_price": unit_price,
            "amount": _number(raw.get("line_total")) or round(qty * unit_price, 2),
        })
    total = _number(sale.get("total"))
    paid = round(sum(
        _number(p.get("amount")) for p in sale.get("payments") or [] if isinstance(p, dict)
    ), 2)
    signed_name = str(sale.get("customer_signed_name") or "")[:_MAX_NAME_CHARS]
    symbol = str(sale.get("currency_symbol") or store.get("currency_symbol") or "₦")[:8]
    decimals = sale.get("currency_decimal_places")
    return {
        "store": {
            "name": str(store.get("store_name") or "")[:128],
            "logo_url": str(store.get("store_logo_url") or ""),
            "phone": str(store.get("phone") or "")[:64],
            "address": str(store.get("address") or "")[:256],
        },
        "receipt_no": str(sale.get("receipt_no") or "")[:64],
        "date": str(sale.get("created_at") or "")[:40],
        "customer_name": str(sale.get("customer_name") or "")[:120],
        "currency_symbol": symbol,
        "currency_decimal_places": int(decimals) if isinstance(decimals, (int, float)) else 2,
        "items": items,
        "subtotal": _number(sale.get("subtotal")),
        "discount": _number(sale.get("discount_amount")),
        "dispatch_fee": _number(sale.get("dispatch_fee")),
        "total": total,
        "amount_paid": paid,
        "balance_due": round(max(0.0, total - paid), 2),
        "already_signed": already_signed(sale),
        "signed_at": str(sale.get("customer_signed_at") or "")[:40],
        "signed_name": signed_name,
    }


@link_router.post("/{sale_id}/signature-link", status_code=201)
async def create_signature_link(
    sale_id: str, request: Request, user: dict[str, Any] = Depends(current_user)
) -> dict[str, Any]:
    """Mint a fresh single-use link for one of this store's own receipts.

    Every tap issues a new token instead of returning an old one: the server keeps only hashes,
    so it cannot hand back a raw token it was never allowed to store. A superseded link simply
    sits unused until it expires.
    """
    db = get_db()
    tenant_id = await resolve_tenant_id(db, user)
    sale = await db.sales.find_one({"_id": sale_id, "tenant_id": tenant_id})
    if sale is None:
        raise HTTPException(status_code=404, detail="Sale not found for this store")

    now = datetime.now(timezone.utc)
    token = secrets.token_urlsafe(32)
    expires_at = _fmt(now + timedelta(days=LINK_TTL_DAYS))
    await db.signature_links.insert_one({
        "_id": new_id(),
        "tenant_id": tenant_id,
        "sale_id": sale_id,
        "receipt_no": sale.get("receipt_no") or "",
        "token_hash": _token_hash(token),
        "created_by": user.get("id") or "",
        "created_by_name": user.get("display_name") or user.get("username") or "",
        "created_at": _fmt(now),
        "expires_at": expires_at,
        "used_at": None,
    })
    await log_audit(
        db, user, "signature_link_created", "sale", sale_id,
        after={"receipt_no": sale.get("receipt_no") or "", "expires_at": expires_at},
        tenant_id=tenant_id,
    )
    return {"url": f"{_link_origin(request)}/#/sign/{token}", "expires_at": expires_at}


@public_router.get("/{token}")
async def read_signing_invoice(token: str, request: Request) -> dict[str, Any]:
    """Show one receipt to the person holding its link, with no session and no staff rights."""
    db = get_db()
    attempt_key = f"sign:{client_ip(request)}"
    await refuse_locked_out(db, attempt_key)

    link = await db.signature_links.find_one({"token_hash": _token_hash(token)})
    if link is None:
        # An unknown token is the only thing here worth counting: expired and used links are
        # honest states a real customer reaches for, and locking an office out over them is not.
        await record_failed_attempt(db, attempt_key)
        raise HTTPException(status_code=404, detail="This signing link is not valid")
    if _is_used(link):
        raise HTTPException(status_code=410, detail="This signing link has already been used")
    if _expired(link.get("expires_at")):
        raise HTTPException(status_code=410, detail="This signing link has expired")

    tenant_id = str(link.get("tenant_id") or "")
    sale = await db.sales.find_one({"_id": link["sale_id"], "tenant_id": tenant_id})
    if sale is None:
        raise HTTPException(status_code=404, detail="The receipt behind this link no longer exists")

    store = await store_settings_for(db, sale)
    await clear_failed_attempts(db, attempt_key)
    return _safe_invoice(sale, store)


@public_router.post("/{token}")
async def submit_signature(
    token: str, body: SignatureSubmitIn, request: Request
) -> dict[str, Any]:
    """Attach the customer's mark to the sale, once, and let the next sync pull do the rest.

    The same fields the till's `sale_signature` handler writes, plus the server's own `synced_at`:
    no totals, no status, no stock movement rides in on a public request. A receipt that already
    carries a mark answers 409, so the person holding a link cannot replace what is on file.
    """
    db = get_db()
    attempt_key = f"sign:{client_ip(request)}"
    await refuse_locked_out(db, attempt_key)

    link = await db.signature_links.find_one({"token_hash": _token_hash(token)})
    if link is None:
        await record_failed_attempt(db, attempt_key)
        raise HTTPException(status_code=404, detail="This signing link is not valid")
    if _is_used(link):
        raise HTTPException(status_code=410, detail="This signing link has already been used")
    if _expired(link.get("expires_at")):
        raise HTTPException(status_code=410, detail="This signing link has expired")

    signature = body.customer_signature.strip()
    signed_name = body.customer_signed_name.strip()[:_MAX_NAME_CHARS]
    if not signature and not signed_name:
        raise HTTPException(status_code=400, detail="Sign in the box, or type the name to print")
    if signature and not signature.startswith(SIGNATURE_IMAGE_PREFIXES):
        raise HTTPException(status_code=400, detail="The signature must be a PNG or WebP image")
    if len(signature) > MAX_SIGNATURE_CHARS:
        raise HTTPException(status_code=400, detail="That signature is too large to store")

    tenant_id = str(link.get("tenant_id") or "")
    ts = now_iso()
    sale = await db.sales.find_one(
        {"_id": link["sale_id"], "tenant_id": tenant_id},
        {
            "branch_id": 1, "receipt_no": 1, "receipt_download_count": 1,
            "customer_signature": 1, "customer_signed_name": 1,
        },
    )
    if sale is None:
        raise HTTPException(status_code=404, detail="The receipt behind this link no longer exists")
    if already_signed(sale):
        # The page hides the pad on a receipt that is already signed, so arriving here means two
        # people opened one link. A signature is evidence: the first mark stands and the second is
        # refused, and the store clears a wrong one deliberately from its own till.
        raise HTTPException(status_code=409, detail=ALREADY_SIGNED_DETAIL)
    # Claiming the link is a compare-and-set, not a read followed by a write: two taps at the
    # same moment must produce one signature, and this is the line that decides which one.
    claimed = await db.signature_links.find_one_and_update(
        {"_id": link["_id"], "used_at": None, "expires_at": {"$gt": ts}},
        {"$set": {"used_at": ts}},
    )
    if claimed is None:
        raise HTTPException(status_code=410, detail="This signing link has already been used")

    try:
        # The guard sits inside the write, not only before it: the check above and the public
        # /api/verify/{code}/sign route can both be reached in the same instant, and this filter is
        # the line that decides whose mark the receipt keeps.
        written = await db.sales.update_one(
            {
                "_id": link["sale_id"],
                "tenant_id": tenant_id,
                "customer_signature": {"$in": [None, ""]},
                "customer_signed_name": {"$in": [None, ""]},
            },
            {"$set": {
                "customer_signature": signature,
                "customer_signed_name": signed_name,
                "customer_signed_at": ts,
                "updated_at": ts,
                "synced_at": ts,
            }},
        )
    except Exception:
        # The write never reached the sale, so the customer's mark is not lost: give them back
        # the link they were holding rather than a dead end and a trip to the counter.
        await db.signature_links.update_one({"_id": link["_id"]}, {"$set": {"used_at": None}})
        raise
    if written.matched_count == 0:
        # The sale was read as present and unsigned a moment ago, so the only way the guarded write
        # matches nothing is that someone signed it in between. Their mark stands, and this link
        # stays spent: the receipt is closed, and re-opening it would only invite a third attempt.
        raise HTTPException(status_code=409, detail=ALREADY_SIGNED_DETAIL)

    await db.signature_links.update_many(
        {"tenant_id": tenant_id, "sale_id": link["sale_id"], "used_at": None},
        {"$set": {"used_at": ts}},
    )
    await log_audit(
        db, None, "sale_signed_remote", "sale", link["sale_id"],
        after={"signed": True, "drawn": bool(signature), "typed_name": not signature},
        reason=f"public signing link {link['_id']}",
        tenant_id=tenant_id,
    )
    await fire_receipt_event(
        await store_settings_for(db, sale),
        RECEIPT_SIGNED,
        str(sale.get("receipt_no") or link.get("receipt_no") or ""),
        download_count=int(sale.get("receipt_download_count") or 0),
        signed_name=signed_name,
    )
    return {
        "status": "signed",
        "receipt_no": str(link.get("receipt_no") or ""),
        "signed_at": ts,
        "signed_name": signed_name,
    }
