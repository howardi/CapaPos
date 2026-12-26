"""Multi-tenant isolation test for the CapaPOS SaaS backend.

Proves the core zero-trust invariants:
  * two tenants can hold the same SKU / IMEI (tenant-scoped uniqueness)
  * a tenant's JWT can never read, modify or sync another tenant's records
  * staff login requires the store slug; suspended tenants are blocked
  * cashiers are blocked from owner_admin and super_admin routes
  * super admin can list / suspend / reactivate / re-plan tenants

Runs against the FastAPI app in-process (ASGI transport) with a real MongoDB.
Usage (from the backend directory): python tests/test_isolation.py
"""

import asyncio
import sys
import uuid
from datetime import datetime, timedelta, timezone

import httpx

sys.path.insert(0, ".")

from app.db import connect, disconnect, get_db  # noqa: E402
from app.main import app  # noqa: E402
from app.seed import seed  # noqa: E402

PASS = 0
FAIL = 0

SLUG_A = "iso-store-a"
SLUG_B = "iso-store-b"
IMEI = "999999999999901"
SKU = "ISO-SKU-1"

TENANTED_COLLECTIONS = (
    "users",
    "branches",
    "products",
    "serialized_units",
    "sales",
    "customers",
    "stock_ledger",
    "transfers",
    "settings",
    "events",
    "audit_logs",
    "credit_accounts",
    "credit_payments",
)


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


def product_payload(product_id: str) -> dict:
    return {
        "id": product_id,
        "sku": SKU,
        "barcode": "8801234500012",
        "name": "Isolation Test Charger",
        "category": "Chargers",
        "compatible_models": ["iPhone 15"],
        "cost_price": 4000,
        "selling_price": 7500,
        "quantity_on_hand": 5,
        "reorder_level": 1,
        "branch_id": "MAIN",
        "created_at": ts(-300),
        "updated_at": ts(-300),
    }


def unit_payload(unit_id: str) -> dict:
    return {
        "id": unit_id,
        "imei_1": IMEI,
        "imei_2": "999999999999902",
        "serial_number": "ISO-SN-1",
        "brand": "Apple",
        "model": "iPhone 15",
        "storage": "128GB",
        "ram": "6GB",
        "color": "Blue",
        "condition": "Brand New",
        "battery_health_pct": 100,
        "carrier_lock_status": "Unlocked",
        "cost_price": 600000,
        "selling_price": 720000,
        "warranty_months": 12,
        "status": "in_stock",
        "branch_id": "MAIN",
        "created_at": ts(-300),
        "updated_at": ts(-300),
    }


def event(client_event_id: str, entity_type: str, action: str, payload: dict, tenant_id: str) -> dict:
    return {
        "client_event_id": client_event_id,
        "tenant_id": tenant_id,
        "entity_type": entity_type,
        "action": action,
        "payload": payload,
        "created_at": ts(-60),
    }


def headers(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


async def main() -> None:
    await seed()
    await connect()

    db = get_db()

    # Clean up leftovers from previous runs of this test.
    async def purge_test_tenants() -> None:
        ids = []
        async for tenant in db.tenants.find({"slug": {"$regex": "^iso-"}}):
            ids.append(tenant["_id"])
        for tenant_id in ids:
            for collection in TENANTED_COLLECTIONS:
                await db[collection].delete_many({"tenant_id": tenant_id})
            await db.tenants.delete_one({"_id": tenant_id})

    await purge_test_tenants()

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        # ---------- onboarding: two independent tenants ----------
        r = await client.post(
            "/api/auth/register",
            json={
                "business_name": "Isolation Store A",
                "store_slug": SLUG_A,
                "owner_name": "Owner A",
                "email": "owner-a@example.com",
                "phone": "08011111111",
                "password": "Passw0rdA!",
                "default_currency": "NGN",
                "main_branch_name": "A Main",
            },
        )
        check("tenant A registers and auto-logs in", r.status_code == 201, str(r.text))
        body_a = r.json()
        token_a = body_a["access_token"]
        tenant_a = body_a["tenant_id"]
        check("A login payload has tenant + settings + owner PIN", body_a["tenant"] is not None and body_a["settings"] is not None and any(u["username"] == "owner" and u["pin_hash"] for u in body_a["offline_users"]))
        check("A tenant plan defaults to trial", body_a["tenant"]["plan"]["plan_name"] == "trial")

        r = await client.post(
            "/api/auth/register",
            json={
                "business_name": "Isolation Store B",
                "store_slug": SLUG_B,
                "owner_name": "Owner B",
                "email": "owner-b@example.com",
                "phone": "08022222222",
                "password": "Passw0rdB!",
                "default_currency": "NGN",
            },
        )
        check("tenant B registers", r.status_code == 201, str(r.text))
        body_b = r.json()
        token_b = body_b["access_token"]
        tenant_b = body_b["tenant_id"]
        check("tenants got distinct ids", tenant_a != tenant_b)

        r = await client.post(
            "/api/auth/register",
            json={"business_name": "Dup", "store_slug": SLUG_A, "owner_name": "Dup Owner", "email": "x@example.com", "phone": "1", "password": "Passw0rdX!"},
        )
        check("duplicate slug auto-suffixed instead of colliding", r.status_code == 201 and r.json()["tenant"]["slug"] != SLUG_A, str(r.text))

        # ---------- identical SKU + IMEI across tenants ----------
        product_a, unit_a = str(uuid.uuid4()), str(uuid.uuid4())
        product_b, unit_b = str(uuid.uuid4()), str(uuid.uuid4())
        r = await client.post(
            "/api/sync/push",
            json={"events": [event("a-prod-1", "product", "create", product_payload(product_a), tenant_a),
                             event("a-unit-1", "serialized_unit", "create", unit_payload(unit_a), tenant_a)]},
            headers=headers(token_a),
        )
        check("tenant A intake applied", r.status_code == 200 and all(x["status"] == "applied" for x in r.json()["results"]), str(r.text))

        r = await client.post(
            "/api/sync/push",
            json={"events": [event("b-prod-1", "product", "create", product_payload(product_b), tenant_b),
                             event("b-unit-1", "serialized_unit", "create", unit_payload(unit_b), tenant_b)]},
            headers=headers(token_b),
        )
        check("tenant B intake of same SKU+IMEI applied", r.status_code == 200 and all(x["status"] == "applied" for x in r.json()["results"]), str(r.text))

        # ---------- lookup scoped per tenant ----------
        r = await client.get(f"/api/inventory/lookup?q={IMEI}", headers=headers(token_a))
        check("A lookup finds A's device", any(u["id"] == unit_a for u in r.json()["serialized_units"]), str(r.text))
        check("A lookup hides B's device", not any(u["id"] == unit_b for u in r.json()["serialized_units"]))
        r = await client.get(f"/api/inventory/lookup?q={IMEI}", headers=headers(token_b))
        check("B lookup finds B's device", any(u["id"] == unit_b for u in r.json()["serialized_units"]))

        # ---------- login is tenant-scoped via slug ----------
        r = await client.post("/api/auth/login", json={"username": "owner", "password": "Passw0rdB!"})
        check("staff login without slug rejected", r.status_code == 401, str(r.text))
        r = await client.post("/api/auth/login", json={"username": "owner", "password": "Passw0rdB!", "store_slug": SLUG_A})
        check("staff login with wrong slug rejected", r.status_code == 401, str(r.text))
        r = await client.post("/api/auth/login", json={"username": "owner", "password": "Passw0rdB!", "store_slug": SLUG_B})
        check("staff login with correct slug works", r.status_code == 200, str(r.text))

        # ---------- user lists never leak across tenants ----------
        r = await client.get("/api/auth/users", headers=headers(token_a))
        check("A's user list is scoped", r.status_code == 200 and not any(u["display_name"] == "Owner B" for u in r.json()), str(r.text))

        # ---------- sync: tenant mismatch rejected ----------
        r = await client.post(
            "/api/sync/push",
            json={"events": [event("b-sneak-1", "product", "create", product_payload(str(uuid.uuid4())), tenant_a)]},
            headers=headers(token_b),
        )
        check("B cannot push events stamped with A's tenant", r.json()["results"][0]["status"] == "conflict" and "tenant mismatch" in r.json()["results"][0]["message"], str(r.text))

        # ---------- pull scoped per tenant ----------
        r = await client.get("/api/sync/pull?since=", headers=headers(token_a))
        pull_a = r.json()
        check("A pull returns only A's data", any(p["id"] == product_a for p in pull_a["products"]) and not any(p["id"] == product_b for p in pull_a["products"]) and not any(u["id"] == unit_b for u in pull_a["serialized_units"]), str(r.text))
        r = await client.get("/api/sync/pull?since=", headers=headers(token_b))
        pull_b = r.json()
        check("B pull returns only B's data", any(u["id"] == unit_b for u in pull_b["serialized_units"]) and not any(u["id"] == unit_a for u in pull_b["serialized_units"]))

        # ---------- cross-tenant modification impossible ----------
        b_unit_before = await db.serialized_units.find_one({"_id": unit_b, "tenant_id": tenant_b})
        r = await client.post(
            "/api/sync/push",
            json={"events": [event("a-hijack-1", "serialized_unit", "update",
                                   {**unit_payload(unit_b), "status": "damaged", "updated_at": ts(-30)}, tenant_a)]},
            headers=headers(token_a),
        )
        b_unit_after = await db.serialized_units.find_one({"_id": unit_b, "tenant_id": tenant_b})
        check("A cannot modify B's device record", b_unit_after["status"] == "in_stock" and b_unit_after["updated_at"] == b_unit_before["updated_at"], str(b_unit_after))

        # ---------- cashier RBAC ----------
        r = await client.post(
            "/api/auth/users",
            json={"username": "casha", "display_name": "Cash A", "role": "cashier", "password": "cashpass1", "pin": "4321"},
            headers=headers(token_a),
        )
        check("A owner creates a cashier", r.status_code == 201, str(r.text))
        r = await client.post("/api/auth/login", json={"username": "casha", "password": "cashpass1", "store_slug": SLUG_A})
        check("cashier logs in with slug", r.status_code == 200, str(r.text))
        cashier_headers = headers(r.json()["access_token"])

        r = await client.get("/api/auth/users", headers=cashier_headers)
        check("cashier blocked from owner_admin user list", r.status_code == 403, str(r.text))
        r = await client.get("/api/super-admin/tenants", headers=cashier_headers)
        check("cashier blocked from super-admin console", r.status_code == 403, str(r.text))
        r = await client.post(
            "/api/sync/push",
            json={"events": [event("cash-prod-1", "product", "create", product_payload(str(uuid.uuid4())), tenant_a)]},
            headers=cashier_headers,
        )
        check("cashier push of stock change conflicts", r.json()["results"][0]["status"] == "conflict", str(r.text))
        customer_payload = {"id": str(uuid.uuid4()), "name": "Cash Customer", "phone": "08033333333",
                            "created_at": ts(-10), "updated_at": ts(-10)}
        r = await client.post(
            "/api/sync/push",
            json={"events": [event("cash-cust-1", "customer", "create", customer_payload, tenant_a)]},
            headers=cashier_headers,
        )
        check("cashier can push customers", r.json()["results"][0]["status"] == "applied", str(r.text))

        # ---------- super admin console ----------
        r = await client.post("/api/auth/login", json={"username": "superadmin", "password": "SuperAdmin123!"})
        check("super admin logs in without slug", r.status_code == 200 and r.json()["tenant_id"] == "", str(r.text))
        sa_headers = headers(r.json()["access_token"])

        r = await client.get("/api/super-admin/tenants", headers=sa_headers)
        check("super admin lists tenants", r.status_code == 200, str(r.text))
        slugs = {t["slug"] for t in r.json()}
        check("console shows both isolation tenants", {SLUG_A, SLUG_B} <= slugs)
        rows = {t["slug"]: t for t in r.json()}
        check("tenant counts computed", rows[SLUG_A]["user_count"] >= 2 and rows[SLUG_A]["branch_count"] == 1, str(rows[SLUG_A]))

        r = await client.get("/api/super-admin/tenants", headers=headers(token_a))
        check("tenant token blocked from super-admin console", r.status_code == 403, str(r.text))

        # ---------- suspend / reactivate ----------
        r = await client.post(f"/api/super-admin/tenants/{tenant_b}/suspend", headers=sa_headers)
        check("super admin suspends B", r.status_code == 200 and r.json()["status"] == "suspended", str(r.text))
        r = await client.get("/api/sync/pull?since=", headers=headers(token_b))
        check("suspended tenant's live token rejected", r.status_code == 403, str(r.text))
        r = await client.post("/api/auth/login", json={"username": "owner", "password": "Passw0rdB!", "store_slug": SLUG_B})
        check("suspended tenant login blocked", r.status_code == 403, str(r.text))
        r = await client.get("/api/sync/pull?since=", headers=headers(token_a))
        check("suspension is tenant-scoped (A unaffected)", r.status_code == 200, str(r.text))
        r = await client.post(f"/api/super-admin/tenants/{tenant_b}/reactivate", headers=sa_headers)
        check("super admin reactivates B", r.status_code == 200 and r.json()["status"] == "active", str(r.text))
        r = await client.post("/api/auth/login", json={"username": "owner", "password": "Passw0rdB!", "store_slug": SLUG_B})
        check("reactivated tenant can log in again", r.status_code == 200, str(r.text))

        # ---------- plan limits enforced with upgrade message ----------
        r = await client.patch(
            f"/api/super-admin/tenants/{tenant_b}/plan",
            json={"limits": {"max_devices": 1, "max_branches": 3, "max_users": 10,
                             "allow_google_sheets": False, "allow_credit_sales": False, "allow_audit_log": False}},
            headers=sa_headers,
        )
        check("plan limits updated", r.status_code == 200, str(r.text))
        r = await client.post(
            "/api/sync/push",
            json={"events": [event("b-prod-2", "product", "create", {**product_payload(str(uuid.uuid4())), "sku": "ISO-SKU-2"}, tenant_b)]},
            headers=headers(token_b),
        )
        check("device limit enforced as conflict with upgrade message", r.json()["results"][0]["status"] == "conflict" and "Upgrade" in r.json()["results"][0]["message"], str(r.text))

        # ---------- cleanup: remove the test tenants completely ----------
        await purge_test_tenants()

    await disconnect()
    print(f"\n{PASS} passed, {FAIL} failed")
    sys.exit(1 if FAIL else 0)


if __name__ == "__main__":
    asyncio.run(main())
