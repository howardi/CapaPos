"""End-to-end smoke test for the CapaPOS sync API.

Runs against the FastAPI app in-process (ASGI transport) with a real MongoDB.
Usage: python scripts/smoke_test.py
"""

import asyncio
import sys
import uuid
from datetime import datetime, timedelta, timezone

import httpx

sys.path.insert(0, ".")

from app.db import connect, disconnect, get_db  # noqa: E402
from app.seed import seed  # noqa: E402
from app.main import app  # noqa: E402

PASS = 0
FAIL = 0


def check(name: str, condition: bool, detail: str = "") -> None:
    global PASS, FAIL
    if condition:
        PASS += 1
        print(f"  PASS  {name}")
    else:
        FAIL += 1
        print(f"  FAIL  {name}  {detail}")


def ts(offset_seconds: float = 0) -> str:
    return (datetime.now(timezone.utc) + timedelta(seconds=offset_seconds)).isoformat(
        timespec="milliseconds"
    ).replace("+00:00", "Z")


async def main() -> None:
    await seed()
    await connect()  # seed() disconnects when it finishes

    db = get_db()
    for collection in ("events", "products", "serialized_units", "sales", "customers", "stock_ledger"):
        await db[collection].delete_many({})
    await db.users.delete_many({"username": {"$ne": "admin"}})  # clean up from previous runs

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        # ---------- health ----------
        r = await client.get("/api/health")
        check("health returns ok", r.status_code == 200 and r.json()["database"] == "connected", str(r.text))

        # ---------- auth ----------
        r = await client.post("/api/auth/login", json={"username": "admin", "password": "ChangeMe123!", "store_slug": "main"})
        check("admin login", r.status_code == 200, str(r.text))
        body = r.json()
        token = body["access_token"]
        tenant_id = body["tenant_id"]
        check("login returns tenant id", bool(tenant_id))
        check(
            "login returns offline users with pin hashes",
            any(u["username"] == "admin" and u["pin_hash"] for u in body["offline_users"]),
        )
        check("login returns settings", body.get("settings") is not None)
        admin_headers = {"Authorization": f"Bearer {token}"}

        r = await client.post("/api/auth/login", json={"username": "admin", "password": "wrong"})
        check("bad password rejected", r.status_code == 401)

        r = await client.post(
            "/api/auth/users",
            json={"username": "cash1", "display_name": "Cash One", "role": "cashier", "password": "cashpass1", "pin": "4321"},
            headers=admin_headers,
        )
        check("create cashier", r.status_code == 201, str(r.text))
        r = await client.post("/api/auth/login", json={"username": "cash1", "password": "cashpass1", "store_slug": "main"})
        cashier_headers = {"Authorization": f"Bearer {r.json()['access_token']}"}

        r = await client.post("/api/auth/verify-pin", json={"pin": "1234"}, headers=admin_headers)
        check("verify own PIN", r.status_code == 200 and r.json()["valid"] is True)
        r = await client.post("/api/auth/verify-pin", json={"pin": "0000"}, headers=admin_headers)
        check("wrong PIN rejected", r.status_code == 401)

        r = await client.post("/api/auth/users", json={"username": "x", "display_name": "X", "role": "cashier", "password": "cashpass1", "pin": "12"}, headers=cashier_headers)
        check("cashier cannot create users", r.status_code == 403)

        # ---------- push: intake ----------
        product_id = str(uuid.uuid4())
        unit_id = str(uuid.uuid4())
        product = {
            "id": product_id, "sku": "CHG-20W", "barcode": "8801234567890", "name": "20W USB-C Charger",
            "category": "Chargers", "compatible_models": ["iPhone 15 Pro"], "cost_price": 5000,
            "selling_price": 8500, "quantity_on_hand": 10, "reorder_level": 3, "branch_id": "MAIN",
            "created_at": ts(-300), "updated_at": ts(-300),
        }
        unit = {
            "id": unit_id, "imei_1": "356789012345678", "imei_2": "356789012345679", "serial_number": "SN-ABC-1",
            "brand": "Apple", "model": "iPhone 15 Pro", "storage": "256GB", "ram": "8GB", "color": "Titanium",
            "condition": "Brand New", "battery_health_pct": 98, "carrier_lock_status": "Unlocked",
            "cost_price": 800000, "selling_price": 950000, "warranty_months": 12, "status": "in_stock",
            "branch_id": "MAIN", "created_at": ts(-300), "updated_at": ts(-300),
        }
        events = [
            {"client_event_id": "e-product-1", "tenant_id": tenant_id, "entity_type": "product", "action": "create", "payload": product, "created_at": ts(-300)},
            {"client_event_id": "e-unit-1", "tenant_id": tenant_id, "entity_type": "serialized_unit", "action": "create", "payload": unit, "created_at": ts(-300)},
        ]
        r = await client.post("/api/sync/push", json={"events": events}, headers=admin_headers)
        check("intake push applied", r.status_code == 200 and all(x["status"] == "applied" for x in r.json()["results"]), str(r.text))

        # duplicate push → idempotent
        r = await client.post("/api/sync/push", json={"events": events}, headers=admin_headers)
        check("replayed intake is duplicate (idempotent)", all(x["status"] == "duplicate" for x in r.json()["results"]), str(r.text))

        # ---------- sale ----------
        sale = {
            "id": str(uuid.uuid4()), "receipt_no": "RCP-TEST-0001",
            "items": [
                {"type": "serialized", "entity_id": unit_id, "name": "Apple iPhone 15 Pro", "serial_or_sku": "356789012345678",
                 "qty": 1, "unit_price": 950000, "cost_price": 800000, "warranty_months": 12},
                {"type": "accessory", "entity_id": product_id, "name": "20W USB-C Charger", "serial_or_sku": "CHG-20W",
                 "qty": 2, "unit_price": 8500, "cost_price": 5000},
            ],
            "subtotal": 967000, "discount_type": "none", "discount_value": 0, "discount_amount": 0, "total": 967000,
            "payments": [{"method": "Cash", "amount": 967000}],
            "sold_by": "admin", "sold_by_name": "Owner Admin", "branch_id": "MAIN",
            "status": "completed", "created_at": ts(-100), "updated_at": ts(-100),
        }
        ledger = [
            {"id": str(uuid.uuid4()), "product_id": product_id, "change": -2, "reason": "sale",
             "reference": "RCP-TEST-0001", "sale_id": sale["id"], "branch_id": "MAIN", "created_at": ts(-100)},
        ]
        sale_event = {"client_event_id": "e-sale-1", "tenant_id": tenant_id, "entity_type": "sale", "action": "create",
                      "payload": {"sale": sale, "ledger_entries": ledger}, "created_at": ts(-100)}
        r = await client.post("/api/sync/push", json={"events": [sale_event]}, headers=admin_headers)
        check("sale push applied", r.json()["results"][0]["status"] == "applied", str(r.text))

        unit_doc = await db.serialized_units.find_one({"_id": unit_id})
        check("unit marked sold with sale link", unit_doc["status"] == "sold" and unit_doc["sale_id"] == sale["id"])
        product_doc = await db.products.find_one({"_id": product_id})
        check("accessory qty decremented via delta", product_doc["quantity_on_hand"] == 8, str(product_doc))

        # ---------- double-sell conflict (earlier timestamp wins) ----------
        sale2 = {**sale, "id": str(uuid.uuid4()), "receipt_no": "RCP-TEST-0002", "created_at": ts(-50), "updated_at": ts(-50)}
        sale2_event = {"client_event_id": "e-sale-2", "tenant_id": tenant_id, "entity_type": "sale", "action": "create",
                       "payload": {"sale": sale2, "ledger_entries": []}, "created_at": ts(-50)}
        r = await client.post("/api/sync/push", json={"events": [sale2_event]}, headers=admin_headers)
        check("second sale of same IMEI conflicts", r.json()["results"][0]["status"] == "conflict", str(r.text))
        check("conflict explains reason", "not in stock" in r.json()["results"][0]["message"])

        # re-push conflict → still conflict (never silently dropped)
        r = await client.post("/api/sync/push", json={"events": [sale2_event]}, headers=admin_headers)
        check("conflict re-push stays conflict", r.json()["results"][0]["status"] == "conflict")

        # ---------- insufficient accessory stock ----------
        sale3 = {**sale, "id": str(uuid.uuid4()), "receipt_no": "RCP-TEST-0003",
                 "items": [{"type": "accessory", "entity_id": product_id, "name": "20W USB-C Charger", "serial_or_sku": "CHG-20W",
                            "qty": 99, "unit_price": 8500, "cost_price": 5000}],
                 "subtotal": 841500, "total": 841500,
                 "payments": [{"method": "Cash", "amount": 841500}],
                 "created_at": ts(-40), "updated_at": ts(-40)}
        sale3_event = {"client_event_id": "e-sale-3", "tenant_id": tenant_id, "entity_type": "sale", "action": "create",
                       "payload": {"sale": sale3, "ledger_entries": []}, "created_at": ts(-40)}
        r = await client.post("/api/sync/push", json={"events": [sale3_event]}, headers=admin_headers)
        check("oversell blocked (insufficient stock)", r.json()["results"][0]["status"] == "conflict", str(r.text))

        # ---------- stale write conflict ----------
        stale_unit = {**unit, "status": "damaged", "updated_at": ts(-9999)}
        stale_event = {"client_event_id": "e-unit-stale", "tenant_id": tenant_id, "entity_type": "serialized_unit", "action": "update",
                       "payload": stale_unit, "created_at": ts(-20)}
        r = await client.post("/api/sync/push", json={"events": [stale_event]}, headers=admin_headers)
        check("stale write rejected", r.json()["results"][0]["status"] == "conflict", str(r.text))

        # ---------- negative adjustment blocked ----------
        adjust_event = {"client_event_id": "e-ledger-neg", "tenant_id": tenant_id, "entity_type": "stock_ledger", "action": "adjust",
                        "payload": {"id": str(uuid.uuid4()), "product_id": product_id, "change": -99, "reason": "adjustment",
                                    "branch_id": "MAIN", "created_at": ts(-10)}, "created_at": ts(-10)}
        r = await client.post("/api/sync/push", json={"events": [adjust_event]}, headers=admin_headers)
        check("negative adjustment blocked", r.json()["results"][0]["status"] == "conflict", str(r.text))

        # ---------- cashier RBAC gate ----------
        cashier_sale = {"client_event_id": "e-cash-prod", "tenant_id": tenant_id, "entity_type": "product", "action": "create",
                        "payload": {**product, "id": str(uuid.uuid4()), "sku": "CHG-X", "updated_at": ts(-5)}, "created_at": ts(-5)}
        r = await client.post("/api/sync/push", json={"events": [cashier_sale]}, headers=cashier_headers)
        check("cashier cannot push stock changes", r.json()["results"][0]["status"] == "conflict", str(r.text))

        # cashier sale of available accessory is allowed
        cashier_sale2 = {"client_event_id": "e-cash-sale", "tenant_id": tenant_id, "entity_type": "sale", "action": "create",
                         "payload": {"sale": {**sale3, "id": str(uuid.uuid4()), "receipt_no": "RCP-TEST-0004",
                                             "items": [{"type": "accessory", "entity_id": product_id, "name": "20W USB-C Charger",
                                                        "serial_or_sku": "CHG-20W", "qty": 1, "unit_price": 8500, "cost_price": 5000}],
                                             "subtotal": 8500, "total": 8500, "payments": [{"method": "Cash", "amount": 8500}],
                                             "created_at": ts(-3), "updated_at": ts(-3)},
                                  "ledger_entries": []}, "created_at": ts(-3)}
        r = await client.post("/api/sync/push", json={"events": [cashier_sale2]}, headers=cashier_headers)
        check("cashier can push sales", r.json()["results"][0]["status"] == "applied", str(r.text))

        # ---------- return ----------
        return_payload = {
            "sale": {**sale, "status": "returned", "returned_items": [{"entity_id": product_id, "type": "accessory",
                       "name": "20W USB-C Charger", "serial_or_sku": "CHG-20W", "qty": 2, "refund_amount": 17000,
                       "restocked": True}], "returned_at": ts(-1), "returned_by": "admin", "updated_at": ts(-1)},
            "restock_units": [],
            "ledger_entries": [{"id": str(uuid.uuid4()), "product_id": product_id, "change": 2, "reason": "return",
                                "reference": "RCP-TEST-0001", "sale_id": sale["id"], "branch_id": "MAIN", "created_at": ts(-1)}],
        }
        ret_event = {"client_event_id": "e-return-1", "tenant_id": tenant_id, "entity_type": "sale", "action": "update",
                     "payload": return_payload, "created_at": ts(-1)}
        r = await client.post("/api/sync/push", json={"events": [ret_event]}, headers=admin_headers)
        check("return applied", r.json()["results"][0]["status"] == "applied", str(r.text))
        product_doc = await db.products.find_one({"_id": product_id})
        # 10 - 2 (admin sale) - 1 (cashier sale) + 2 (return) = 9
        check("return restocked qty via delta", product_doc["quantity_on_hand"] == 9, str(product_doc))
        sale_doc = await db.sales.find_one({"_id": sale["id"]})
        check("sale marked returned", sale_doc["status"] == "returned")

        # ---------- pull ----------
        r = await client.get("/api/sync/pull?since=", headers=admin_headers)
        body = r.json()
        check("pull returns all collections", all(k in body for k in ("products", "serialized_units", "sales", "customers", "stock_ledger", "users", "settings")))
        check("pull returns the synced product", any(p["id"] == product_id for p in body["products"]))
        check("pull returns the synced unit", any(u["id"] == unit_id for u in body["serialized_units"]))

        r = await client.get(f"/api/sync/pull?since={body['server_time']}", headers=admin_headers)
        check("incremental pull since last sync is empty", all(not v for v in r.json().values() if isinstance(v, list)), str(r.text))

        r = await client.get("/api/sync/pull?since=garbage", headers=admin_headers)
        check("pull rejects invalid since", r.status_code == 422)

        # ---------- lookup ----------
        r = await client.get("/api/inventory/lookup?q=356789012345678", headers=admin_headers)
        check("lookup finds unit by IMEI", any(u["imei_1"] == "356789012345678" for u in r.json()["serialized_units"]))
        r = await client.get("/api/inventory/lookup?q=8801234567890", headers=admin_headers)
        check("lookup finds product by barcode", any(p["barcode"] == "8801234567890" for p in r.json()["products"]))

        # ---------- reports ----------
        day_start = (datetime.now(timezone.utc) - timedelta(days=1)).isoformat(timespec="milliseconds").replace("+00:00", "Z")
        r = await client.get(f"/api/reports/summary?from={day_start}", headers=admin_headers)
        # Admin sale was returned → excluded; only the cashier sale remains.
        check("summary returns totals", r.status_code == 200 and r.json()["sale_count"] == 1, str(r.text))
        check("summary has payment breakdown", "Cash" in r.json()["payments_by_method"])
        r = await client.get(f"/api/reports/summary?from={day_start}", headers=cashier_headers)
        check("cashier summary hides gross profit", r.json()["gross_profit"] is None)

        # ---------- unauthorized ----------
        r = await client.get("/api/sync/pull?since=")
        check("sync requires auth", r.status_code == 401)

        # ---------- cleanup: leave the dev database pristine ----------
        for collection in ("events", "products", "serialized_units", "sales", "customers", "stock_ledger"):
            await db[collection].delete_many({})
        await db.users.delete_many({"username": {"$ne": "admin"}})

    await disconnect()
    print(f"\n{PASS} passed, {FAIL} failed")
    sys.exit(1 if FAIL else 0)


if __name__ == "__main__":
    asyncio.run(main())
