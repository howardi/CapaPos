import re

from fastapi import APIRouter, Depends, HTTPException, Query

from ..db import get_db
from ..security import current_user
from .billing import resolve_tenant_id

router = APIRouter(prefix="/api/inventory", tags=["inventory"])


@router.get("/lookup")
async def lookup(
    q: str = Query(min_length=1, max_length=64),
    user: dict = Depends(current_user),
) -> dict:
    db = get_db()
    tenant_id = await resolve_tenant_id(db, user)
    pattern = re.compile(re.escape(q.strip()), re.IGNORECASE)
    scoped = {"tenant_id": tenant_id}
    or_query = {**scoped, "$or": [
        {"sku": pattern},
        {"barcode": pattern},
        {"name": pattern},
        {"imei_1": pattern},
        {"imei_2": pattern},
        {"serial_number": pattern},
    ]}

    products = []
    cursor = db.products.find(or_query).limit(12)
    async for doc in cursor:
        doc.pop("_id", None)
        products.append(doc)

    units = []
    cursor = db.serialized_units.find(or_query).limit(12)
    async for doc in cursor:
        doc.pop("_id", None)
        units.append(doc)

    if user["role"] == "cashier":
        for doc in products + units:
            doc.pop("cost_price", None)
            doc.pop("profit", None)
            doc.pop("margin", None)

    return {"products": products, "serialized_units": units}
