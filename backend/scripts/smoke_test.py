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
    for collection in (
        "events", "products", "serialized_units", "sales", "customers", "stock_ledger",
        "credit_accounts", "credit_payments", "audit_logs",
    ):
        await db[collection].delete_many({})
    await db.users.delete_many({"username": {"$ne": "admin"}})  # clean up from previous runs

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        # ---------- health ----------
        r = await client.get("/api/health")
        check("health returns ok", r.status_code == 200 and r.json()["database"] == "connected", str(r.text))

        # ---------- auth ----------
        r = await client.post("/api/auth/login", json={"username": "admin", "password": "ChangeMe123!"})
        check("admin login", r.status_code == 200, str(r.text))
        body = r.json()
        token = body["access_token"]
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
        r = await client.post("/api/auth/login", json={"username": "cash1", "password": "cashpass1"})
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
            {"client_event_id": "e-product-1", "entity_type": "product", "action": "create", "payload": product, "created_at": ts(-300)},
            {"client_event_id": "e-unit-1", "entity_type": "serialized_unit", "action": "create", "payload": unit, "created_at": ts(-300)},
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
        sale_event = {"client_event_id": "e-sale-1", "entity_type": "sale", "action": "create",
                      "payload": {"sale": sale, "ledger_entries": ledger}, "created_at": ts(-100)}
        r = await client.post("/api/sync/push", json={"events": [sale_event]}, headers=admin_headers)
        check("sale push applied", r.json()["results"][0]["status"] == "applied", str(r.text))

        unit_doc = await db.serialized_units.find_one({"_id": unit_id})
        check("unit marked sold with sale link", unit_doc["status"] == "sold" and unit_doc["sale_id"] == sale["id"])
        product_doc = await db.products.find_one({"_id": product_id})
        check("accessory qty decremented via delta", product_doc["quantity_on_hand"] == 8, str(product_doc))

        # ---------- double-sell conflict (earlier timestamp wins) ----------
        sale2 = {**sale, "id": str(uuid.uuid4()), "receipt_no": "RCP-TEST-0002", "created_at": ts(-50), "updated_at": ts(-50)}
        sale2_event = {"client_event_id": "e-sale-2", "entity_type": "sale", "action": "create",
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
        sale3_event = {"client_event_id": "e-sale-3", "entity_type": "sale", "action": "create",
                       "payload": {"sale": sale3, "ledger_entries": []}, "created_at": ts(-40)}
        r = await client.post("/api/sync/push", json={"events": [sale3_event]}, headers=admin_headers)
        check("oversell blocked (insufficient stock)", r.json()["results"][0]["status"] == "conflict", str(r.text))

        # ---------- stale write conflict ----------
        stale_unit = {**unit, "status": "damaged", "updated_at": ts(-9999)}
        stale_event = {"client_event_id": "e-unit-stale", "entity_type": "serialized_unit", "action": "update",
                       "payload": stale_unit, "created_at": ts(-20)}
        r = await client.post("/api/sync/push", json={"events": [stale_event]}, headers=admin_headers)
        check("stale write rejected", r.json()["results"][0]["status"] == "conflict", str(r.text))

        # ---------- negative adjustment blocked ----------
        adjust_event = {"client_event_id": "e-ledger-neg", "entity_type": "stock_ledger", "action": "adjust",
                        "payload": {"id": str(uuid.uuid4()), "product_id": product_id, "change": -99, "reason": "adjustment",
                                    "branch_id": "MAIN", "created_at": ts(-10)}, "created_at": ts(-10)}
        r = await client.post("/api/sync/push", json={"events": [adjust_event]}, headers=admin_headers)
        check("negative adjustment blocked", r.json()["results"][0]["status"] == "conflict", str(r.text))

        # ---------- cashier RBAC gate ----------
        cashier_sale = {"client_event_id": "e-cash-prod", "entity_type": "product", "action": "create",
                        "payload": {**product, "id": str(uuid.uuid4()), "sku": "CHG-X", "updated_at": ts(-5)}, "created_at": ts(-5)}
        r = await client.post("/api/sync/push", json={"events": [cashier_sale]}, headers=cashier_headers)
        check("cashier cannot push stock changes", r.json()["results"][0]["status"] == "conflict", str(r.text))

        # cashier sale of available accessory is allowed
        cashier_sale2 = {"client_event_id": "e-cash-sale", "entity_type": "sale", "action": "create",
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
        ret_event = {"client_event_id": "e-return-1", "entity_type": "sale", "action": "update",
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

        # ---------- phase 3: credit sale with embedded account ----------
        unit2_id = str(uuid.uuid4())
        unit2 = {
            "id": unit2_id, "imei_1": "999999999999902", "serial_number": "SN-P3-2",
            "brand": "Samsung", "model": "Galaxy S24", "storage": "256GB", "color": "Black",
            "condition": "Brand New", "battery_health_pct": 100, "carrier_lock_status": "Unlocked",
            "cost_price": 600000, "selling_price": 750000, "warranty_months": 12, "status": "in_stock",
            "branch_id": "MAIN", "created_at": ts(-300), "updated_at": ts(-300),
        }
        intake2 = {"client_event_id": "e-unit-p3", "entity_type": "serialized_unit", "action": "create",
                   "payload": unit2, "created_at": ts(-300)}
        r = await client.post("/api/sync/push", json={"events": [intake2]}, headers=admin_headers)
        check("p3 intake applied", r.json()["results"][0]["status"] == "applied", str(r.text))

        credit_sale = {
            "id": str(uuid.uuid4()), "receipt_no": "RCP-P3-CREDIT",
            "items": [{"type": "serialized", "entity_id": unit2_id, "name": "Samsung Galaxy S24",
                       "serial_or_sku": "999999999999902", "qty": 1, "unit_price": 750000,
                       "cost_price": 1, "warranty_months": 12}],
            "subtotal": 750000, "discount_type": "none", "discount_value": 0, "discount_amount": 0,
            "total": 750000, "payments": [{"method": "Cash", "amount": 250000}],
            "customer_id": str(uuid.uuid4()), "customer_name": "Credit Customer", "sold_by": "admin",
            "sold_by_name": "Owner Admin", "branch_id": "MAIN", "status": "completed",
            "credit_account_id": str(uuid.uuid4()),
            "created_at": ts(-95), "updated_at": ts(-95),
        }
        credit_account = {
            "id": credit_sale["credit_account_id"], "sale_id": credit_sale["id"],
            "customer_id": credit_sale["customer_id"], "customer_name": "Credit Customer",
            "customer_phone": "08012345678", "total_amount": 750000, "down_payment_amount": 250000,
            "waived_amount": 0, "remaining_balance": 500000, "installment_plan": "Monthly",
            "due_date": ts(30 * 24 * 3600), "payment_status": "partial",
            "created_by": "admin", "created_by_name": "Owner Admin", "branch_id": "MAIN",
            "created_at": ts(-95), "updated_at": ts(-95),
        }
        credit_sale_event = {"client_event_id": "e-sale-credit", "entity_type": "sale", "action": "create",
                             "payload": {"sale": credit_sale, "ledger_entries": [],
                                         "credit_account": credit_account}, "created_at": ts(-95)}
        r = await client.post("/api/sync/push", json={"events": [credit_sale_event]}, headers=admin_headers)
        check("credit sale applied", r.json()["results"][0]["status"] == "applied", str(r.text))

        account_doc = await db.credit_accounts.find_one({"_id": credit_account["id"]})
        check("credit account created from sale payload", account_doc is not None, str(account_doc))
        check("credit remaining recomputed server-side",
              account_doc["remaining_balance"] == 500000 and account_doc["payment_status"] == "partial",
              str(account_doc))

        sale_doc2 = await db.sales.find_one({"_id": credit_sale["id"]})
        item_doc = sale_doc2["items"][0]
        check("server overrides spoofed cost_price", item_doc["cost_price"] == 600000, str(item_doc))

        # ---------- phase 3: credit payments are append-only with server recompute ----------
        payment = {"id": str(uuid.uuid4()), "account_id": credit_account["id"], "amount": 100000,
                   "method": "Cash", "received_by": "cash1", "received_by_name": "Cash One",
                   "branch_id": "MAIN", "created_at": ts(-90)}
        pay_event = {"client_event_id": "e-credit-pay-1", "entity_type": "credit_payment", "action": "create",
                     "payload": payment, "created_at": ts(-90)}
        r = await client.post("/api/sync/push", json={"events": [pay_event]}, headers=cashier_headers)
        check("cashier can record credit payments", r.json()["results"][0]["status"] == "applied", str(r.text))
        account_doc = await db.credit_accounts.find_one({"_id": credit_account["id"]})
        check("payment recomputes remaining", account_doc["remaining_balance"] == 400000, str(account_doc))

        payment2 = {**payment, "id": str(uuid.uuid4()), "amount": 400000, "created_at": ts(-89)}
        pay_event2 = {"client_event_id": "e-credit-pay-2", "entity_type": "credit_payment", "action": "create",
                      "payload": payment2, "created_at": ts(-89)}
        r = await client.post("/api/sync/push", json={"events": [pay_event2]}, headers=cashier_headers)
        check("full payoff marks paid_off", r.json()["results"][0]["status"] == "applied")
        account_doc = await db.credit_accounts.find_one({"_id": credit_account["id"]})
        check("account paid off at zero", account_doc["remaining_balance"] == 0 and account_doc["payment_status"] == "paid_off",
              str(account_doc))

        # ---------- phase 3: cashier cannot change credit terms; manager waiver recomputes ----------
        terms_event = {"client_event_id": "e-credit-terms-cash", "entity_type": "credit_account", "action": "update",
                       "payload": {**credit_account, "installment_plan": "Weekly", "updated_at": ts(-88)},
                       "created_at": ts(-88)}
        r = await client.post("/api/sync/push", json={"events": [terms_event]}, headers=cashier_headers)
        check("cashier cannot push credit term changes", r.json()["results"][0]["status"] == "conflict", str(r.text))

        # Base the waiver on the server's current account doc (payments bumped updated_at).
        fresh_account = await db.credit_accounts.find_one({"_id": credit_account["id"]})
        waive_payload = {k: v for k, v in fresh_account.items() if k != "_id"}
        waive_payload.update({"waived_amount": 50000, "waive_reason": "goodwill",
                              "remaining_balance": 0, "payment_status": "paid_off", "updated_at": ts(0)})
        waive_event = {"client_event_id": "e-credit-waive", "entity_type": "credit_account", "action": "update",
                       "payload": waive_payload, "created_at": ts(-87)}
        r = await client.post("/api/sync/push", json={"events": [waive_event]}, headers=admin_headers)
        check("manager waiver applied", r.json()["results"][0]["status"] == "applied", str(r.text))
        account_doc = await db.credit_accounts.find_one({"_id": credit_account["id"]})
        check("waiver recomputes balance",
              account_doc["waived_amount"] == 50000 and account_doc["remaining_balance"] == 0, str(account_doc))

        # ---------- phase 3: audit log append-only + server auto-logging ----------
        audit_doc = {"id": str(uuid.uuid4()), "actor_id": "cash1", "actor_name": "Cash One",
                     "action": "price_override", "entity_type": "sale", "entity_id": credit_sale["id"],
                     "before": None, "after": {"charged_price": 700000}, "reason": "manual",
                     "created_at": ts(-85)}
        audit_event = {"client_event_id": "e-audit-1", "entity_type": "audit_log", "action": "create",
                       "payload": audit_doc, "created_at": ts(-85)}
        r = await client.post("/api/sync/push", json={"events": [audit_event]}, headers=cashier_headers)
        check("audit entry accepted", r.json()["results"][0]["status"] == "applied", str(r.text))

        tampered = {**audit_doc, "action": "EDITED", "created_at": ts(-84)}
        tampered_event = {"client_event_id": "e-audit-2", "entity_type": "audit_log", "action": "create",
                          "payload": tampered, "created_at": ts(-84)}
        r = await client.post("/api/sync/push", json={"events": [tampered_event]}, headers=cashier_headers)
        check("audit re-push with same id is duplicate", r.json()["results"][0]["status"] == "duplicate", str(r.text))
        stored_audit = await db.audit_logs.find_one({"_id": audit_doc["id"]})
        check("audit entry never overwritten", stored_audit["action"] == "price_override", str(stored_audit))

        server_audit = await db.audit_logs.find_one({"action": "credit_waived"})
        check("server auto-logs credit waivers", server_audit is not None)
        server_audit = await db.audit_logs.find_one({"action": "credit_payment"})
        check("server auto-logs credit payments", server_audit is not None)
        server_audit = await db.audit_logs.find_one({"action": "sale_returned"})
        check("server auto-logs returns", server_audit is not None)
        server_audit = await db.audit_logs.find_one({"action": "sync_conflict"})
        check("server auto-logs sync conflicts", server_audit is not None)

        # ---------- phase 3: pull includes credit/audit; cashier sees no costs and no audit ----------
        r = await client.get("/api/sync/pull?since=", headers=admin_headers)
        body = r.json()
        check("pull includes credit_accounts/credit_payments/audit_logs",
              "credit_accounts" in body and "credit_payments" in body and "audit_logs" in body)
        check("pull returns the credit account", any(a["id"] == credit_account["id"] for a in body["credit_accounts"]))
        check("admin pull includes audit entries", len(body["audit_logs"]) > 0)

        r = await client.get("/api/sync/pull?since=", headers=cashier_headers)
        cash_body = r.json()
        cash_product = next((p for p in cash_body["products"] if p["id"] == product_id), None)
        cash_unit = next((u for u in cash_body["serialized_units"] if u["id"] == unit2_id), None)
        check("cashier pull strips cost_price from products",
              cash_product is not None and "cost_price" not in cash_product, str(cash_product))
        check("cashier pull strips cost_price from units",
              cash_unit is not None and "cost_price" not in cash_unit, str(cash_unit))
        cash_sale_docs = [s for s in cash_body["sales"]]
        check("cashier pull strips costs from sale items",
              cash_sale_docs and all("cost_price" not in (i or {}) for s in cash_sale_docs for i in s["items"]))
        check("cashier pull hides audit log", cash_body["audit_logs"] == [])

        # ---------- phase 3: lookup hides costs from cashiers ----------
        r = await client.get("/api/inventory/lookup?q=CHG-20W", headers=cashier_headers)
        cash_prod = next((p for p in r.json()["products"] if p["id"] == product_id), None)
        check("cashier lookup strips cost_price", cash_prod is not None and "cost_price" not in cash_prod,
              str(cash_prod))

        # ---------- unauthorized ----------
        r = await client.get("/api/sync/pull?since=")
        check("sync requires auth", r.status_code == 401)

        # ---------- cleanup: leave the dev database pristine ----------
        for collection in (
            "events", "products", "serialized_units", "sales", "customers", "stock_ledger",
            "credit_accounts", "credit_payments", "audit_logs",
        ):
            await db[collection].delete_many({})
        await db.users.delete_many({"username": {"$ne": "admin"}})

    await disconnect()
    print(f"\n{PASS} passed, {FAIL} failed")
    sys.exit(1 if FAIL else 0)


if __name__ == "__main__":
    asyncio.run(main())
