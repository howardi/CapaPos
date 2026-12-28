"""Two-tenant isolation test for the UchPOS beta backend.

Proves the invariants that let unrelated shops share one MongoDB database:
  * /api/auth/register creates a private tenant with its own settings + trial
  * SKU / barcode / IMEI uniqueness is per tenant, so two shops may list "CHG-01"
  * sync pull only ever returns the caller's records
  * a store cannot overwrite another store's record by guessing its id
  * login never returns another tenant's staff PIN hashes
  * users / inventory lookup / reports / Google Sheets exports stay inside the tenant
  * sync idempotency is per tenant, not global

Runs the FastAPI app in-process over a real MongoDB. Always point it at a scratch
database — never Atlas:
    MONGO_URI=mongodb://127.0.0.1:27017 MONGO_DB=uchpos_isolation python tests/test_isolation.py
"""

import asyncio
import os
import sys
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

os.environ.setdefault("MONGO_URI", "mongodb://127.0.0.1:27017")
os.environ["MONGO_DB"] = os.environ.get("MONGO_DB", "uchpos_isolation")
os.environ["ENVIRONMENT"] = "development"
os.environ["JWT_SECRET"] = "isolation-test-secret-not-used-in-production"
os.environ["SUPER_ADMIN_USERNAMES"] = ""

# This suite wipes the database it runs against, so a hosted cluster must be unreachable
# from here no matter what MONGO_URI was passed.
if "mongodb+srv" in os.environ["MONGO_URI"] or "mongodb.net" in os.environ["MONGO_URI"]:
    raise SystemExit("Refusing to run the isolation test against a hosted MongoDB. Use a local scratch DB.")

sys.path.insert(0, ".")

import httpx  # noqa: E402

from app.db import connect, disconnect, ensure_indexes, get_db  # noqa: E402
from app.main import app  # noqa: E402
from app.seed import seed_admin  # noqa: E402
from app.security import hash_password, verify_password  # noqa: E402

PASS = 0
FAIL = 0

SHARED_SKU = "ISO-CHG-01"
SHARED_BARCODE = "8801234500012"
SHARED_IMEI = "999999999999901"

TENANTED_COLLECTIONS = (
    "users", "products", "serialized_units", "sales", "customers", "stock_ledger",
    "settings", "events", "audit_logs", "credit_accounts", "credit_payments",
    "vendor_credits", "vendor_credit_payments", "repair_tickets", "suppliers",
    "purchase_orders", "expenses", "cash_drawer_shifts", "transfers", "subscriptions",
    "creditor_payments", "warranty_claims",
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


def uid(prefix: str) -> str:
    return f"{prefix}-{uuid.uuid4().hex[:16]}"


def product_doc(product_id: str, quantity: int = 10) -> dict[str, Any]:
    return {
        "id": product_id,
        "sku": SHARED_SKU,
        "barcode": SHARED_BARCODE,
        "name": "Isolation Test Charger",
        "category": "Chargers",
        "compatible_models": [],
        "cost_price": 4000,
        "selling_price": 7500,
        "quantity_on_hand": quantity,
        "reorder_level": 1,
        "branch_id": "MAIN",
        "created_at": ts(),
        "updated_at": ts(),
    }


def unit_doc(unit_id: str) -> dict[str, Any]:
    return {
        "id": unit_id,
        "brand": "Apple",
        "model": "iPhone 15",
        "storage": "128GB",
        "color": "Black",
        "imei_1": SHARED_IMEI,
        "imei_2": "",
        "serial_number": "",
        "condition": "Brand New",
        "battery_health_pct": 100,
        "carrier_lock_status": "Unlocked",
        "cost_price": 500000,
        "selling_price": 620000,
        "warranty_months": 12,
        "branch_id": "MAIN",
        "status": "in_stock",
        "created_at": ts(),
        "updated_at": ts(),
    }


def event(entity_type: str, action: str, payload: dict[str, Any], event_id: str | None = None) -> dict:
    return {
        "client_event_id": event_id or uid("evt"),
        "entity_type": entity_type,
        "action": action,
        "payload": payload,
        "created_at": ts(),
    }


async def push(client: httpx.AsyncClient, events: list[dict]) -> dict[str, dict[str, str]]:
    resp = await client.post("/api/sync/push", json={"events": events})
    resp.raise_for_status()
    body = resp.json()
    return {r["client_event_id"]: r for r in body["results"]}


async def pull(client: httpx.AsyncClient, since: str = "") -> dict[str, Any]:
    resp = await client.get("/api/sync/pull", params={"since": since} if since else {})
    resp.raise_for_status()
    return resp.json()


async def register_store(client: httpx.AsyncClient, name: str, pin: str) -> dict[str, Any]:
    password = f"Isolation!{uuid.uuid4().hex[:8]}"
    resp = await client.post(
        "/api/auth/register",
        json={
            "business_name": f"{name} Electronics",
            "owner_name": f"{name} Owner",
            "email": f"{name.lower()}@example.test",
            "phone": "08030000000",
            "username": f"iso-{name.lower()}-{uuid.uuid4().hex[:8]}",
            "password": password,
            "pin": pin,
            "currency_code": "NGN",
        },
    )
    resp.raise_for_status()
    out = resp.json()
    out["password"] = password
    return out


async def run() -> int:
    await connect()
    await ensure_indexes()
    db = get_db()
    for name in TENANTED_COLLECTIONS:
        await db[name].delete_many({})

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://testserver", timeout=30) as client:
        health = await client.get("/api/health")
        check("health reports a connected database", health.json().get("database") == "connected")

        # ---------- registration ----------
        a = await register_store(client, "Alpha", "1234")
        b = await register_store(client, "Bravo", "2468")
        check("register returns 201 for both stores", a["user"]["role"] == "owner_admin" and b["user"]["role"] == "owner_admin")
        check("register hands back a token", bool(a["access_token"]) and bool(b["access_token"]))
        check("register reports the founding beta trial", a.get("trial_days") == 90, str(a.get("trial_days")))
        check("each store gets its own tenant", a["user"]["id"] != b["user"]["id"])
        check(
            "register seeds the store's own settings",
            a["settings"]["store_name"] == "Alpha Electronics" and b["settings"]["store_name"] == "Bravo Electronics",
            f"{a['settings']['store_name']} / {b['settings']['store_name']}",
        )
        check("new store starts onboarding", a["settings"]["onboarding_completed"] is False)

        client_a = httpx.AsyncClient(
            transport=transport, base_url="http://testserver", timeout=30,
            headers={"Authorization": f"Bearer {a['access_token']}"},
        )
        client_b = httpx.AsyncClient(
            transport=transport, base_url="http://testserver", timeout=30,
            headers={"Authorization": f"Bearer {b['access_token']}"},
        )

        me_a = await client_a.get("/api/auth/me")
        check("token authenticates as the right owner", me_a.json()["username"] == a["user"]["username"])

        dup = await client.post("/api/auth/register", json={
            "business_name": "Copycat", "owner_name": "", "email": "", "phone": "",
            "username": a["user"]["username"], "password": "AnotherPass123", "pin": "9999",
            "currency_code": "NGN",
        })
        check("taken username is rejected at register", dup.status_code == 409, str(dup.status_code))
        bad_pin = await client.post("/api/auth/register", json={
            "business_name": "Pinless", "owner_name": "", "email": "", "phone": "",
            "username": uid("iso-pin"), "password": "AnotherPass123", "pin": "12",
            "currency_code": "NGN",
        })
        check("short PIN is rejected at register", bad_pin.status_code == 422, str(bad_pin.status_code))

        # ---------- same catalog codes in two stores ----------
        prod_a, prod_b = uid("prd"), uid("prd")
        unit_a, unit_b = uid("uni"), uid("uni")
        res_a = await push(client_a, [
            event("product", "create", product_doc(prod_a)),
            event("serialized_unit", "create", unit_doc(unit_a)),
        ])
        res_b = await push(client_b, [
            event("product", "create", product_doc(prod_b)),
            event("serialized_unit", "create", unit_doc(unit_b)),
        ])
        check(
            "store A creates the shared SKU/IMEI",
            all(r["status"] == "applied" for r in res_a.values()),
            str(list(res_a.values())),
        )
        check(
            "store B creates the identical SKU/barcode/IMEI",
            all(r["status"] == "applied" for r in res_b.values()),
            str(list(res_b.values())),
        )

        tenant_a = (await db.users.find_one({"_id": a["user"]["id"]}))["tenant_id"]
        tenant_b = (await db.users.find_one({"_id": b["user"]["id"]}))["tenant_id"]
        settings_a = await db.settings.find_one({"_id": f"{tenant_a}::MAIN"})
        check("tenants differ", tenant_a and tenant_b and tenant_a != tenant_b)
        check("store A settings keyed by its tenant", settings_a is not None)
        check(
            "each store owns exactly one settings doc",
            await db.settings.count_documents({"tenant_id": tenant_a}) == 1
            and await db.settings.count_documents({"tenant_id": tenant_b}) == 1,
        )

        # ---------- online login: email or username, plus silent refresh ----------
        email_login = await client.post(
            "/api/auth/login", json={"username": "bravo@example.test", "password": b["password"]}
        )
        check("login accepts the owner's email", email_login.status_code == 200, str(email_login.status_code))
        upper_login = await client.post(
            "/api/auth/login", json={"username": b["user"]["username"].upper(), "password": b["password"]}
        )
        check("login ignores capitalisation", upper_login.status_code == 200, str(upper_login.status_code))
        login_body = email_login.json()
        check(
            "login returns the scoping an offline cache needs",
            login_body["user"]["tenant_id"] == tenant_b and bool(login_body["user"]["branch_id"]),
            str(login_body["user"]),
        )
        check("login returns a refresh token", bool(login_body.get("refresh_token")))
        check(
            "offline profiles carry the fields the client caches",
            all(k in login_body["offline_users"][0] for k in ("email", "tenant_id", "branch_id", "pin_hash")),
            str(login_body["offline_users"][0]),
        )
        wrong = await client.post(
            "/api/auth/login", json={"username": "bravo@example.test", "password": "NotThePassword1"}
        )
        check("email login still verifies the password", wrong.status_code == 401, str(wrong.status_code))

        refreshed = await client.post("/api/auth/refresh", json={"refresh_token": b["refresh_token"]})
        check("refresh reissues a session with no password", refreshed.status_code == 200, str(refreshed.status_code))
        check("refresh keeps the same owner and tenant", refreshed.json()["user"]["id"] == b["user"]["id"])
        check("refresh hands back fresh offline profiles", bool(refreshed.json()["offline_users"]))
        forged_me = await client.get(
            "/api/auth/me", headers={"Authorization": f"Bearer {b['refresh_token']}"}
        )
        check("a refresh token cannot authorize an API call", forged_me.status_code == 401, str(forged_me.status_code))
        junk = await client.post("/api/auth/refresh", json={"refresh_token": f"junk-{uid('jwt')}"})
        check("a bogus refresh token is rejected", junk.status_code == 401, str(junk.status_code))

        # ---------- pull scoping ----------
        pull_a = await pull(client_a)
        pull_b = await pull(client_b)
        ids_a = {p["id"] for p in pull_a["products"]}
        ids_b = {p["id"] for p in pull_b["products"]}
        check("pull A returns only A's product", ids_a == {prod_a}, str(ids_a))
        check("pull B returns only B's product", ids_b == {prod_b}, str(ids_b))
        check("pull A never contains B's records", prod_b not in ids_a and unit_b not in {u["id"] for u in pull_a["serialized_units"]})
        check("pull B never contains A's records", prod_a not in ids_b and unit_a not in {u["id"] for u in pull_b["serialized_units"]})
        check(
            "each pull carries its own settings only",
            len(pull_a["settings"]) == 1 and pull_a["settings"][0]["store_name"] == "Alpha Electronics",
            str(pull_a["settings"]),
        )
        check(
            "pulled documents are tenant-stamped",
            all(d.get("tenant_id") == tenant_a for d in pull_a["products"] + pull_a["serialized_units"] + pull_a["settings"]),
        )

        # ---------- cross-tenant write refusal ----------
        hijack = product_doc(prod_a, quantity=999)
        hijack["updated_at"] = ts(60)
        res_hijack = await push(client_b, [event("product", "update", hijack)])
        verdict = list(res_hijack.values())[0]
        check(
            "store B cannot overwrite store A's product",
            verdict["status"] == "conflict" and "another store" in verdict["message"],
            str(verdict),
        )
        server_product = await db.products.find_one({"_id": prod_a})
        check("A's product is untouched by the attempt", int(server_product["quantity_on_hand"]) == 10)

        # ---------- per-tenant idempotency ----------
        shared_event_id = uid("evt")
        res_dup_a = await push(client_a, [event("customer", "create", {"id": uid("cus"), "name": "Ada", "phone": "08011111111", "customer_type": "walk_in", "created_at": ts(), "updated_at": ts()}, shared_event_id)])
        first = list(res_dup_a.values())[0]
        check("first push of an event applies", first["status"] == "applied", str(first))
        res_dup_a2 = await push(client_a, [event("customer", "create", {"id": uid("cus"), "name": "Ada", "phone": "08011111111", "customer_type": "walk_in", "created_at": ts(), "updated_at": ts()}, shared_event_id)])
        check("re-pushing the same id is a duplicate, not an error", list(res_dup_a2.values())[0]["status"] == "duplicate")
        res_dup_b = await push(client_b, [event("customer", "create", {"id": uid("cus"), "name": "Bode", "phone": "08022222222", "customer_type": "walk_in", "created_at": ts(), "updated_at": ts()}, shared_event_id)])
        check(
            "store B can reuse A's client_event_id without being swallowed",
            list(res_dup_b.values())[0]["status"] == "applied",
            str(list(res_dup_b.values())),
        )
        pull_b2 = await pull(client_b)
        check("B's customer list holds only B's customer", [c["name"] for c in pull_b2["customers"]] == ["Bode"], str(pull_b2["customers"]))

        # ---------- sales + reports ----------
        sale_id_a = uid("sal")
        sale_a = {
            "sale": {
                "id": sale_id_a,
                "receipt_no": f"ISO-A-{uuid.uuid4().hex[:6].upper()}",
                "branch_id": "MAIN",
                "items": [{"type": "accessory", "entity_id": prod_a, "name": "Isolation Test Charger", "qty": 2, "unit_price": 7500, "line_total": 15000, "cost_price": 4000}],
                "subtotal": 15000, "discount": 0, "total": 15000,
                "payments": [{"method": "Cash", "amount": 15000}],
                "payment_status": "paid",
                "created_at": ts(-60), "updated_at": ts(),
            }
        }
        res_sale = await push(client_a, [event("sale", "create", sale_a)])
        check("A's sale applies", list(res_sale.values())[0]["status"] == "applied", str(list(res_sale.values())))

        window = {"from": ts(-3600), "to": ts(3600)}
        sum_a = (await client_a.get("/api/reports/summary", params=window)).json()
        sum_b = (await client_b.get("/api/reports/summary", params=window)).json()
        check("A's summary counts its own sale", sum_a["sale_count"] == 1, str(sum_a))
        check("B's summary sees no sales from A", sum_b["sale_count"] == 0, str(sum_b))
        check("B's summary reports no revenue from A", float(sum_b["total_sales"]) == 0, str(sum_b["total_sales"]))
        check("A's summary revenue matches its sale", float(sum_a["total_sales"]) == 15000, str(sum_a["total_sales"]))
        pull_b3 = await pull(client_b)
        check("B's pulled sales exclude A's receipt", all(s["id"] != sale_id_a for s in pull_b3["sales"]))
        pull_a3 = await pull(client_a)
        check("A's pulled sales include its receipt", any(s["id"] == sale_id_a for s in pull_a3["sales"]))
        stock_after = await db.products.find_one({"_id": prod_a})
        check("stock decremented for the owner only", int(stock_after["quantity_on_hand"]) == 8)

        # ---------- inventory lookup ----------
        look_a = (await client_a.get("/api/inventory/lookup", params={"q": SHARED_SKU})).json()
        look_b = (await client_b.get("/api/inventory/lookup", params={"q": SHARED_SKU})).json()
        check("A's lookup finds A's product", [p["id"] for p in look_a["products"]] == [prod_a], str(look_a["products"]))
        check("B's lookup finds B's product", [p["id"] for p in look_b["products"]] == [prod_b], str(look_b["products"]))
        imei_a = (await client_a.get("/api/inventory/lookup", params={"q": SHARED_IMEI})).json()
        imei_b = (await client_b.get("/api/inventory/lookup", params={"q": SHARED_IMEI})).json()
        check("IMEI lookup stays in tenant A", [u["id"] for u in imei_a["serialized_units"]] == [unit_a], str(imei_a["serialized_units"]))
        check("IMEI lookup stays in tenant B", [u["id"] for u in imei_b["serialized_units"]] == [unit_b], str(imei_b["serialized_units"]))

        # ---------- users & PIN hash leakage ----------
        users_a = (await client_a.get("/api/auth/users")).json()
        users_b = (await client_b.get("/api/auth/users")).json()
        check("A sees only its own staff", {u["username"] for u in users_a} == {a["user"]["username"]}, str(users_a))
        check("B sees only its own staff", {u["username"] for u in users_b} == {b["user"]["username"]}, str(users_b))
        new_staff = await client_a.post("/api/auth/users", json={
            "username": f"iso-alpha-cashier-{uuid.uuid4().hex[:8]}",
            "display_name": "Alpha Cashier", "role": "cashier",
            "password": "StaffPass123", "pin": "1357",
        })
        check("owner can add staff to their own store", new_staff.status_code == 201, str(new_staff.status_code))
        staff_a = await db.users.find({"tenant_id": tenant_a}).to_list(50)
        check("the new staff doc is stamped with A's tenant", all(u["tenant_id"] == tenant_a for u in staff_a))
        users_b2 = (await client_b.get("/api/auth/users")).json()
        check("B's staff list is still just B's owner", len(users_b2) == 1, str(users_b2))
        check("A now lists two staff", len((await client_a.get("/api/auth/users")).json()) == 2)

        login_b = await client.post("/api/auth/login", json={"username": b["user"]["username"], "password": b["password"]})
        check("B can log in again", login_b.status_code == 200, str(login_b.status_code))
        offline_b = login_b.json()["offline_users"]
        offline_names = {u["username"] for u in offline_b}
        check("login's offline profiles stay in tenant", offline_names == {b["user"]["username"]}, str(offline_names))
        a_staff = (await db.users.find({"tenant_id": tenant_a}).to_list(50))
        check("no foreign PIN hash is exposed at login", all(u["username"] not in offline_names for u in a_staff))
        check("login returns B's settings, not A's", login_b.json()["settings"]["store_name"] == "Bravo Electronics")

        # ---------- settings push isolation ----------
        doc_a = await db.settings.find_one({"_id": f"{tenant_a}::MAIN"})
        doc_a["store_name"] = "Alpha Renamed"
        doc_a["updated_at"] = ts(30)
        doc_a.pop("_id")
        res_set = await push(client_a, [event("settings", "update", doc_a)])
        check("A can rename its own store", list(res_set.values())[0]["status"] == "applied", str(list(res_set.values())))
        other_settings = await db.settings.find_one({"_id": f"{tenant_b}::MAIN"})
        check("B's settings doc is untouched", other_settings["store_name"] == "Bravo Electronics", other_settings["store_name"])
        check("A's settings doc was actually renamed", (await db.settings.find_one({"_id": f"{tenant_a}::MAIN"}))["store_name"] == "Alpha Renamed")

        # ---------- public receipt verification ----------
        if sale_a["sale"]["receipt_no"]:
            verify = await client.get(f"/api/verify/{sale_a['sale']['receipt_no']}")
            check("public verify finds the receipt", verify.status_code == 200, str(verify.status_code))
            if verify.status_code == 200:
                vbody = verify.json()
                check("verify shows the owning store", vbody["store"]["name"] == "Alpha Renamed", str(vbody["store"]))
                check("verify hides cost prices", "cost_price" not in str(vbody))
                check("verify hides customer contacts", "customer" not in vbody or not vbody.get("customer"))
            missing = await client.get("/api/verify/NO-SUCH-RECEIPT")
            check("unknown receipt is a 404", missing.status_code == 404, str(missing.status_code))

        # ---------- backdated writes still replicate ----------
        # A till that records a sale offline stamps its own (possibly slow) clock on the
        # document. If the delta cursor trusted that clock, a peer whose watermark had
        # already passed it would never receive the record.
        watermark = (await pull(client_a))["server_time"]
        backdated_id = uid("cus")
        res_back = await push(client_a, [
            event("customer", "create", {
                "id": backdated_id, "name": "Offline Till Customer", "phone": "",
                "created_at": ts(-259200), "updated_at": ts(-259200),
            })
        ])
        check("a backdated write still applies", list(res_back.values())[0]["status"] == "applied", str(list(res_back.values())))
        stamped = await db.customers.find_one({"_id": backdated_id})
        check("the server stamps its own receipt time", bool(stamped and stamped.get("synced_at")), str(stamped))
        check(
            "the receipt stamp clears the watermark it arrived after",
            bool(stamped) and stamped["synced_at"] > watermark,
            f"synced_at={stamped and stamped.get('synced_at')} watermark={watermark}",
        )
        delta = await pull(client_a, since=watermark)
        check(
            "the next delta pull still carries the backdated record",
            any(c["id"] == backdated_id for c in delta["customers"]),
            str([c["name"] for c in delta["customers"]]),
        )

        # ---------- no-op updates and conflict snapshots ----------
        # A till replays a change another till already landed. The values match, only the
        # clocks differ, so the server must skip it instead of asking a human to resolve it.
        newer = product_doc(prod_a, quantity=8)
        newer["name"] = "Isolation Test Charger (revised)"
        newer["updated_at"] = ts(300)
        res_newer = await push(client_a, [event("product", "update", newer)])
        check("an ordinary update still applies", list(res_newer.values())[0]["status"] == "applied", str(list(res_newer.values())))

        no_op = dict(newer, updated_at=ts(60))
        res_no_op = await push(client_a, [event("product", "update", no_op)])
        no_op_verdict = list(res_no_op.values())[0]
        check(
            "a backdated write of the same values is skipped, not a conflict",
            no_op_verdict["status"] == "duplicate",
            str(no_op_verdict),
        )
        check("the skip says so", "No-op" in (no_op_verdict["message"] or ""), str(no_op_verdict))
        check(
            "the skipped write leaves the server copy alone",
            (await db.products.find_one({"_id": prod_a}))["name"] == "Isolation Test Charger (revised)",
        )

        stale = dict(newer, selling_price=9900, updated_at=ts(60))
        res_stale = await push(client_a, [event("product", "update", stale)])
        stale_verdict = list(res_stale.values())[0]
        check(
            "a backdated write of real changes still conflicts",
            stale_verdict["status"] == "conflict",
            str(stale_verdict),
        )
        snapshot = stale_verdict.get("server_doc") or {}
        check("the conflict ships the server copy to diff against", bool(snapshot), str(stale_verdict))
        check(
            "the snapshot is the record the terminal asked about",
            snapshot.get("id") == prod_a and float(snapshot.get("selling_price", -1)) == 7500,
            str(snapshot)[:200],
        )
        check("the snapshot leaks no Mongo internals", "_id" not in snapshot, str(list(snapshot)))
        preserved = await db.products.find_one({"_id": prod_a})
        check(
            "the refused write never reached the server price",
            float(preserved["selling_price"]) == 7500,
            str(preserved["selling_price"]),
        )
        check(
            "a product update cannot wipe the server's stock count",
            int(preserved.get("quantity_on_hand", -1)) == 8,
            str(preserved.get("quantity_on_hand")),
        )

        # ---------- single-record fetch ----------
        rec = (await client_a.get("/api/sync/record", params={"entity_type": "product", "record_id": prod_a})).json()
        check(
            "the record endpoint finds the caller's own product",
            rec["found"] and rec["collection"] == "products" and rec["doc"]["id"] == prod_a,
            str(rec)[:200],
        )
        check("the record endpoint strips _id", "_id" not in rec["doc"], str(list(rec["doc"])))
        foreign = (await client_b.get("/api/sync/record", params={"entity_type": "product", "record_id": prod_a})).json()
        check(
            "store B cannot read store A's record by id",
            foreign["found"] is False and foreign["doc"] is None,
            str(foreign)[:200],
        )
        own_settings = (await client_b.get("/api/sync/record", params={"entity_type": "settings", "record_id": "MAIN"})).json()
        check(
            "a shared record id resolves inside each tenant only",
            own_settings["found"] and own_settings["doc"]["store_name"] == "Bravo Electronics",
            str(own_settings)[:200],
        )
        missing = (await client_a.get("/api/sync/record", params={"entity_type": "product", "record_id": uid("prd")})).json()
        check("an unknown id answers found=false, not an error", missing["found"] is False)
        bogus = await client_a.get("/api/sync/record", params={"entity_type": "not_an_entity", "record_id": prod_a})
        check("an unknown entity type is rejected", bogus.status_code == 422, str(bogus.status_code))
        anon_rec = await client.get("/api/sync/record", params={"entity_type": "product", "record_id": prod_a})
        check("the record endpoint needs a token", anon_rec.status_code in (401, 403), str(anon_rec.status_code))

        owner_sale = (await client_a.get("/api/sync/record", params={"entity_type": "sale", "record_id": sale_id_a})).json()
        check("an owner reads the costs on its own sale", "cost_price" in str(owner_sale["doc"]), str(owner_sale)[:160])
        cashier = await db.users.find_one({"tenant_id": tenant_a, "role": "cashier"})
        cashier_login = await client.post(
            "/api/auth/login", json={"username": cashier["username"], "password": "StaffPass123"}
        )
        check("the test cashier can log in", cashier_login.status_code == 200, str(cashier_login.status_code))
        client_cashier = httpx.AsyncClient(
            transport=transport, base_url="http://testserver", timeout=30,
            headers={"Authorization": f"Bearer {cashier_login.json()['access_token']}"},
        )
        cashier_sale = (await client_cashier.get("/api/sync/record", params={"entity_type": "sale", "record_id": sale_id_a})).json()
        check("a cashier may read the conflicting sale", cashier_sale["found"] is True, str(cashier_sale)[:160])
        check(
            "the record endpoint keeps costs hidden from cashiers",
            "cost_price" not in str(cashier_sale["doc"]),
            str(cashier_sale["doc"])[:200],
        )
        cashier_expense = (await client_cashier.get("/api/sync/record", params={"entity_type": "expense", "record_id": uid("exp")})).json()
        check(
            "a cashier is told why an expense record is unreadable",
            cashier_expense["found"] is False and bool(cashier_expense.get("reason")),
            str(cashier_expense),
        )
        await client_cashier.aclose()

        # ---------- creditor payments (payables) ----------
        po_id, settle_id = uid("po"), uid("cre")
        res_po = await push(client_a, [event("purchase_order", "create", {
            "id": po_id, "po_number": uid("PO"), "branch_id": "MAIN",
            "supplier_id": uid("sup"), "supplier_name": "Alpha Dealer",
            "items": [{
                "name": "Bulk Charger", "sku_or_model": "CHG-B", "is_serialized": False,
                "ordered_qty": 2, "received_qty": 0, "unit_cost": 25000,
            }],
            "shipping_other_cost": 0, "total_cost": 50000, "status": "ordered",
            "created_at": ts(), "updated_at": ts(),
        })])
        check("A can raise a purchase order", list(res_po.values())[0]["status"] == "applied", str(list(res_po.values())))
        res_settle = await push(client_a, [event("creditor_payment", "create", {
            "id": settle_id, "purchase_order_id": po_id, "po_number": "PO-A",
            "supplier_id": "sup-a", "supplier_name": "Alpha Dealer", "amount": 20000,
            "method": "Bank Transfer", "reference": "TRX-001", "paid_on": ts()[:10],
            "branch_id": "MAIN", "created_at": ts(),
        })])
        check("A can settle part of its own PO", list(res_settle.values())[0]["status"] == "applied", str(list(res_settle.values())))
        res_cross = await push(client_b, [event("creditor_payment", "create", {
            "id": uid("cre"), "purchase_order_id": po_id, "amount": 999, "method": "Cash",
            "branch_id": "MAIN", "created_at": ts(),
        })])
        check("B cannot pay against A's PO", list(res_cross.values())[0]["status"] == "conflict", str(list(res_cross.values())))
        check(
            "a refused settlement leaves no document",
            await db.creditor_payments.count_documents({"purchase_order_id": po_id, "tenant_id": tenant_b}) == 0,
        )
        pull_b = await pull(client_b)
        check(
            "creditor payments never cross tenants on pull",
            all(p["purchase_order_id"] != po_id for p in pull_b["creditor_payments"]),
            str(pull_b["creditor_payments"]),
        )
        pull_a = await pull(client_a)
        check(
            "A gets its own settlement back",
            any(p["id"] == settle_id for p in pull_a["creditor_payments"]),
            str([p["id"] for p in pull_a["creditor_payments"]]),
        )

        # ---------- warranty & supplier RMA claims ----------
        claim_id = uid("wac")
        claim_number = f"WAR-{uuid.uuid4().hex[:6].upper()}"
        res_claim = await push(client_a, [event("warranty_claim", "create", {
            "id": claim_id, "claim_number": claim_number, "branch_id": "MAIN",
            "claim_type": "supplier_rma", "status": "pending_inspection",
            "imei_or_serial": SHARED_IMEI, "product_name": "iPhone 15",
            "issue_description": "Screen flickers", "supplier_name": "Alpha Dealer",
            "date_opened": ts(), "opened_by": "u-a", "status_history": [],
            "created_at": ts(), "updated_at": ts(),
        })])
        check(
            "A can open a warranty claim",
            list(res_claim.values())[0]["status"] == "applied",
            str(list(res_claim.values())),
        )
        res_twin = await push(client_b, [event("warranty_claim", "create", {
            "id": uid("wac"), "claim_number": claim_number, "branch_id": "MAIN",
            "claim_type": "customer_warranty", "status": "pending_inspection",
            "imei_or_serial": SHARED_IMEI, "product_name": "iPhone 15",
            "issue_description": "Battery drains", "date_opened": ts(),
            "opened_by": "u-b", "status_history": [], "created_at": ts(), "updated_at": ts(),
        })])
        check(
            "the same claim number is reusable in another store",
            list(res_twin.values())[0]["status"] == "applied",
            str(list(res_twin.values())),
        )
        res_hijack = await push(client_b, [event("warranty_claim", "update", {
            "id": claim_id, "claim_number": claim_number, "status": "closed",
            "branch_id": "MAIN", "updated_at": ts(),
        })])
        check(
            "B cannot close A's claim",
            list(res_hijack.values())[0]["status"] == "conflict",
            str(list(res_hijack.values())),
        )
        claims_b = (await pull(client_b))["warranty_claims"]
        check(
            "claims never cross tenants on pull",
            all(c["id"] != claim_id for c in claims_b),
            str([c["id"] for c in claims_b]),
        )

        # ---------- imported opening balances + the sheet proxy ----------
        open_a, open_a2 = uid("ca"), uid("ca")
        res_open = await push(client_a, [event("credit_account", "create", {
            "id": open_a, "sale_id": "", "is_opening_balance": True,
            "customer_id": uid("cus"), "customer_name": "Carried Over", "customer_phone": "+2348030000001",
            "total_amount": 150000, "down_payment_amount": 0, "waived_amount": 0,
            "remaining_balance": 150000, "installment_plan": "Custom", "due_date": ts()[:10],
            "payment_status": "partial", "branch_id": "MAIN", "created_at": ts(), "updated_at": ts(),
        })])
        check("A can carry in an opening receivable", list(res_open.values())[0]["status"] == "applied", str(list(res_open.values())))
        res_open2 = await push(client_a, [event("credit_account", "create", {
            "id": open_a2, "sale_id": "", "is_opening_balance": True,
            "customer_name": "Second Carry-Over", "total_amount": 90000, "down_payment_amount": 0,
            "remaining_balance": 90000, "payment_status": "partial", "branch_id": "MAIN",
            "created_at": ts(), "updated_at": ts(),
        })])
        check(
            "a second blank-sale account is not a duplicate",
            list(res_open2.values())[0]["status"] == "applied",
            str(list(res_open2.values())),
        )
        res_open_b = await push(client_b, [event("credit_account", "create", {
            "id": uid("ca"), "sale_id": "", "is_opening_balance": True,
            "customer_name": "B's Carry-Over", "total_amount": 40000, "down_payment_amount": 0,
            "remaining_balance": 40000, "payment_status": "partial", "branch_id": "MAIN",
            "created_at": ts(), "updated_at": ts(),
        })])
        check(
            "another store may carry in its own blank-sale account",
            list(res_open_b.values())[0]["status"] == "applied",
            str(list(res_open_b.values())),
        )
        sale_ref = uid("sal")
        await push(client_a, [event("credit_account", "create", {
            "id": uid("ca"), "sale_id": sale_ref, "customer_name": "On-credit sale",
            "total_amount": 70000, "down_payment_amount": 10000, "remaining_balance": 60000,
            "payment_status": "partial", "branch_id": "MAIN", "created_at": ts(), "updated_at": ts(),
        })])
        res_dup_sale = await push(client_a, [event("credit_account", "create", {
            "id": uid("ca"), "sale_id": sale_ref, "customer_name": "Rival account",
            "total_amount": 1, "down_payment_amount": 0, "remaining_balance": 1,
            "payment_status": "partial", "branch_id": "MAIN", "created_at": ts(), "updated_at": ts(),
        })])
        check(
            "one sale still gets only one credit account",
            list(res_dup_sale.values())[0]["status"] == "conflict",
            str(list(res_dup_sale.values())),
        )
        check(
            "the opening balance is recomputed server-side",
            abs(float((await db.credit_accounts.find_one({"_id": open_a}))["remaining_balance"]) - 150000) < 0.01,
        )
        pull_open = await pull(client_a)
        check(
            "opening receivables come back on pull",
            any(a["id"] == open_a and a.get("is_opening_balance") for a in pull_open["credit_accounts"]),
            str([a.get("id") for a in pull_open["credit_accounts"]]),
        )
        check(
            "B never sees A's carried-over debt",
            all(a["id"] != open_a for a in (await pull(client_b))["credit_accounts"]),
        )

        non_google = await client_a.post("/api/integrations/sheets/fetch", json={"url": "http://169.254.169.254/latest/meta-data"})
        check("the sheet proxy refuses non-Google hosts", non_google.status_code == 400, str(non_google.status_code))
        lookalike = await client_a.post("/api/integrations/sheets/fetch", json={"url": "https://docs.google.com.evil.com/spreadsheets/d/x/edit"})
        check("a lookalike host is refused too", lookalike.status_code == 400, str(lookalike.status_code))
        not_sheet = await client_a.post("/api/integrations/sheets/fetch", json={"url": "https://docs.google.com/document/d/x/edit"})
        check("a non-sheet Google link is refused", not_sheet.status_code == 400, str(not_sheet.status_code))
        anon_sheet = await client.post("/api/integrations/sheets/fetch", json={"url": "https://docs.google.com/spreadsheets/d/x/edit"})
        check("the sheet proxy needs a token", anon_sheet.status_code in (401, 403), str(anon_sheet.status_code))

        # ---------- auth walls ----------
        anon = await client.get("/api/sync/pull")
        check("pull without a token is refused", anon.status_code in (401, 403), str(anon.status_code))
        anon_push = await client.post("/api/sync/push", json={"events": []})
        check("push without a token is refused", anon_push.status_code in (401, 403), str(anon_push.status_code))
        forged = httpx.AsyncClient(
            transport=transport, base_url="http://testserver", timeout=30,
            headers={"Authorization": "Bearer not-a-real-jwt"},
        )
        forged_resp = await forged.get("/api/sync/pull")
        check("a forged token is refused", forged_resp.status_code == 401, str(forged_resp.status_code))

        # ---------- no tenant-less documents ----------
        untagged = []
        for name in TENANTED_COLLECTIONS:
            if name in ("subscriptions",):
                continue
            count = await db[name].count_documents({"tenant_id": {"$exists": False}})
            if count:
                untagged.append(f"{name}:{count}")
        check("every written document carries a tenant_id", not untagged, str(untagged))

        # ---------- bootstrap seed is safe to run on every boot ----------
        creds = {
            "username": "iso-bootstrap",
            "email": "bootstrap@example.test",
            "password": "BootstrapPass!1",
            "pin": "13579",
            "store_name": "Bootstrap Store",
            "currency_code": "USD",
            "super_admin": True,
        }
        first = await seed_admin(db, creds)
        second = await seed_admin(db, creds)
        seeded = await db.users.find_one({"username": creds["username"]})
        check("the seed creates the owner once", first == "seeded" and second == "skipped", f"{first}/{second}")
        check(
            "a repeat run does not duplicate the account",
            await db.users.count_documents({"username": creds["username"]}) == 1,
        )
        check("the seeded owner can log in", (await client.post(
            "/api/auth/login", json={"username": creds["email"], "password": creds["password"]}
        )).status_code == 200)
        check("the seeded owner is scoped to its own tenant", bool(seeded.get("tenant_id")))
        check("the seed grants super admin when asked", seeded.get("is_super_admin") is True)
        boot_doc = await db.settings.find_one({"_id": f"{seeded['tenant_id']}::MAIN"})
        check("the seed creates the store settings", boot_doc is not None)
        check(
            "the seed honours a non-Nigerian currency",
            boot_doc["currency_code"] == "USD" and boot_doc["currency_symbol"] == "$",
            str(boot_doc and [boot_doc["currency_code"], boot_doc["currency_symbol"]]),
        )
        check(
            "a repeat run does not duplicate the settings doc",
            await db.settings.count_documents({"tenant_id": seeded["tenant_id"]}) == 1,
        )
        check(
            "the seeded tenant gets a trial subscription",
            (await db.subscriptions.find_one({"tenant_id": seeded["tenant_id"]})) is not None,
        )
        # The operator may have changed the password since the first boot; a restart has
        # to leave it alone rather than re-seed the original.
        await db.users.update_one({"_id": seeded["_id"]}, {"$set": {"password_hash": hash_password("RotatedPass!2")}})
        await seed_admin(db, creds)
        check(
            "a reboot never resets a rotated password",
            verify_password("RotatedPass!2", (await db.users.find_one({"_id": seeded["_id"]}))["password_hash"]),
        )

        await client_a.aclose()
        await client_b.aclose()
        await forged.aclose()

    print(f"\n{PASS} passed, {FAIL} failed")
    await disconnect()
    return 1 if FAIL else 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(run()))
