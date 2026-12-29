import json
import logging
import re
import time
import uuid
from html import escape
from typing import Any
from urllib.parse import urlparse

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.responses import HTMLResponse, Response
from pydantic import BaseModel

from ..config import get_settings
from ..db import get_db
from ..security import current_user, now_iso, require_roles
from .billing import resolve_tenant_id

logger = logging.getLogger("uchpos.integrations")

router = APIRouter(prefix="/api/integrations", tags=["integrations"])

SCOPES = ["https://www.googleapis.com/auth/spreadsheets"]

# The share-link proxy only ever dials docs.google.com, and a caller supplies nothing but
# the document id extracted below. Without that the endpoint is an internal-network proxy.
SHEET_FETCH_HOST = "docs.google.com"

# Google's export endpoint answers some requests with a redirect onto its own download
# hosts, so the guard on the *final* URL is a domain suffix instead of one hostname.
GOOGLE_DOWNLOAD_SUFFIXES = (".google.com", ".googleusercontent.com")

SHEET_FETCH_TIMEOUT = 15.0
SHEET_FETCH_MAX_BYTES = 10 * 1024 * 1024
XLSX_MEDIA_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
TOO_LARGE_DETAIL = (
    "That workbook is over 10 MB, which is all this endpoint fetches. Download the file from "
    "Google and upload it instead."
)

# Sheet ids are 44 characters. The floor is what turns `spreadsheets/d/x` from a wasted
# round trip into an immediate 400. `u/<n>` is the multi-account Google puts in its links.
SHEET_PATH_RE = re.compile(r"^/spreadsheets/(?:u/\d+/)?d/([A-Za-z0-9_-]{20,})(?:/.*)?$")

# OAuth state registry: only used to validate the redirect round-trip. The OAuth
# token itself is stored in a private server-side collection (db.google_token)
# keyed by tenant, and is NEVER part of the synced settings doc that gets pulled
# to all clients.
_oauth_states: dict[str, tuple[str, float]] = {}


class GSheetsRequest(BaseModel):
    sheet_id: str | None = None


class SheetFetchRequest(BaseModel):
    url: str


def _is_configured() -> bool:
    s = get_settings()
    return bool(s.google_client_id and s.google_client_secret)


def _client_config() -> dict[str, Any]:
    s = get_settings()
    return {
        "web": {
            "client_id": s.google_client_id,
            "client_secret": s.google_client_secret,
            "auth_uri": "https://accounts.google.com/o/oauth2/auth",
            "token_uri": "https://oauth2.googleapis.com/token",
            "redirect_uris": [s.google_redirect_uri],
        }
    }


async def _load_token(db, tenant_id: str) -> dict[str, Any] | None:
    doc = await db.google_token.find_one({"_id": tenant_id})
    return doc.get("token") if doc else None


async def _save_token(db, tenant_id: str, creds) -> None:
    await db.google_token.replace_one(
        {"_id": tenant_id},
        {"_id": tenant_id, "token": creds, "tenant_id": tenant_id, "updated_at": now_iso()},
        upsert=True,
    )


async def _sheets_service(db, tenant_id: str):
    """Build an authorized Sheets service, refreshing the stored token if needed."""
    try:
        from google.auth.transport.requests import Request
        from google.oauth2.credentials import Credentials
        from googleapiclient.discovery import build
    except ImportError:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Google Sheets support is not installed on this server",
        )
    token = await _load_token(db, tenant_id)
    if not token:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="not_authorized",
        )
    creds = Credentials.from_authorized_user_info(token, SCOPES)
    if creds.expired and creds.refresh_token:
        try:
            creds.refresh(Request())
            await _save_token(db, tenant_id, json.loads(creds.to_json()))
        except Exception:  # noqa: BLE001
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="not_authorized",
            )
    try:
        return build("sheets", "v4", credentials=creds, cache_discovery=False)
    except Exception:  # noqa: BLE001
        logger.exception("Failed to build Sheets service")
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Google Sheets is unreachable",
        )


def _cell(value: Any) -> Any:
    if value is None:
        return ""
    if isinstance(value, bool):
        return "Yes" if value else "No"
    if isinstance(value, (int, float, str)):
        return value
    return str(value)


async def _linked_sheet_id(db, tenant_id: str, requested: str | None) -> str:
    if requested:
        return requested
    doc = await db.settings.find_one({"tenant_id": tenant_id, "branch_id": "MAIN"})
    sheet_id = (doc or {}).get("google_sheet_id") or ""
    if not sheet_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="No linked Google Sheet. Export once to create one, or set the Sheet ID in Settings.",
        )
    return sheet_id


def _google_sheet_id(raw_url: str) -> str | None:
    """
    The document id inside a Google Sheets address, or None for anything else. Share links,
    /edit and /export addresses and published links all carry the id in the same place, and
    every request this module later makes is rebuilt from that id alone — never from the
    string the caller sent. That is what keeps a host, a port, credentials or a path out of
    the outbound request.
    """
    value = (raw_url or "").strip()
    if not value:
        return None
    try:
        parsed = urlparse(value)
    except ValueError:
        return None
    if parsed.scheme != "https" or parsed.netloc != SHEET_FETCH_HOST:
        return None
    match = SHEET_PATH_RE.match(parsed.path)
    return match.group(1) if match else None


def _is_google_host(hostname: str | None) -> bool:
    """
    Label-aware suffix test for the URL a redirect landed on: `content-sheets.google.com`
    passes, `docs.google.com.evil.com` does not.
    """
    host = (hostname or "").lower().rstrip(".")
    return any(host == suffix[1:] or host.endswith(suffix) for suffix in GOOGLE_DOWNLOAD_SUFFIXES)


async def _build_export_tabs(db, user: dict[str, Any], tenant_id: str) -> list[tuple[str, list[list[Any]]]]:
    include_costs = user["role"] != "cashier"
    tabs: list[tuple[str, list[list[Any]]]] = []

    sales_total = await db.sales.count_documents({"tenant_id": tenant_id, "status": "completed"})
    gross_pipe = await db.sales.aggregate(
        [{"$match": {"tenant_id": tenant_id, "status": "completed"}},
         {"$group": {"_id": None, "total": {"$sum": "$total"}}}]
    ).to_list(1)
    gross = gross_pipe[0]["total"] if gross_pipe else 0
    devices_in_stock = await db.serialized_units.count_documents(
        {"tenant_id": tenant_id, "status": {"$in": ["in_stock", "reserved"]}}
    )
    acc_pipe = await db.products.aggregate(
        [{"$match": {"tenant_id": tenant_id}},
         {"$group": {"_id": None, "qty": {"$sum": "$quantity_on_hand"}}}]
    ).to_list(1)
    accessories_qty = acc_pipe[0]["qty"] if acc_pipe else 0
    customers = await db.customers.count_documents({"tenant_id": tenant_id})

    tabs.append(
        (
            "Summary",
            [
                ["UchPOS Export"],
                ["Generated", now_iso()],
                [],
                ["Completed sales", sales_total],
                ["Gross revenue", round(float(gross), 2)],
                ["Devices in stock", devices_in_stock],
                ["Accessories on hand", accessories_qty],
                ["Customers", customers],
            ],
        )
    )

    unit_headers = [
        "brand", "model", "storage", "ram", "color", "imei_1", "imei_2", "serial_number",
        "condition", "battery_health_pct", "carrier_lock_status", "cost_price",
        "selling_price", "warranty_months", "branch_id", "status",
    ]
    if not include_costs:
        unit_headers.remove("cost_price")
    unit_rows: list[list[Any]] = [unit_headers]
    async for unit in db.serialized_units.find({"tenant_id": tenant_id}).sort("created_at", 1):
        unit_rows.append([_cell(unit.get(h, "")) for h in unit_headers])
    tabs.append(("Serialized Units", unit_rows))

    product_headers = [
        "sku", "barcode", "name", "category", "compatible_models", "cost_price",
        "selling_price", "quantity_on_hand", "reorder_level", "branch_id",
    ]
    if not include_costs:
        product_headers.remove("cost_price")
    product_rows: list[list[Any]] = [product_headers]
    async for product in db.products.find({"tenant_id": tenant_id}).sort("sku", 1):
        row = dict(product)
        row["compatible_models"] = ", ".join(str(m) for m in (product.get("compatible_models") or []))
        product_rows.append([_cell(row.get(h, "")) for h in product_headers])
    tabs.append(("Accessories", product_rows))

    payment_rows: list[list[Any]] = [["receipt_no", "created_at", "method", "amount"]]
    cursor = db.sales.find({"tenant_id": tenant_id, "status": "completed"}).sort("created_at", -1).limit(5000)
    async for sale in cursor:
        for payment in sale.get("payments") or []:
            payment_rows.append(
                [sale.get("receipt_no", ""), sale.get("created_at", ""),
                 payment.get("method", ""), _cell(payment.get("amount", 0))]
            )
    tabs.append(("Payments", payment_rows))

    return tabs


@router.get("/google-sheets/status")
async def google_sheets_status(user: dict[str, Any] = Depends(current_user)) -> dict:
    db = get_db()
    tenant_id = await resolve_tenant_id(db, user)
    configured = _is_configured()
    token = await _load_token(db, tenant_id) if configured else None
    doc = await db.settings.find_one({"tenant_id": tenant_id, "branch_id": "MAIN"})
    linked = (doc or {}).get("google_sheet_id") or ""
    if not configured:
        return {
            "configured": False,
            "authorized": False,
            "linked_sheet_id": "",
            "message": "Google Sheets is not configured on this server. "
            "Set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and GOOGLE_REDIRECT_URI in backend/.env.",
        }
    if not token:
        return {
            "configured": True,
            "authorized": False,
            "linked_sheet_id": linked,
            "message": "Google account not connected yet.",
        }
    return {
        "configured": True,
        "authorized": True,
        "linked_sheet_id": linked,
        "message": "Connected.",
    }


@router.get("/google-sheets/authorize")
async def google_sheets_authorize(
    user: dict[str, Any] = Depends(require_roles("store_manager", "owner_admin")),
) -> dict:
    if not _is_configured():
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Google Sheets is not configured on this server (check backend .env).",
        )
    try:
        from google_auth_oauthlib.flow import Flow
    except ImportError:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Google Sheets support is not installed on this server",
        )
    # The callback is unauthenticated, so the tenant that started the flow has to
    # travel with the state token or one store could authorize into another's account.
    tenant_id = await resolve_tenant_id(get_db(), user)
    state = uuid.uuid4().hex
    _oauth_states[state] = (tenant_id, time.time())
    now = time.time()
    for key in [k for k, (_, ts) in _oauth_states.items() if now - ts > 600]:
        _oauth_states.pop(key, None)
    flow = Flow.from_client_config(
        _client_config(), scopes=SCOPES, redirect_uri=get_settings().google_redirect_uri
    )
    auth_url, _ = flow.authorization_url(
        access_type="offline", include_granted_scopes="true", prompt="consent", state=state
    )
    return {"auth_url": auth_url}


@router.get("/google-sheets/oauth-callback", response_class=HTMLResponse)
async def google_sheets_oauth_callback(
    code: str = Query(...), state: str = Query(default="")
) -> HTMLResponse:
    body = "<h3>Authorization failed</h3><p>You can close this window.</p>"
    try:
        pending = _oauth_states.pop(state, None) if state else None
        if pending is None:
            raise ValueError("Unknown OAuth state")
        from google_auth_oauthlib.flow import Flow

        flow = Flow.from_client_config(
            _client_config(), scopes=SCOPES, redirect_uri=get_settings().google_redirect_uri
        )
        flow.fetch_token(code=code)
        creds = flow.credentials
        if not creds.refresh_token:
            raise ValueError("No refresh token granted; re-authorize with consent")
        await _save_token(get_db(), pending[0], json.loads(creds.to_json()))
        body = (
            "<h3>Google Sheets connected</h3>"
            "<p>UchPOS can now export to and import from Google Sheets. "
            "You can close this window.</p>"
        )
    except Exception as exc:  # noqa: BLE001
        logger.exception("Google OAuth callback failed")
        # Google's error text can echo query values, so it must not reach the page as markup.
        body = (
            "<h3>Authorization failed</h3>"
            f"<p>{escape(str(exc))}</p>"
            "<p>You can close this window.</p>"
        )
    return HTMLResponse(
        f"<html><body style='font-family:sans-serif;padding:2rem'>{body}</body></html>"
    )


@router.post("/google-sheets/export")
async def google_sheets_export(
    body: GSheetsRequest | None = None,
    user: dict[str, Any] = Depends(require_roles("store_manager", "owner_admin")),
) -> dict:
    db = get_db()
    tenant_id = await resolve_tenant_id(db, user)
    service = await _sheets_service(db, tenant_id)
    tabs = await _build_export_tabs(db, user, tenant_id)

    try:
        sheet_id = (body.sheet_id if body else None)
        if sheet_id:
            try:
                service.spreadsheets().get(
                    spreadsheetId=sheet_id, fields="spreadsheetId"
                ).execute()
            except Exception:  # noqa: BLE001 - deleted or inaccessible sheet
                sheet_id = None
        if not sheet_id:
            try:
                sheet_id = await _linked_sheet_id(db, tenant_id, None)
                service.spreadsheets().get(
                    spreadsheetId=sheet_id, fields="spreadsheetId"
                ).execute()
            except HTTPException:
                created = (
                    service.spreadsheets()
                    .create(body={"properties": {"title": "UchPOS Data"}})
                    .execute()
                )
                sheet_id = created["spreadsheetId"]

        meta = (
            service.spreadsheets()
            .get(spreadsheetId=sheet_id, fields="sheets.properties.title")
            .execute()
        )
        existing_titles = {s["properties"]["title"] for s in meta.get("sheets", [])}
        missing = [t for t, _ in tabs if t not in existing_titles]
        if missing:
            service.spreadsheets().batchUpdate(
                spreadsheetId=sheet_id,
                body={"requests": [{"addSheet": {"properties": {"title": t}}} for t in missing]},
            ).execute()

        service.spreadsheets().values().batchClear(
            spreadsheetId=sheet_id, body={"ranges": [f"'{t}'!A1:Z" for t, _ in tabs]}
        ).execute()
        service.spreadsheets().values().batchUpdate(
            spreadsheetId=sheet_id,
            body={
                "valueInputOption": "RAW",
                "data": [
                    {"range": f"'{t}'!A1:Z", "majorDimension": "ROWS", "values": rows}
                    for t, rows in tabs
                ],
            },
        ).execute()
        return {"spreadsheet_id": sheet_id, "tabs": [t for t, _ in tabs]}
    except HTTPException:
        raise
    except Exception:  # noqa: BLE001
        logger.exception("Google Sheets export failed")
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Google Sheets export failed",
        )


@router.post("/google-sheets/import")
async def google_sheets_import(
    body: GSheetsRequest | None = None,
    user: dict[str, Any] = Depends(require_roles("store_manager", "owner_admin")),
) -> dict:
    db = get_db()
    tenant_id = await resolve_tenant_id(db, user)
    service = await _sheets_service(db, tenant_id)
    try:
        sheet_id = await _linked_sheet_id(db, tenant_id, body.sheet_id if body else None)
        meta = (
            service.spreadsheets()
            .get(spreadsheetId=sheet_id, fields="sheets.properties.title")
            .execute()
        )
        titles = [s["properties"]["title"] for s in meta.get("sheets", [])][:12]
        if not titles:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="The linked spreadsheet has no tabs to read.",
            )
        tabs: list[dict[str, Any]] = []
        for title in titles:
            result = (
                service.spreadsheets()
                .values()
                .get(
                    spreadsheetId=sheet_id,
                    range=f"'{title}'!A1:Z",
                    valueRenderOption="FORMATTED_VALUE",
                )
                .execute()
            )
            values = result.get("values") or []
            if not values:
                continue
            headers = [str(h).strip().lower() for h in values[0]]
            rows: list[list[str]] = []
            for raw in values[1:]:
                row = [""] * len(headers)
                for i, cell in enumerate(raw[: len(headers)]):
                    row[i] = "" if cell is None else str(cell).strip()
                if any(row):
                    rows.append(row)
            if rows:
                tabs.append({"name": title, "headers": headers, "rows": rows})
        if not tabs:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="None of the tabs in the linked sheet have rows under their header.",
            )
        return {"spreadsheet_id": sheet_id, "tabs": tabs}
    except HTTPException:
        raise
    except Exception:  # noqa: BLE001
        logger.exception("Google Sheets import failed")
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Google Sheets import failed",
        )


@router.post("/sheets/fetch")
async def sheets_fetch(
    body: SheetFetchRequest,
    user: dict[str, Any] = Depends(require_roles("store_manager", "owner_admin")),
) -> Response:
    """
    Server-side read of a link-shared spreadsheet, answered with the .xlsx bytes. Google's
    export endpoints send no CORS headers, so a browser cannot fetch one itself and the PWA
    has to come here. A workbook rather than one tab of text is the point: the client hands
    these bytes to the same parser an uploaded file takes, so a multi-tab sheet arrives with
    every tab and needs no extra round trip per sheet.
    """
    sheet_id = _google_sheet_id(body.url)
    if not sheet_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="That is not a Google Sheets link. Copy the address from the browser bar of "
            "the sheet — it looks like https://docs.google.com/spreadsheets/d/…",
        )
    not_shared = (
        "Google would not open that sheet. Make sure the Google Sheet is set to "
        "'Anyone with the link can view', then try again."
    )
    try:
        # trust_env=False: a malformed NO_PROXY/HTTP_PROXY on the host would otherwise turn
        # this into a 500, and a proxy has no business sitting between us and Google.
        async with httpx.AsyncClient(
            timeout=SHEET_FETCH_TIMEOUT, follow_redirects=True, trust_env=False
        ) as client:
            async with client.stream(
                "GET", f"https://{SHEET_FETCH_HOST}/spreadsheets/d/{sheet_id}/export?format=xlsx"
            ) as response:
                # A redirect that leaves Google would turn this endpoint into an open proxy.
                if not _is_google_host(urlparse(str(response.url)).hostname):
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail="That link leaves Google, so it cannot be read here.",
                    )
                if response.status_code in (401, 403):
                    raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=not_shared)
                if response.status_code == 404:
                    raise HTTPException(
                        status_code=status.HTTP_404_NOT_FOUND,
                        detail="There is no sheet at that address. Check the link points at a spreadsheet.",
                    )
                if response.status_code >= 300:
                    raise HTTPException(
                        status_code=status.HTTP_502_BAD_GATEWAY,
                        detail=f"Google answered {response.status_code} for that sheet.",
                    )
                declared = response.headers.get("content-length", "")
                if declared.isdigit() and int(declared) > SHEET_FETCH_MAX_BYTES:
                    raise HTTPException(
                        status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, detail=TOO_LARGE_DETAIL
                    )
                chunks: list[bytes] = []
                received = 0
                async for chunk in response.aiter_bytes():
                    received += len(chunk)
                    if received > SHEET_FETCH_MAX_BYTES:
                        raise HTTPException(
                            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, detail=TOO_LARGE_DETAIL
                        )
                    chunks.append(chunk)
    except httpx.HTTPError as exc:
        logger.warning("Google sheet fetch failed: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Could not reach Google right now. Check your connection and try again.",
        )
    workbook = b"".join(chunks)
    # A sheet Google will not hand over comes back as HTML, and an .xlsx is a zip: PK is the
    # only honest way to tell the two apart before the client tries to parse it.
    if not workbook.startswith(b"PK"):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=not_shared)
    return Response(content=workbook, media_type=XLSX_MEDIA_TYPE, headers={"cache-control": "no-store"})
