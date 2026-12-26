from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query

from ..db import get_db
from ..security import current_tenant_id, current_user, now_iso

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
    tenant_id: str = Depends(current_tenant_id),
) -> dict[str, Any]:
    db = get_db()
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

    can_view_profit = user["role"] in ("owner_admin", "store_manager")
    return {
        "from": from_ts,
        "to": to_ts,
        "sale_count": sale_count,
        "total_items": total_items,
        "total_sales": total_sales,
        "gross_profit": gross_profit if can_view_profit else None,
        "payments_by_method": by_payment,
    }
