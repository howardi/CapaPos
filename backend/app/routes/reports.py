from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query

from ..db import get_db
from ..security import current_user, now_iso
from .billing import resolve_tenant_id

router = APIRouter(prefix="/api/reports", tags=["reports"])


def _parse_ts(value: str, field: str) -> str:
    if not value:
        raise HTTPException(status_code=422, detail=f"'{field}' is required (ISO-8601 timestamp)")
    if len(value) < 10 or "T" not in value:
        raise HTTPException(status_code=422, detail=f"'{field}' must be an ISO-8601 timestamp")
    return value


@router.get("/summary")
async def summary(
    from_: str = Query(default="", alias="from"),
    to: str = Query(default=""),
    user: dict = Depends(current_user),
) -> dict[str, Any]:
    db = get_db()
    tenant_id = await resolve_tenant_id(db, user)
    from_ts = _parse_ts(from_, "from")
    to_ts = _parse_ts(to, "to") if to else now_iso()

    query = {
        "tenant_id": tenant_id,
        "created_at": {"$gte": from_ts, "$lte": to_ts},
        "status": {"$ne": "returned"},
    }
    cursor = db.sales.find(query)
    total_sales = 0
    total_items = 0
    gross_profit = 0.0
    by_payment: dict[str, float] = {}

    async for sale in cursor:
        total_sales += float(sale.get("total") or 0)
        for item in sale.get("items") or []:
            qty = int(item.get("qty") or 1)
            total_items += qty
            gross_profit += (float(item.get("unit_price") or 0) - float(item.get("cost_price") or 0)) * qty
        gross_profit -= float(sale.get("discount_amount") or 0)
        for payment in sale.get("payments") or []:
            method = payment.get("method") or "Other"
            by_payment[method] = by_payment.get(method, 0.0) + float(payment.get("amount") or 0)

    sale_count = await db.sales.count_documents(query)

    expense_total = 0.0
    async for expense in db.expenses.find(
        {
            "tenant_id": tenant_id,
            "date": {"$gte": from_ts, "$lte": to_ts},
            "deleted": {"$ne": True},
        }
    ):
        expense_total += float(expense.get("amount") or 0)

    # Repair parts COGS is tied to the ticket creation date (parts are pulled
    # from stock when added to a ticket); revenue counts payments actually
    # received inside the window, mirroring the Z-Report.
    repair_parts_cogs = 0.0
    repair_revenue = 0.0
    async for ticket in db.repair_tickets.find(
        {"tenant_id": tenant_id, "status": {"$ne": "cancelled"}}
    ):
        if from_ts <= (ticket.get("created_at") or "") <= to_ts:
            for part in ticket.get("parts_used") or []:
                repair_parts_cogs += float(part.get("unit_cost") or 0) * int(part.get("quantity") or 0)
        for payment in ticket.get("payments") or []:
            if from_ts <= (payment.get("created_at") or "") <= to_ts:
                repair_revenue += float(payment.get("amount") or 0)

    can_view_profit = user["role"] in ("owner_admin", "store_manager")
    true_gross = gross_profit - repair_parts_cogs
    return {
        "from": from_ts,
        "to": to_ts,
        "sale_count": sale_count,
        "total_items": total_items,
        "total_sales": total_sales,
        "gross_profit": gross_profit if can_view_profit else None,
        "payments_by_method": by_payment,
        "repair_revenue": round(repair_revenue, 2) if can_view_profit else None,
        "repair_parts_cogs": round(repair_parts_cogs, 2) if can_view_profit else None,
        "total_expenses": round(expense_total, 2) if can_view_profit else None,
        "true_gross_profit": round(true_gross, 2) if can_view_profit else None,
        "true_net_profit": round(true_gross - expense_total, 2) if can_view_profit else None,
    }
