import re

from fastapi import APIRouter, Depends, HTTPException, Query

from ..db import get_db
from ..security import current_tenant_id, current_user

router = APIRouter(prefix="/api/inventory", tags=["inventory"])


@router.get("/lookup")
async def lookup(
    q: str = Query(min_length=1, max_length=64),
    user: dict = Depends(current_user),
    tenant_id: str = Depends(current_tenant_id),
) -> dict:
    db = get_db()
    pattern = re.compile(re.escape(q.strip()), re.IGNORECASE)
    or_query = {"$or": [
        {"sku": pattern},
        {"barcode": pattern},
        {"name": pattern},
        {"imei_1": pattern},
        {"imei_2": pattern},
        {"serial_number": pattern},
    ]}

    products = []
    cursor = db.products.find({"$and": [{"tenant_id": tenant_id}, or_query]}).limit(12)
    async for doc in cursor:
        doc.pop("_id", None)
        products.append(doc)

    units = []
    cursor = db.serialized_units.find({"$and": [{"tenant_id": tenant_id}, or_query]}).limit(12)
    async for doc in cursor:
        doc.pop("_id", None)
        units.append(doc)

    return {"products": products, "serialized_units": units}
