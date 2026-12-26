import json
import logging
import time
import uuid
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.responses import HTMLResponse
from pydantic import BaseModel

from ..config import get_settings
from ..db import get_db
from ..plans import enforce_plan_flag, plan_allows, get_tenant
from ..security import current_tenant_id, current_user, now_iso, require_roles

logger = logging.getLogger("capapos.integrations")

router = APIRouter(prefix="/api/integrations", tags=["integrations"])

SCOPES = ["https://www.googleapis.com/auth/spreadsheets"]

# OAuth state registry: only used to validate the redirect round-trip. The OAuth
# token itself is stored in a private server-side collection (db.google_token),
# keyed by tenant_id — one store's Google account can never serve another — and
# is NEVER part of the synced settings doc that gets pulled to all clients.
_oauth_states: dict[str, str] = {}
_state_ts: dict[str, float] = {}


class GSheetsRequest(BaseModel):
    sheet_id: str | None = None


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
        {"_id": tenant_id, "tenant_id": tenant_id, "token": creds, "updated_at": now_iso()},
        upsert=True,
    )


async def _sheets_service(db, tenant_id: str):
    """Build an authorized Sheets service for this tenant, refreshing the stored token if needed."""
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
    except Exception as exc:  # noqa: BLE001
        logger.exception("Failed to build Sheets service")
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Google Sheets is unreachable: {exc}",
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
    doc = await db.settings.find_one({"tenant_id": tenant_id})
    sheet_id = (doc or {}).get("google_sheet_id") or ""
    if not sheet_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="No linked Google Sheet. Export once to create one, or set the Sheet ID in Settings.",
        )
    return sheet_id


async def _build_export_tabs(db, user: dict[str, Any], tenant_id: str) -> list[tuple[str, list[list[Any]]]]:
    include_costs = user["role"] != "cashier"
    tabs: list[tuple[str, list[list[Any]]]] = []

    sales_total = await db.sales.count_documents({"tenant_id": tenant_id, "status": "completed"})
    gross_pipe = await db.sales.aggregate(
        [
            {"$match": {"tenant_id": tenant_id, "status": "completed"}},
            {"$group": {"_id": None, "total": {"$sum": "$total"}}},
        ]
    ).to_list(1)
    gross = gross_pipe[0]["total"] if gross_pipe else 0
    devices_in_stock = await db.serialized_units.count_documents(
        {"tenant_id": tenant_id, "status": {"$in": ["in_stock", "reserved"]}}
    )
    acc_pipe = await db.products.aggregate(
        [{"$match": {"tenant_id": tenant_id}}, {"$group": {"_id": None, "qty": {"$sum": "$quantity_on_hand"}}}]
    ).to_list(1)
    accessories_qty = acc_pipe[0]["qty"] if acc_pipe else 0
    customers = await db.customers.count_documents({"tenant_id": tenant_id})

    tabs.append(
        (
            "Summary",
            [
                ["CapaPOS Export"],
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
async def google_sheets_status(
    user: dict[str, Any] = Depends(current_user),
    tenant_id: str = Depends(current_tenant_id),
) -> dict:
    db = get_db()
    configured = _is_configured()
    token = await _load_token(db, tenant_id) if configured else None
    doc = await db.settings.find_one({"tenant_id": tenant_id})
    linked = (doc or {}).get("google_sheet_id") or ""
    plan_allowed = plan_allows(await get_tenant(tenant_id), "allow_google_sheets")
    if not configured:
        return {
            "configured": False,
            "authorized": False,
            "plan_allowed": plan_allowed,
            "linked_sheet_id": "",
            "message": "Google Sheets is not configured on this server. "
            "Set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and GOOGLE_REDIRECT_URI in backend/.env.",
        }
    if not token:
        return {
            "configured": True,
            "authorized": False,
            "plan_allowed": plan_allowed,
            "linked_sheet_id": linked,
            "message": "Google account not connected yet.",
        }
    return {
        "configured": True,
        "authorized": True,
        "plan_allowed": plan_allowed,
        "linked_sheet_id": linked,
        "message": "Connected." if plan_allowed else "Connected, but Google Sheets is not included in your current plan.",
    }


@router.get("/google-sheets/authorize")
async def google_sheets_authorize(
    user: dict[str, Any] = Depends(require_roles("store_manager", "owner_admin")),
    tenant_id: str = Depends(current_tenant_id),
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
    state = uuid.uuid4().hex
    now = time.time()
    for key in [k for k, ts in _state_ts.items() if now - ts > 600]:
        _oauth_states.pop(key, None)
        _state_ts.pop(key, None)
    _oauth_states[state] = tenant_id
    _state_ts[state] = now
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
        tenant_id = _oauth_states.pop(state, None)
        _state_ts.pop(state, None)
        if not tenant_id:
            raise ValueError("Unknown or expired OAuth state")
        from google_auth_oauthlib.flow import Flow

        flow = Flow.from_client_config(
            _client_config(), scopes=SCOPES, redirect_uri=get_settings().google_redirect_uri
        )
        flow.fetch_token(code=code)
        creds = flow.credentials
        if not creds.refresh_token:
            raise ValueError("No refresh token granted; re-authorize with consent")
        await _save_token(get_db(), tenant_id, json.loads(creds.to_json()))
        body = (
            "<h3>Google Sheets connected</h3>"
            "<p>CapaPOS can now export to and import from Google Sheets. "
            "You can close this window.</p>"
        )
    except Exception as exc:  # noqa: BLE001
        logger.exception("Google OAuth callback failed")
        body = f"<h3>Authorization failed</h3><p>{exc}</p><p>You can close this window.</p>"
    return HTMLResponse(
        f"<html><body style='font-family:sans-serif;padding:2rem'>{body}</body></html>"
    )


@router.post("/google-sheets/export")
async def google_sheets_export(
    body: GSheetsRequest | None = None,
    user: dict[str, Any] = Depends(require_roles("store_manager", "owner_admin")),
    tenant_id: str = Depends(current_tenant_id),
) -> dict:
    db = get_db()
    await enforce_plan_flag(tenant_id, "allow_google_sheets", "Google Sheets sync")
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
                    .create(body={"properties": {"title": "CapaPOS Data"}})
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
    except Exception as exc:  # noqa: BLE001
        logger.exception("Google Sheets export failed")
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Google Sheets export failed: {exc}",
        )


@router.post("/google-sheets/import")
async def google_sheets_import(
    body: GSheetsRequest | None = None,
    user: dict[str, Any] = Depends(require_roles("store_manager", "owner_admin")),
    tenant_id: str = Depends(current_tenant_id),
) -> dict:
    db = get_db()
    await enforce_plan_flag(tenant_id, "allow_google_sheets", "Google Sheets sync")
    service = await _sheets_service(db, tenant_id)
    try:
        sheet_id = await _linked_sheet_id(db, tenant_id, (body.sheet_id if body else None))
        meta = (
            service.spreadsheets()
            .get(spreadsheetId=sheet_id, fields="sheets.properties.title")
            .execute()
        )
        titles = [s["properties"]["title"] for s in meta.get("sheets", [])]
        wanted = [t for t in ("Serialized Units", "Accessories") if t in titles]
        if not wanted:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="The linked sheet has no 'Serialized Units' or 'Accessories' tab.",
            )
        tabs: list[dict[str, Any]] = []
        for title in wanted:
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
            tabs.append({"name": title, "headers": headers, "rows": rows})
        return {"spreadsheet_id": sheet_id, "tabs": tabs}
    except HTTPException:
        raise
    except Exception as exc:  # noqa: BLE001
        logger.exception("Google Sheets import failed")
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Google Sheets import failed: {exc}",
        )
