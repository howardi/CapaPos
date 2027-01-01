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
import hashlib
import hmac
import json
import os
import sys
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any
from urllib.parse import quote

os.environ.setdefault("MONGO_URI", "mongodb://127.0.0.1:27017")
os.environ["MONGO_DB"] = os.environ.get("MONGO_DB", "uchpos_isolation")
os.environ["ENVIRONMENT"] = "development"
os.environ["JWT_SECRET"] = "isolation-test-secret-not-used-in-production"
# One reserved name, so the signup flow has something it must refuse to hand out.
RESERVED_ADMIN = "iso-reserved-root"
os.environ["SUPER_ADMIN_USERNAMES"] = RESERVED_ADMIN
# A fake key, purely so the billing routes get past their "provider not configured" guard and
# the tests can exercise the ownership checks that run before any call leaves the process.
PAYSTACK_KEY = "sk_test_isolation_key_never_used_anywhere_real"
os.environ["PAYSTACK_SECRET_KEY"] = PAYSTACK_KEY

# This suite wipes the database it runs against, so a hosted cluster must be unreachable
# from here no matter what MONGO_URI was passed.
if "mongodb+srv" in os.environ["MONGO_URI"] or "mongodb.net" in os.environ["MONGO_URI"]:
    raise SystemExit("Refusing to run the isolation test against a hosted MongoDB. Use a local scratch DB.")

sys.path.insert(0, ".")

import httpx  # noqa: E402

from app.db import connect, disconnect, ensure_indexes, get_db  # noqa: E402
from app.main import app  # noqa: E402
from app.routes.integrations import (  # noqa: E402
    SHEET_FETCH_MAX_BYTES,
    SHEET_FETCH_TIMEOUT,
    _google_sheet_id,
    _is_google_host,
)
from app.seed import seed_admin  # noqa: E402
from app.security import (  # noqa: E402
    LOGIN_LOCKOUT_SECONDS,
    LOGIN_MAX_ATTEMPTS,
    VERIFY_LOCKOUT_SECONDS,
    VERIFY_MAX_ATTEMPTS,
    VERIFY_WINDOW_SECONDS,
    hash_password,
    humanize_wait,
    verify_password,
)
from app.webhooks import (  # noqa: E402
    RECEIPT_DOWNLOADED,
    RECEIPT_SIGNED,
    receipt_event,
    webhook_target,
)

PASS = 0
FAIL = 0

SHARED_SKU = "ISO-CHG-01"
SHARED_BARCODE = "8801234500012"
SHARED_IMEI = "999999999999901"
# A well-formed sheet id (Google's are 44 characters), used only to prove what the proxy
# accepts and what it refuses — no request for it ever leaves the test process.
SHEET_ID = "1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms"
# A real 1×1 WebP, which is what the client actually sends after squeezing a photo to 160px.
TINY_WEBP = "data:image/webp;base64,UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAQAcJaQAA3AA/v89AAAA"

TENANTED_COLLECTIONS = (
    "users", "products", "serialized_units", "sales", "customers", "stock_ledger",
    "settings", "events", "audit_logs", "credit_accounts", "credit_payments",
    "vendor_credits", "vendor_credit_payments", "repair_tickets", "suppliers",
    "purchase_orders", "expenses", "cash_drawer_shifts", "transfers", "subscriptions",
    "creditor_payments", "warranty_claims", "riders", "billing_transactions", "google_token",
    "signature_links",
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
    # Lockout state is keyed on the test client's address, so a leftover row from a previous
    # run would make the first login attempt of this one already look locked.
    await db.login_attempts.delete_many({})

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

        # ---------- self-service profile picture ----------
        avatar = await client_b.patch("/api/auth/me", json={"avatar_url": TINY_WEBP})
        check("an owner can save their own photo", avatar.status_code == 200, str(avatar.status_code))
        check("the saved photo comes back on the profile", avatar.json()["avatar_url"] == TINY_WEBP)
        check(
            "the photo is stored on the owner row",
            (await db.users.find_one({"_id": b["user"]["id"]}))["avatar_url"] == TINY_WEBP,
        )
        relogin = await client.post(
            "/api/auth/login", json={"username": b["user"]["username"], "password": b["password"]}
        )
        check("login carries the photo to a till", relogin.json()["user"]["avatar_url"] == TINY_WEBP)
        oversized = await client_b.patch(
            "/api/auth/me", json={"avatar_url": "data:image/webp;base64," + "A" * 41000}
        )
        check("a photo over the sync budget is refused", oversized.status_code == 422, str(oversized.status_code))
        svg = await client_b.patch("/api/auth/me", json={"avatar_url": "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4="})
        check("a vector masquerading as a photo is refused", svg.status_code == 422, str(svg.status_code))
        remote = await client_b.patch("/api/auth/me", json={"avatar_url": "https://example.test/me.png"})
        check("a remote photo URL is refused", remote.status_code == 422, str(remote.status_code))
        empty = await client_b.patch("/api/auth/me", json={})
        check("an empty profile patch changes nothing", empty.status_code == 422, str(empty.status_code))
        check(
            "a refused photo leaves the stored one alone",
            (await db.users.find_one({"_id": b["user"]["id"]}))["avatar_url"] == TINY_WEBP,
        )
        sneaky = await client_b.patch("/api/auth/me", json={"avatar_url": TINY_WEBP, "id": a["user"]["id"]})
        check(
            "a profile patch can only reach its own row",
            sneaky.status_code == 200
            and (await db.users.find_one({"_id": a["user"]["id"]})).get("avatar_url", "") == "",
        )
        cleared = await client_b.patch("/api/auth/me", json={"avatar_url": None})
        check("an owner can remove their own photo", cleared.status_code == 200 and cleared.json()["avatar_url"] == "")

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

        # ---------- customer signature on a finished sale ----------
        sig_a = "data:image/png;base64," + "A" * 4096
        res_sig = await push(client_a, [event("sale_signature", "update", {
            "sale_id": sale_id_a,
            "receipt_no": sale_a["sale"]["receipt_no"],
            "customer_signature": sig_a,
            "customer_signed_at": ts(),
            "customer_signed_name": "Ada Obi",
        })])
        check("A signs its own sale", list(res_sig.values())[0]["status"] == "applied", str(list(res_sig.values())))
        signed = await db.sales.find_one({"_id": sale_id_a})
        check("the signature lands on the sale", signed["customer_signature"] == sig_a, str(signed)[:160])
        check(
            "signing leaves the money and status alone",
            float(signed["total"]) == 15000 and signed.get("status") != "returned",
            str({k: signed.get(k) for k in ("total", "status")}),
        )
        res_sig_b = await push(client_b, [event("sale_signature", "update", {
            "sale_id": sale_id_a,
            "customer_signature": sig_a,
            "customer_signed_at": ts(),
        })])
        check("B cannot sign A's sale", list(res_sig_b.values())[0]["status"] == "conflict", str(list(res_sig_b.values())))
        after_foreign = await db.sales.find_one({"_id": sale_id_a})
        check("the rejected signature never reached A's record", after_foreign["customer_signature"] == sig_a)
        res_sig_big = await push(client_a, [event("sale_signature", "update", {
            "sale_id": sale_id_a,
            "customer_signature": "data:image/png;base64," + "B" * 60000,
        })])
        check("an oversized signature is refused", list(res_sig_big.values())[0]["status"] == "conflict", str(list(res_sig_big.values())))
        res_sig_html = await push(client_a, [event("sale_signature", "update", {
            "sale_id": sale_id_a,
            "customer_signature": "data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==",
        })])
        check("a non-image payload is refused", list(res_sig_html.values())[0]["status"] == "conflict", str(list(res_sig_html.values())))
        res_sig_svg = await push(client_a, [event("sale_signature", "update", {
            "sale_id": sale_id_a,
            "customer_signature": "data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+",
        })])
        check(
            "an SVG mark is refused as markup rather than pixels",
            list(res_sig_svg.values())[0]["status"] == "conflict",
            str(list(res_sig_svg.values())),
        )
        still_signed = await db.sales.find_one({"_id": sale_id_a})
        check(
            "refused signatures left the accepted mark intact",
            still_signed["customer_signature"] == sig_a and still_signed["customer_signed_name"] == "Ada Obi",
        )
        pull_a4 = await pull(client_a)
        check(
            "A's pull hands the signature back to other tills",
            any(s.get("customer_signature") == sig_a for s in pull_a4["sales"]),
        )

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

        # ---------- owner-only staff management ----------
        # Password resets, PIN resets, suspensions and removals each hand over or withdraw a real
        # person's keys, so they must answer 403 to the staff they are about and 404 to a stranger
        # store. Charlie is a third tenant on purpose: these cases really do suspend and delete
        # accounts, and Alpha's staff roster — which later sections count and log into — stays intact.
        from fastapi import HTTPException  # noqa: PLC0415
        from app.security import verify_pin as pin_matches  # noqa: PLC0415
        from app.routes.users import _guard_last_owner  # noqa: PLC0415

        char = await register_store(client, "Charlie", "1357")
        tenant_c = (await db.users.find_one({"_id": char["user"]["id"]}))["tenant_id"]
        owner_c = char["user"]["id"]
        client_c = httpx.AsyncClient(
            transport=transport, base_url="http://testserver", timeout=30,
            headers={"Authorization": f"Bearer {char['access_token']}"},
        )
        mgr_new = await client_c.post("/api/auth/users", json={
            "username": f"iso-charlie-mgr-{uuid.uuid4().hex[:8]}",
            "display_name": "Charlie Manager", "role": "store_manager",
            "password": "MgrPass123", "pin": "2468",
        })
        cash_new = await client_c.post("/api/auth/users", json={
            "username": f"iso-charlie-cash-{uuid.uuid4().hex[:8]}",
            "display_name": "Charlie Cashier", "role": "cashier",
            "password": "CashPass123", "pin": "1122",
        })
        check("Charlie can hire a manager and a cashier",
              mgr_new.status_code == 201 and cash_new.status_code == 201,
              f"{mgr_new.status_code}/{cash_new.status_code}")
        mgr_id, mgr_name = mgr_new.json()["id"], mgr_new.json()["username"]
        cash_id, cash_name = cash_new.json()["id"], cash_new.json()["username"]
        mgr_login = await client.post("/api/auth/login", json={"username": mgr_name, "password": "MgrPass123"})
        cash_login = await client.post("/api/auth/login", json={"username": cash_name, "password": "CashPass123"})
        check("both new staff sign in", mgr_login.status_code == 200 and cash_login.status_code == 200,
              f"{mgr_login.status_code}/{cash_login.status_code}")
        client_mgr_c = httpx.AsyncClient(
            transport=transport, base_url="http://testserver", timeout=30,
            headers={"Authorization": f"Bearer {mgr_login.json()['access_token']}"},
        )
        client_cash_c = httpx.AsyncClient(
            transport=transport, base_url="http://testserver", timeout=30,
            headers={"Authorization": f"Bearer {cash_login.json()['access_token']}"},
        )

        for who, actor in (("cashier", client_cash_c), ("store manager", client_mgr_c)):
            pw = await actor.patch(f"/api/auth/users/{cash_id}/password", json={"password": "Hijacked123"})
            check(f"a {who} cannot reset a colleague's password", pw.status_code == 403, str(pw.status_code))
            pn = await actor.patch(f"/api/auth/users/{cash_id}/pin", json={"pin": "0000"})
            check(f"a {who} cannot reset a colleague's PIN", pn.status_code == 403, str(pn.status_code))
            st = await actor.patch(f"/api/auth/users/{cash_id}/status", json={"active": False})
            check(f"a {who} cannot suspend a colleague", st.status_code == 403, str(st.status_code))
            rm = await actor.delete(f"/api/auth/users/{cash_id}")
            check(f"a {who} cannot remove a colleague", rm.status_code == 403, str(rm.status_code))
            up = await actor.patch(f"/api/auth/users/{cash_id}", json={"role": "owner_admin"})
            check(f"a {who} cannot promote themselves to owner", up.status_code == 403, str(up.status_code))
            ls = await actor.get("/api/auth/users")
            check(f"a {who} cannot read the staff roster", ls.status_code == 403, str(ls.status_code))
            hire = await actor.post("/api/auth/users", json={
                "username": uid("iso-charlie-ghost"), "display_name": "Ghost", "role": "cashier",
                "password": "GhostPass123", "pin": "8080",
            })
            check(f"a {who} cannot hire staff", hire.status_code == 403, str(hire.status_code))
        untouched = await db.users.find_one({"_id": cash_id})
        check("none of those calls changed the cashier",
              untouched["active"] is True and not untouched.get("deleted") and untouched["role"] == "cashier",
              str({k: untouched.get(k) for k in ("active", "deleted", "role")}))
        check("no ghost account was created",
              await db.users.count_documents({"display_name": "Ghost"}) == 0)

        # ---------- another store cannot manage these accounts ----------
        foreign_before = await db.users.find_one({"_id": cash_id})
        x_pw = await client_a.patch(f"/api/auth/users/{cash_id}/password", json={"password": "Stolen123"})
        check("A cannot reset a password in Charlie's store", x_pw.status_code == 404, str(x_pw.status_code))
        x_pn = await client_a.patch(f"/api/auth/users/{cash_id}/pin", json={"pin": "9999"})
        check("A cannot reset a PIN in Charlie's store", x_pn.status_code == 404, str(x_pn.status_code))
        x_st = await client_a.patch(f"/api/auth/users/{cash_id}/status", json={"active": False})
        check("A cannot suspend Charlie's staff", x_st.status_code == 404, str(x_st.status_code))
        x_rm = await client_a.delete(f"/api/auth/users/{cash_id}")
        check("A cannot remove Charlie's staff", x_rm.status_code == 404, str(x_rm.status_code))
        x_up = await client_a.patch(f"/api/auth/users/{mgr_id}", json={"role": "cashier"})
        check("A cannot re-role Charlie's manager", x_up.status_code == 404, str(x_up.status_code))
        after_x = await db.users.find_one({"_id": cash_id})
        check("the foreign account kept its PIN hash",
              after_x["pin_hash"] == foreign_before["pin_hash"] and after_x["pin_salt"] == foreign_before["pin_salt"])
        check("the foreign account kept its password",
              verify_password("CashPass123", after_x["password_hash"]))
        check("the foreign account is neither suspended nor tombstoned",
              after_x["active"] is True and not after_x.get("deleted"))
        alpha_cash = await db.users.find_one({"tenant_id": tenant_a, "role": "cashier"})
        rev = await client_c.delete(f"/api/auth/users/{alpha_cash['_id']}")
        check("Charlie cannot remove a stranger store's cashier", rev.status_code == 404, str(rev.status_code))
        check("the stranger cashier is intact",
              (await db.users.find_one({"_id": alpha_cash["_id"]}))["active"] is True)
        list_c = (await client_c.get("/api/auth/users")).json()
        check("Charlie's roster holds only Charlie's staff",
              {u["id"] for u in list_c} == {owner_c, mgr_id, cash_id}, str(list_c))
        check("the roster read carries no PIN hash", all("pin_hash" not in u for u in list_c), str(list_c)[:200])

        # ---------- resetting a password ends the sessions it was issued to ----------
        cash_before = await db.users.find_one({"_id": cash_id})
        reset_pw = await client_c.patch(f"/api/auth/users/{cash_id}/password", json={"password": "FreshPass456"})
        check("the owner can set a new password", reset_pw.status_code == 200, str(reset_pw.json()))
        check("the reset answer names the account", reset_pw.json()["ok"] is True
              and reset_pw.json()["user"]["id"] == cash_id, str(reset_pw.json())[:200])
        check("the reset answer ships no PIN material",
              "pin_hash" not in str(reset_pw.json()) and "password" not in str(reset_pw.json()),
              str(reset_pw.json())[:200])
        me_old = await client_cash_c.get("/api/auth/me")
        check("a password reset ends the running session", me_old.status_code == 401, str(me_old.status_code))
        ref_old = await client.post("/api/auth/refresh", json={"refresh_token": cash_login.json()["refresh_token"]})
        check("a password retires the refresh token with it", ref_old.status_code == 401, str(ref_old.status_code))
        old_login = await client.post("/api/auth/login", json={"username": cash_name, "password": "CashPass123"})
        check("the replaced password no longer signs in", old_login.status_code == 401, str(old_login.status_code))
        new_login = await client.post("/api/auth/login", json={"username": cash_name, "password": "FreshPass456"})
        check("the new password signs in", new_login.status_code == 200, str(new_login.status_code))
        client_cash2 = httpx.AsyncClient(
            transport=transport, base_url="http://testserver", timeout=30,
            headers={"Authorization": f"Bearer {new_login.json()['access_token']}"},
        )
        check("the reset left the PIN alone",
              (await db.users.find_one({"_id": cash_id}))["pin_hash"] == cash_before["pin_hash"])
        check("the reset stamped the account",
              (await db.users.find_one({"_id": cash_id}))["auth_version"] == 1,
              str((await db.users.find_one({"_id": cash_id})).get("auth_version")))

        # ---------- resetting a PIN is announced, never shipped ----------
        reset_pin = await client_c.patch(f"/api/auth/users/{cash_id}/pin", json={"pin": "334455"})
        check("the owner can re-key a till PIN", reset_pin.status_code == 200, str(reset_pin.json()))
        check("the PIN reset answer ships no hash", "pin_hash" not in str(reset_pin.json()), str(reset_pin.json())[:200])
        pin_doc = await db.users.find_one({"_id": cash_id})
        check("the new PIN is what the stored hash accepts",
              pin_matches("334455", pin_doc["pin_salt"], pin_doc["pin_hash"]))
        check("the replaced PIN no longer matches",
              not pin_matches("1122", pin_doc["pin_salt"], pin_doc["pin_hash"]))
        check("the PIN reset is stamped so tills can notice",
              pin_doc["pin_updated_at"] > cash_before["pin_updated_at"],
              f"{cash_before['pin_updated_at']} -> {pin_doc['pin_updated_at']}")
        short_pin = await client_c.patch(f"/api/auth/users/{cash_id}/pin", json={"pin": "12"})
        check("a 2-digit PIN is refused", short_pin.status_code == 422, str(short_pin.status_code))
        long_pin = await client_c.patch(f"/api/auth/users/{cash_id}/pin", json={"pin": "1234567"})
        check("a 7-digit PIN is refused", long_pin.status_code == 422, str(long_pin.status_code))
        check("a refused PIN left the good one in place",
              (await db.users.find_one({"_id": cash_id}))["pin_updated_at"] == pin_doc["pin_updated_at"])
        pull_c = await pull(client_c)
        own_row = next((u for u in pull_c["users"] if u["id"] == cash_id), None)
        check("the owner's pull hands the staff roster to tills", own_row is not None, str(pull_c["users"])[:200])
        check("the pull announces the PIN reset",
              own_row is not None and own_row.get("pin_updated_at") == pin_doc["pin_updated_at"], str(own_row))
        check("the pull carries no PIN hash",
              own_row is not None and "pin_hash" not in own_row and not own_row.get("pin_salt"), str(own_row))

        # ---------- suspending blocks online sign-in, offline unlock and live tokens ----------
        mgr_before = await db.users.find_one({"_id": mgr_id})
        susp = await client_c.patch(f"/api/auth/users/{mgr_id}/status", json={"active": False})
        check("the owner can suspend a manager", susp.status_code == 200, str(susp.json()))
        check("the suspension is reported back", susp.json()["user"]["active"] is False, str(susp.json())[:200])
        live_mgr = await client_mgr_c.get("/api/auth/me")
        check("a suspended account's live token stops working", live_mgr.status_code in (401, 403), str(live_mgr.status_code))
        mgr_relogin = await client.post("/api/auth/login", json={"username": mgr_name, "password": "MgrPass123"})
        check("a suspended account cannot sign in online", mgr_relogin.status_code == 403, str(mgr_relogin.status_code))
        char_relogin = await client.post("/api/auth/login", json={"username": char["user"]["username"], "password": char["password"]})
        check("the owner signs in after suspending staff", char_relogin.status_code == 200, str(char_relogin.status_code))
        revoked = next((u for u in char_relogin.json()["offline_users"] if u["id"] == mgr_id), None)
        check("login names the suspended manager in the offline payload", revoked is not None,
              str([u["id"] for u in char_relogin.json()["offline_users"]]))
        check("the revoked offline row hands back no PIN material",
              revoked is not None and revoked["pin_hash"] == "" and revoked["pin_salt"] == ""
              and revoked["active"] is False, str(revoked))
        pull_c2 = await pull(client_c)
        susp_row = next((u for u in pull_c2["users"] if u["id"] == mgr_id), None)
        check("the pull marks the manager inactive", susp_row is not None and susp_row["active"] is False, str(susp_row))
        susp_pull_cash = await pull(client_cash2)
        flags_row = next((u for u in susp_pull_cash["users"] if u["id"] == mgr_id), None)
        check("a cashier's pull learns who to stop unlocking",
              flags_row is not None and flags_row["active"] is False, str(susp_pull_cash["users"]))
        check("a cashier gets flags only, never the roster",
              flags_row is not None and "display_name" not in flags_row and "username" not in flags_row
              and all(u["id"] != owner_c for u in susp_pull_cash["users"]), str(susp_pull_cash["users"]))
        restore = await client_c.patch(f"/api/auth/users/{mgr_id}/status", json={"active": True})
        check("the owner can lift a suspension", restore.status_code == 200 and restore.json()["user"]["active"] is True,
              str(restore.json())[:200])
        mgr_back = await client.post("/api/auth/login", json={"username": mgr_name, "password": "MgrPass123"})
        check("the restored manager signs in again", mgr_back.status_code == 200, str(mgr_back.status_code))
        check("suspending never touched the manager's credentials",
              (await db.users.find_one({"_id": mgr_id}))["pin_hash"] == mgr_before["pin_hash"]
              and (await db.users.find_one({"_id": mgr_id}))["password_hash"] == mgr_before["password_hash"])

        # ---------- removing a tombstones the account instead of erasing it ----------
        remove = await client_c.delete(f"/api/auth/users/{cash_id}")
        check("the owner can remove a staff account", remove.status_code == 200, str(remove.json()))
        check("the removal ships no credentials", "pin_hash" not in str(remove.json()), str(remove.json())[:200])
        tomb = await db.users.find_one({"_id": cash_id})
        check("removal tombstones rather than deletes", tomb.get("deleted") is True and tomb["active"] is False,
              str({k: tomb.get(k) for k in ("deleted", "active")}))
        check("the tombstone keeps the name history needs", tomb["display_name"] == "Charlie Cashier")
        check("a tombstone cannot be signed in with",
              "password_hash" not in tomb and tomb.get("pin_hash", "") == "" and tomb.get("pin_salt", "") == "")
        check("the tombstone records when", bool(tomb.get("deleted_at")), str(tomb.get("deleted_at")))
        roster_after = (await client_c.get("/api/auth/users")).json()
        check("a removed account leaves the staff roster", cash_id not in {u["id"] for u in roster_after}, str(roster_after))
        check("the removed account's doc still exists for reports",
              await db.users.count_documents({"_id": cash_id}) == 1)
        re_login_dead = await client.post("/api/auth/login", json={"username": cash_name, "password": "FreshPass456"})
        check("a removed account cannot sign in", re_login_dead.status_code in (401, 403), str(re_login_dead.status_code))
        dead_call = await client_cash2.get("/api/auth/me")
        check("a removed account's live token stops working", dead_call.status_code in (401, 403), str(dead_call.status_code))
        again = await client_c.delete(f"/api/auth/users/{cash_id}")
        check("removing an already removed account is a 404", again.status_code == 404, str(again.status_code))
        pull_c3 = await pull(client_c)
        tomb_row = next((u for u in pull_c3["users"] if u["id"] == cash_id), None)
        check("the pull hands the tombstone to tills so they can strike the name", tomb_row is not None,
              str([u["id"] for u in pull_c3["users"]]))
        check("the tombstone row says deleted and carries no hash",
              tomb_row is not None and tomb_row.get("deleted") is True and "pin_hash" not in tomb_row, str(tomb_row))

        # ---------- an owner cannot write the store out of its own keys ----------
        self_off = await client_c.patch(f"/api/auth/users/{owner_c}/status", json={"active": False})
        check("an owner cannot disable their own account", self_off.status_code == 400, str(self_off.json()))
        self_rm = await client_c.delete(f"/api/auth/users/{owner_c}")
        check("an owner cannot remove their own account", self_rm.status_code == 400, str(self_rm.json()))
        self_demote = await client_c.patch(f"/api/auth/users/{owner_c}", json={"role": "cashier"})
        check("an owner cannot demote their own account", self_demote.status_code == 400, str(self_demote.json()))
        check("every refusal left Charlie owned",
              await db.users.count_documents({
                  "tenant_id": tenant_c, "role": "owner_admin", "active": {"$ne": False}, "deleted": {"$ne": True},
              }) == 1)
        # The last-owner ceiling itself is unreachable over HTTP today — whoever gets past the role
        # gate is an active owner, so they are always the survivor the guard counts. Pinned at the
        # function level so the behaviour is already there the day another path can reach it.
        sole_owner = await db.users.find_one({"_id": owner_c})
        try:
            await _guard_last_owner(db, tenant_c, sole_owner, "disabled")
            check("the guard refuses to leave a store ownerless", False, "no 409 raised")
        except HTTPException as exc:
            check("the guard refuses to leave a store ownerless",
                  exc.status_code == 409 and "last active owner" in str(exc.detail), str(exc.detail))
        promote = await client_c.patch(f"/api/auth/users/{mgr_id}", json={"role": "owner_admin"})
        check("an owner can promote a second admin first", promote.status_code == 200, str(promote.json())[:200])
        check("with two owners the guard stands down",
              await _guard_last_owner(db, tenant_c, sole_owner, "disabled") is None)
        step_down = await client_c.patch(f"/api/auth/users/{mgr_id}", json={"role": "store_manager"})
        check("the second owner may step down while one remains", step_down.status_code == 200, str(step_down.json())[:200])

        # ---------- every key change is on the immutable trail ----------
        trail = await db.audit_logs.find({"tenant_id": tenant_c}).to_list(300)
        by_action: dict[str, list[dict[str, Any]]] = {}
        for entry in trail:
            by_action.setdefault(entry["action"], []).append(entry)
        for action, target in (
            ("user_password_reset", cash_id),
            ("user_pin_reset", cash_id),
            ("user_status_changed", mgr_id),
            ("user_deleted", cash_id),
        ):
            rows = by_action.get(action, [])
            check(f"the audit trail holds a {action}", any(r["entity_id"] == target for r in rows), str(rows)[:200])
        del_row = next((r for r in by_action.get("user_deleted", []) if r["entity_id"] == cash_id), {})
        check("the audit entry names who did it", del_row.get("actor_id") == owner_c, str(del_row)[:200])
        check("the audit entry names the actor for a human", bool(del_row.get("actor_name")), str(del_row)[:200])
        check("the audit entry is timestamped", bool(del_row.get("created_at")))
        check("the audit entry shows the before and after state",
              del_row.get("before", {}).get("deleted") in (None, False) and del_row.get("after", {}).get("deleted") is True,
              str({k: del_row.get(k) for k in ("before", "after")})[:220])
        check("the suspension records why",
              any(r.get("reason") == "Suspended by store owner" for r in by_action.get("user_status_changed", [])),
              str([r.get("reason") for r in by_action.get("user_status_changed", [])]))
        check("no audit row leaks PIN material", "pin_hash" not in str(trail) and "pin_salt" not in str(trail),
              str(trail)[:200])
        check("no audit row leaks a password hash", "password_hash" not in str(trail))
        check("the other store's trail stayed clean",
              await db.audit_logs.count_documents({"tenant_id": tenant_a, "entity_id": {"$in": [cash_id, mgr_id]}}) == 0)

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

        # ---------- what a stranger holding the receipt QR may read ----------
        # The printed code lands on a customer's phone camera, so this sale deliberately carries
        # everything the shop keeps private — a contactable buyer, an address, the cashier's name,
        # cost prices and the raw IMEI — to prove none of it survives the public endpoint.
        qr_unit = uid("uni")
        qr_imei = str(uuid.uuid4().int)[:15]
        res_qr_unit = await push(client_a, [event("serialized_unit", "create", {
            **unit_doc(qr_unit),
            "brand": "Samsung", "model": "Samsung Galaxy S22 Ultra 256GB",
            # serial_number is unique per tenant even when blank, so this one gets its own.
            "imei_1": qr_imei, "serial_number": f"ISO-SN-{uuid.uuid4().hex[:8].upper()}",
            "cost_price": 500000, "selling_price": 829500,
        })])
        check("A stocks the device the QR sale carries", list(res_qr_unit.values())[0]["status"] == "applied",
              str(list(res_qr_unit.values())))
        qr_prod, qr_sku = uid("prd"), f"ISO-QR-{uuid.uuid4().hex[:6].upper()}"
        res_qr_prod = await push(client_a, [event("product", "create", {
            **product_doc(qr_prod), "sku": qr_sku, "barcode": "",
            "name": "Isolation Test Case", "category": "Cases",
        })])
        check("A stocks the accessory the QR sale carries", list(res_qr_prod.values())[0]["status"] == "applied",
              str(list(res_qr_prod.values())))
        qr_sale = uid("sal")
        qr_receipt = f"ISO-QR-{uuid.uuid4().hex[:6].upper()}"
        res_qr_sale = await push(client_a, [event("sale", "create", {"sale": {
            "id": qr_sale, "receipt_no": qr_receipt, "branch_id": "MAIN",
            "customer_name": "Ada QR", "customer_phone": "08033334444",
            "delivery_address": "12 Marina Road, Lagos", "rider_name": "Bola",
            "sold_by_name": "Cashier One",
            "items": [
                {"type": "serialized", "entity_id": qr_unit, "qty": 1,
                 "name": "Samsung Samsung Galaxy S22 Ultra 256GB", "unit_price": 829500,
                 "line_total": 829500, "serial_or_sku": qr_imei, "warranty_months": 12},
                {"type": "accessory", "entity_id": qr_prod, "qty": 2, "name": "Isolation Test Case",
                 "unit_price": 3000, "line_total": 6000, "serial_or_sku": qr_sku},
            ],
            "subtotal": 835500, "discount": 0, "total": 835500,
            "payments": [{"method": "Cash", "amount": 835500}], "payment_status": "paid",
            "created_at": ts(-30), "updated_at": ts(),
        }})])
        check("the QR sale applies", list(res_qr_sale.values())[0]["status"] == "applied",
              str(list(res_qr_sale.values())))
        qr_body = await client.get(f"/api/verify/{qr_receipt}")
        check("a stranger's phone verifies with no session at all", qr_body.status_code == 200, str(qr_body.status_code))
        if qr_body.status_code == 200:
            v = qr_body.json()
            published = json.dumps(v, sort_keys=True)
            check("verify names the branch that rang the sale up",
                  v["store"].get("branch_name") == "Main Branch", str(v["store"])[:220])
            check("verify states the shop's own warranty cover",
                  bool(v["store"].get("warranty_terms")), str(v["store"])[:220])
            check("verify carries the paid total", float(v["total"]) == 835500, str(v["total"]))
            device = next(i for i in v["items"] if i.get("unit"))
            check("verify publishes only a masked IMEI",
                  device["identifier"] == f"****{qr_imei[-4:]}", str(device["identifier"]))
            check("verify keeps the specs a buyer recognises",
                  device["unit"] == {"brand": "Samsung", "model": "Samsung Galaxy S22 Ultra 256GB",
                                     "storage": "128GB", "color": "Black", "condition": "Brand New"},
                  str(device["unit"]))
            check("verify answers the warranty question per item",
                  device["warranty"]["status"] == "active", str(device["warranty"]))
            accessory = next(i for i in v["items"] if not i.get("unit"))
            check("verify leaves a catalogue SKU readable", accessory["identifier"] == qr_sku, str(accessory))
            for secret in (qr_imei, "08033334444", "Ada QR", "Marina Road", "Cashier One",
                           "cost_price", "margin", "_id", "pin_hash", "500000", "email"):
                check(f"verify never publishes {secret}", secret not in published, published[:220])

        # ---------- the same slip, carried by somebody else's phone ----------
        # The number is the only credential this route accepts, and a phone hands it over altered: a
        # scanner that lower-cases, a clipboard that appends a newline, an address bar that never
        # decoded the QR generator's escapes. Each used to be a hard 404 for a receipt that exists,
        # and each one also charged the caller a step toward a cooldown they had not earned.
        for shape, label in (
            (qr_receipt.lower(), "a lower-cased scan"),
            (f"  {qr_receipt}\n", "a pasted number with a line break"),
            (f"{qr_receipt} ", "a number with a trailing space"),
            ("%20" + qr_receipt + "%0A", "an address that kept its percent-encoding"),
        ):
            # Escaped on the way out the way a browser escapes it on the way in: a raw newline is not a
            # legal URL, so the server is handed `%0A` and has to arrive back at the same slip.
            resp = await client.get(f"/api/verify/{quote(shape, safe='')}")
            check(f"{label} still finds the receipt", resp.status_code == 200, str(resp.status_code))
            if resp.status_code == 200:
                check(f"{label} still names the owning store",
                      resp.json()["store"]["name"] == "Alpha Renamed", str(resp.json()["store"])[:120])

        # A legacy export that stamped `receipt_code` instead of `receipt_no` is still the shop's own
        # sale, so the public page reads it too. Inserted directly, because no current till writes it.
        legacy_receipt = f"ISO-LEGACY-{uuid.uuid4().hex[:6].upper()}"
        legacy_id = f"{qr_sale}-legacy"
        legacy_doc = await db.sales.find_one({"_id": qr_sale})
        if legacy_doc:
            legacy_doc.pop("_id", None)
            legacy_doc.pop("receipt_no", None)
            legacy_doc["receipt_code"] = legacy_receipt.lower()
            await db.sales.insert_one({**legacy_doc, "_id": legacy_id, "id": legacy_id})
            found = await client.get(f"/api/verify/{legacy_receipt}")
            check("a legacy receipt_code row verifies", found.status_code == 200, str(found.status_code))
            check("the legacy row answers with the number as stored",
                  found.status_code == 200 and found.json()["receipt_no"] == legacy_receipt.lower(),
                  str(found.json())[:120] if found.status_code == 200 else "")
            await db.sales.delete_one({"_id": legacy_id})

        # Tolerance is for *carriage*, never for guessing. A prefix, a suffix and a stranger's number
        # must still be refused, or widening the lookup has quietly traded the privacy guard away.
        for shape, label in (
            (qr_receipt[:-3], "a truncated number"),
            (f"{qr_receipt}X", "an extended number"),
            (f"ISO-QR-{uuid.uuid4().hex[:6].upper()}", "an unknown number"),
        ):
            resp = await client.get(f"/api/verify/{shape}")
            check(f"{label} is still refused", resp.status_code == 404, str(resp.status_code))

        # ---------- a cancelled sale answers as a cancelled sale ----------
        # The number on the paper stays genuine after the goods go back, so the page must not call it
        # invalid. One word carries the difference, and it is the only field the payload gained —
        # the staff note behind a voiding can name a cashier, so it stays server-side.
        status_sale = uid("sal")
        status_receipt = f"ISO-ST-{uuid.uuid4().hex[:6].upper()}"
        await db.sales.insert_one({
            "_id": status_sale, "id": status_sale, "tenant_id": tenant_a, "branch_id": "MAIN",
            "receipt_no": status_receipt, "items": [], "total": 5000,
            "created_at": ts(), "updated_at": ts(),
        })
        live = await client.get(f"/api/verify/{status_receipt}")
        live_body = live.json() if live.status_code == 200 else {}
        check("a sale that still stands says so",
              live.status_code == 200 and live_body.get("status") == "valid",
              f"{live.status_code} {live_body.get('status')}")
        check("the public payload gained one field and no more",
              set(live_body) == {"store", "receipt_no", "status", "purchased_at", "currency_symbol",
                                 "total", "signed_name", "signed_at", "items"},
              str(sorted(live_body)))
        await db.sales.update_one({"_id": status_sale}, {"$set": {"status": "returned"}})
        off_page = await client.get(f"/api/verify/{status_receipt}")
        check("a returned slip is not a refusal", off_page.status_code == 200, str(off_page.status_code))
        check("a returned slip says the items went back",
              (off_page.json() or {}).get("status") == "returned", str(off_page.json())[:120])
        await db.sales.update_one({"_id": status_sale}, {"$set": {
            "voided": True, "void_reason": "Manager note naming Cashier One",
        }})
        voided = await client.get(f"/api/verify/{status_receipt}")
        void_body = voided.json() if voided.status_code == 200 else {}
        check("a voided slip says the store cancelled it", void_body.get("status") == "voided",
              f"{voided.status_code} {str(void_body)[:120]}")
        check("why the staff voided a sale never reaches the buyer",
              "void_reason" not in json.dumps(void_body, default=str)
              and "Manager note" not in json.dumps(void_body, default=str), str(void_body)[:220])
        await db.sales.delete_one({"_id": status_sale})

        # ---------- the relaxed budget ----------
        # Ten misses was the login rule, on an endpoint whose whole audience is customers fumbling with
        # thermal paper behind one carrier NAT address. The relaxation is the fix, so it is measured:
        # the old threshold must no longer be enough to cool anyone off, and the new cooldown must be
        # a minute rather than the fifteen minutes a stolen password deserves.
        check("the public band is wider than a login's", VERIFY_MAX_ATTEMPTS > LOGIN_MAX_ATTEMPTS,
              f"{VERIFY_MAX_ATTEMPTS} vs {LOGIN_MAX_ATTEMPTS}")
        check("the public cooldown is shorter than a login's",
              VERIFY_LOCKOUT_SECONDS < LOGIN_LOCKOUT_SECONDS,
              f"{VERIFY_LOCKOUT_SECONDS}s vs {LOGIN_LOCKOUT_SECONDS}s")
        check("the public window is stated in seconds", VERIFY_WINDOW_SECONDS > 0, str(VERIFY_WINDOW_SECONDS))
        check("the wait is written in words a customer reads",
              humanize_wait(45) == "45 seconds" and humanize_wait(60) == "about 1 minute"
              and humanize_wait(803) == "about 14 minutes" and humanize_wait(1) == "a moment",
              f"{humanize_wait(45)!r} {humanize_wait(60)!r} {humanize_wait(803)!r}")

        await db.login_attempts.delete_many({"_id": {"$regex": "^verify:"}})
        for _ in range(LOGIN_MAX_ATTEMPTS):
            await client.get(f"/api/verify/NO-SUCH-{uuid.uuid4().hex[:8].upper()}")
        fumbled_ten = await db.login_attempts.find_one({"_id": {"$regex": "^verify:"}}) or {}
        check("ten fumbles at different numbers is one short of a public cooldown",
              int(fumbled_ten.get("count") or 0) == LOGIN_MAX_ATTEMPTS and not fumbled_ten.get("locked_until"),
              str(fumbled_ten))
        survived = await client.get(f"/api/verify/{qr_receipt}")
        check("the old login threshold no longer cools the public page off",
              survived.status_code == 200, str(survived.status_code))

        # A buyer who taps reload has fumbled once, not twice. The same number arriving a second later
        # must cost the same single step, or the page punishes a slow connection instead of a guesser.
        await db.login_attempts.delete_many({"_id": {"$regex": "^verify:"}})
        fumbled = f"ISO-FUMBLE-{uuid.uuid4().hex[:6].upper()}"
        for _ in range(LOGIN_MAX_ATTEMPTS):
            await client.get(f"/api/verify/{fumbled}")
        bucket = await db.login_attempts.find_one({"_id": {"$regex": "^verify:"}}) or {}
        check("reload on one bad number is not ten attempts",
              int(bucket.get("count") or 0) <= 2, str(bucket))
        reopened_after_fumble = await client.get(f"/api/verify/{qr_receipt}")
        check("reload on one bad number leaves the real receipt readable",
              reopened_after_fumble.status_code == 200, str(reopened_after_fumble.status_code))
        check("a number that resolves empties the budget rather than serving a cooldown",
              await db.login_attempts.find_one({"_id": {"$regex": "^verify:"}}) is None,
              str(await db.login_attempts.find_one({"_id": {"$regex": "^verify:"}})))

        # ---------- one address, one budget ----------
        # A carrier hands a whole street the same exit address, so the budget is keyed on the address
        # the proxy reported rather than on the deployment. Two addresses must not share a cooldown —
        # and the throttle still has to bite the one that is actually walking the space.
        carrier_one = {"x-forwarded-for": "102.90.116.208, 10.0.0.1"}
        carrier_two = {"x-forwarded-for": "102.88.113.237, 10.0.0.2"}
        await db.login_attempts.delete_many({"_id": {"$regex": "^verify:"}})
        for _ in range(VERIFY_MAX_ATTEMPTS):
            await client.get(f"/api/verify/NO-SUCH-{uuid.uuid4().hex[:8].upper()}", headers=carrier_one)
        cooled = await client.get(f"/api/verify/{qr_receipt}", headers=carrier_one)
        neighbour = await client.get(f"/api/verify/{qr_receipt}", headers=carrier_two)
        check("an address that walked the space is refused", cooled.status_code == 429, str(cooled.status_code))
        check("the neighbour behind a different address is not", neighbour.status_code == 200,
              str(neighbour.status_code))
        check("the cooldown a customer is told about is a minute at most",
              int(cooled.headers.get("retry-after") or 9999) <= VERIFY_LOCKOUT_SECONDS,
              str(cooled.headers.get("retry-after")))
        check("the refusal counts down rather than restarting",
              int(cooled.headers.get("retry-after") or 0) > 0, str(cooled.headers))
        if cooled.status_code == 429:
            wait_words = str(cooled.json().get("detail", ""))
            check("the refusal names the wait in words", "about 1 minute" in wait_words, wait_words)
            check("the refusal never quotes a raw second-count at a customer",
                  " 803 seconds" not in wait_words and " 900 seconds" not in wait_words, wait_words)
        await db.login_attempts.delete_many({"_id": {"$regex": "^verify:"}})
        recovered = await client.get(f"/api/verify/{qr_receipt}", headers=carrier_one)
        check("the cooled address reads its receipt again the moment the minute passes",
              recovered.status_code == 200, str(recovered.status_code))

        # ---------- a code two stores minted is a code nobody verifies ----------
        twin = await db.sales.find_one({"_id": qr_sale})
        if twin:
            # Serving whichever row Mongo happened to yield first decides whose receipt this buyer sees,
            # so a number answering to more than one sale publishes nothing. Neither the neighbour's
            # collision nor the shop's own doubled slip is charged to the caller's budget.
            for clash_with, label in ((tenant_a, "a doubled slip in one store"), ("other-tenant", "two stores")):
                twin["_id"] = twin["id"] = uid("sal")
                twin["tenant_id"] = clash_with
                await db.sales.insert_one(twin)
                clash = await client.get(f"/api/verify/{qr_receipt}")
                check(f"{label} under one number publishes nothing", clash.status_code == 404,
                      str(clash.status_code))
                check(f"{label} costs the buyer no wait",
                      await db.login_attempts.find_one({"_id": {"$regex": "^verify:"}}) is None,
                      str(await db.login_attempts.find_one({"_id": {"$regex": "^verify:"}})))
                await db.sales.delete_one({"_id": twin["_id"]})

            # ---------- the guessing budget ----------
            for _ in range(VERIFY_MAX_ATTEMPTS):
                await client.get(f"/api/verify/NO-SUCH-{uuid.uuid4().hex[:8].upper()}")
            locked = await client.get(f"/api/verify/{qr_receipt}")
            check("verify refuses to be walked at", locked.status_code == 429, str(locked.status_code))
            check("the lockout says how long to wait", bool(locked.headers.get("retry-after")),
                  str(dict(locked.headers))[:160])
            check("walking the public page earns a minute, not a quarter hour",
                  int(locked.headers.get("retry-after") or 9999) <= VERIFY_LOCKOUT_SECONDS,
                  str(locked.headers.get("retry-after")))
            async for guard in db.login_attempts.find({"_id": {"$regex": "^verify:"}}):
                await db.login_attempts.delete_one({"_id": guard["_id"]})
            reopened = await client.get(f"/api/verify/{qr_receipt}")
            check("a real receipt works again once the budget resets", reopened.status_code == 200,
                  str(reopened.status_code))

        # ---------- remote receipt signing links ----------
        # A customer who never stood in the shop signs from a link on their own phone. That page is
        # public, so every invariant below has to hold against a caller with no session at all.
        sign_prod = uid("prd")
        res_sign_prod = await push(client_a, [event("product", "create", {
            **product_doc(sign_prod),
            "sku": f"ISO-SIGN-{uuid.uuid4().hex[:6].upper()}",
            "name": "Isolation Test Speaker", "category": "Speakers",
        })])
        check("A stocks the item the remote sale carries", list(res_sign_prod.values())[0]["status"] == "applied",
              str(list(res_sign_prod.values())))
        sign_sale = uid("sal")
        sign_receipt = f"ISO-S-{uuid.uuid4().hex[:6].upper()}"
        res_sign_sale = await push(client_a, [event("sale", "create", {"sale": {
            "id": sign_sale, "receipt_no": sign_receipt, "branch_id": "MAIN",
            "customer_name": "Remote Ada",
            "items": [{"type": "accessory", "entity_id": sign_prod, "name": "Isolation Test Speaker",
                       "qty": 1, "unit_price": 20000, "line_total": 20000, "cost_price": 12000}],
            "subtotal": 20000, "discount": 0, "dispatch_fee": 1500, "total": 21500,
            "payments": [{"method": "Cash", "amount": 15000}],
            "payment_status": "partial", "created_at": ts(), "updated_at": ts(),
        }})])
        check("the sale waiting on a remote mark applies", list(res_sign_sale.values())[0]["status"] == "applied",
              str(list(res_sign_sale.values())))

        mint = await client_a.post(f"/api/sales/{sign_sale}/signature-link")
        check("the owner mints a signing link for their own sale", mint.status_code == 201, str(mint.status_code))
        minted = mint.json() if mint.status_code == 201 else {}
        token = minted.get("url", "").rsplit("/", 1)[-1]
        check("the link is a public signing route, not an API call", "/#/sign/" in minted.get("url", ""), str(minted)[:160])
        check("the link says when it dies", bool(minted.get("expires_at")), str(minted)[:160])
        link_row = await db.signature_links.find_one({"tenant_id": tenant_a, "sale_id": sign_sale})
        check("the store keeps the link, and only its digest", bool(link_row) and token and token not in json.dumps(link_row, default=str),
              str(link_row)[:200])
        check("the stored digest is the sha-256 of the token",
              bool(link_row) and link_row["token_hash"] == hashlib.sha256(token.encode("utf-8")).hexdigest())
        check("the link is bound to one receipt in one tenant",
              bool(link_row) and link_row["receipt_no"] == sign_receipt and link_row["tenant_id"] == tenant_a)
        check("the link starts unused", bool(link_row) and link_row.get("used_at") is None, str(link_row)[:160])

        foreign_mint = await client_b.post(f"/api/sales/{sign_sale}/signature-link")
        check("store B cannot mint a link for A's sale", foreign_mint.status_code == 404, str(foreign_mint.status_code))
        anon_mint = await client.post(f"/api/sales/{sign_sale}/signature-link")
        check("a stranger cannot mint a link at all", anon_mint.status_code == 401, str(anon_mint.status_code))
        check("the refusals issued no extra link", await db.signature_links.count_documents({"sale_id": sign_sale}) == 1,
              str(await db.signature_links.count_documents({"sale_id": sign_sale})))

        bogus = await client.get("/api/public/sign/not-a-real-token")
        check("a guessed token is a 404, not a hint", bogus.status_code == 404, str(bogus.status_code))
        guess_rows = await db.login_attempts.find({"_id": {"$regex": "^sign:"}}).to_list(5)
        check("token guessing is counted so it can be throttled", bool(guess_rows) and int(guess_rows[0]["count"]) == 1,
              str(guess_rows))

        pub = await client.get(f"/api/public/sign/{token}")
        check("the public invoice opens with the token alone", pub.status_code == 200, str(pub.status_code))
        invoice = pub.json() if pub.status_code == 200 else {}
        invoice_text = json.dumps(invoice)
        for secret in ("cost_price", "purchase_price", "profit", "margin", "payments", "tenant_id",
                       "customer_phone", "created_by", "token_hash", "audit"):
            check(f"the signing page never carries {secret}", secret not in invoice_text, invoice_text[:200])
        check("guessing stops counting once a real token is shown",
              await db.login_attempts.count_documents({"_id": {"$regex": "^sign:"}}) == 0)
        check("the invoice is the right receipt from the right store",
              invoice.get("receipt_no") == sign_receipt and invoice.get("store", {}).get("name") == "Alpha Renamed",
              str(invoice.get("store")))
        check("the invoice carries the money the customer owes",
              invoice.get("subtotal") == 20000 and invoice.get("dispatch_fee") == 1500
              and invoice.get("total") == 21500 and invoice.get("amount_paid") == 15000
              and invoice.get("balance_due") == 6500, str(invoice)[:240])
        check("the invoice lists the line without a cost", len(invoice.get("items", [])) == 1
              and invoice.get("items", [{}])[0].get("amount") == 20000)
        check("the invoice starts unsigned", invoice.get("already_signed") is False, str(invoice.get("already_signed")))

        for label, payload in (
            ("oversized", {"customer_signature": "data:image/png;base64," + "S" * 60_000, "customer_signed_name": "Ada"}),
            ("html", {"customer_signature": "data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==",
                      "customer_signed_name": "Ada"}),
            ("svg", {"customer_signature": "data:image/svg+xml;base64,PHN2Zz48c2NyaXB0PmFsZXJ0KDEpPC9zY3JpcHQ+PC9zdmc+",
                     "customer_signed_name": "Ada"}),
            ("empty", {"customer_signature": "", "customer_signed_name": "   "}),
        ):
            refused = await client.post(f"/api/public/sign/{token}", json=payload)
            check(f"a {label} signature is refused on the public route", refused.status_code == 400, str(refused.status_code))
        half_done = await db.sales.find_one({"_id": sign_sale})
        check("refusals signed nothing", not half_done.get("customer_signature"), str(half_done)[:160])
        check("refusals did not spend the link",
              (await db.signature_links.find_one({"_id": link_row["_id"]}))["used_at"] is None)

        # A second link minted while the first is still live must die with the signature, or "one mark
        # per receipt" would only mean "one mark per link".
        second = await client_a.post(f"/api/sales/{sign_sale}/signature-link")
        second_token = second.json().get("url", "").rsplit("/", 1)[-1] if second.status_code == 201 else ""
        check("a store can hand out a spare link", second.status_code == 201, str(second.status_code))
        signed = await client.post(f"/api/public/sign/{token}", json={
            "customer_signature": TINY_WEBP, "customer_signed_name": "  Remote Ada  ",
        })
        check("the customer signs from the street", signed.status_code == 200, str(signed.status_code)[:200])
        marked = await db.sales.find_one({"_id": sign_sale})
        check("the remote mark lands on the sale", marked.get("customer_signature") == TINY_WEBP, str(marked)[:160])
        check("the typed name is trimmed to what was typed", marked.get("customer_signed_name") == "Remote Ada")
        check("remote signing leaves the money alone",
              float(marked["total"]) == 21500 and float(marked["subtotal"]) == 20000, str(marked.get("total")))
        check("remote signing stamps the sale for the next pull", bool(marked.get("synced_at")), str(marked.get("synced_at")))

        again = await client.post(f"/api/public/sign/{token}", json={"customer_signature": TINY_WEBP, "customer_signed_name": "Twice"})
        check("a spent link refuses a second mark", again.status_code == 410, str(again.status_code))
        reread = await client.get(f"/api/public/sign/{token}")
        check("a spent link will not re-open the invoice", reread.status_code == 410, str(reread.status_code))
        retired = await client.get(f"/api/public/sign/{second_token}")
        check("signing retires every other link for that receipt", retired.status_code == 410, str(retired.status_code))

        stale = await client_a.post(f"/api/sales/{sale_id_a}/signature-link")
        stale_token = stale.json().get("url", "").rsplit("/", 1)[-1] if stale.status_code == 201 else ""
        stale_row = await db.signature_links.find_one({"token_hash": hashlib.sha256(stale_token.encode("utf-8")).hexdigest()})
        await db.signature_links.update_one({"_id": stale_row["_id"]}, {"$set": {"expires_at": ts(-3600)}})
        check("an expired link reads as gone", (await client.get(f"/api/public/sign/{stale_token}")).status_code == 410)
        check("an expired link signs nothing", (await client.post(
            f"/api/public/sign/{stale_token}", json={"customer_signature": TINY_WEBP, "customer_signed_name": "Late"},
        )).status_code == 410)
        check("expiry left the sale it pointed at untouched",
              (await db.sales.find_one({"_id": sale_id_a}))["customer_signature"] == sig_a)

        pull_signed = await pull(client_a)
        by_id = {s["id"]: s for s in pull_signed["sales"]}
        check("A's next pull carries the remotely signed receipt",
              by_id.get(sign_sale, {}).get("customer_signature") == TINY_WEBP, str(by_id.get(sign_sale, {}).keys()))
        pull_b_signed = await pull(client_b)
        check("B never receives A's remotely signed receipt", all(s["id"] != sign_sale for s in pull_b_signed["sales"]))
        audit_rows = await db.audit_logs.find({"tenant_id": tenant_a, "action": {"$in": ["signature_link_created", "sale_signed_remote"]}}).to_list(20)
        check("issuing and signing are both audited", len(audit_rows) >= 2, str([r.get("action") for r in audit_rows]))
        check("the audit trail carries no usable token", token not in json.dumps(
            [{k: v for k, v in r.items() if k != "_id"} for r in audit_rows], default=str))

        # ---------- the buyer's own copy and mark on the public page ----------
        # The printed QR now leads to two write routes. Everything below defends one of three
        # things: the shop's figures, the buyer's proof, or the proof surviving the shop's own till.
        PNG_MARK = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJgAAAABJRU5ErkJggg=="
        trail_prod = uid("prd")
        res_trail_prod = await push(client_a, [event("product", "create", {
            **product_doc(trail_prod), "sku": f"ISO-TRAIL-{uuid.uuid4().hex[:6].upper()}",
            "barcode": "", "name": "Isolation Trail Case", "category": "Cases",
        })])
        check("A stocks the item the trail sale carries",
              list(res_trail_prod.values())[0]["status"] == "applied", str(list(res_trail_prod.values())))
        trail_sale = uid("sal")
        trail_receipt = f"ISO-T-{uuid.uuid4().hex[:6].upper()}"
        res_trail_sale = await push(client_a, [event("sale", "create", {"sale": {
            "id": trail_sale, "receipt_no": trail_receipt, "branch_id": "MAIN",
            "customer_name": "Trail Buyer", "customer_phone": "08066667777",
            "items": [{"type": "accessory", "entity_id": trail_prod, "name": "Isolation Trail Case",
                       "qty": 1, "unit_price": 4500, "line_total": 4500, "cost_price": 2000}],
            "subtotal": 4500, "discount": 0, "total": 4500,
            "payments": [{"method": "Cash", "amount": 4500}], "payment_status": "paid",
            "created_at": ts(), "updated_at": ts(),
        }})])
        check("the sale the buyer will act on applies", list(res_trail_sale.values())[0]["status"] == "applied",
              str(list(res_trail_sale.values())))
        till_copy = {
            k: v for k, v in (await db.sales.find_one({"_id": trail_sale})).items()
            if k not in ("_id", "tenant_id", "synced_at", "status")
        }
        check("the till's copy starts with no mark and no trail",
              not till_copy.get("customer_signature") and not till_copy.get("receipt_download_count"),
              str(till_copy)[:160])

        dl1 = await client.post(f"/api/verify/{trail_receipt}/downloaded")
        check("the buyer's download is taken", dl1.status_code == 200, str(dl1.status_code))
        dl_body = dl1.json() if dl1.status_code == 200 else {}
        check("the download reply is three keys and nothing else",
              set(dl_body) == {"receipt_no", "downloaded_at", "download_count"}, str(sorted(dl_body)))
        check("the first download counts as one", dl_body.get("download_count") == 1, str(dl_body))
        first_stamp = dl_body.get("downloaded_at")
        dl2 = await client.post(f"/api/verify/{trail_receipt}/downloaded")
        check("coming back again raises the count", dl2.json().get("download_count") == 2, str(dl2.json()))
        check("the moment of the first download is the one kept",
              dl2.json().get("downloaded_at") == first_stamp, str(dl2.json()))
        trail_doc = await db.sales.find_one({"_id": trail_sale})
        check("the trail is stamped for the next pull", bool(trail_doc.get("synced_at")), str(trail_doc.get("synced_at")))
        check("a download leaves the till's own clock alone",
              trail_doc.get("updated_at") == till_copy.get("updated_at"), str(trail_doc.get("updated_at")))
        check("a download leaves the money alone", float(trail_doc.get("total")) == 4500, str(trail_doc.get("total")))
        await db.sales.update_one({"_id": trail_sale}, {"$set": {"receipt_download_count": 998}})
        ceiled = await client.post(f"/api/verify/{trail_receipt}/downloaded")
        check("a scripted run cannot inflate the count past its ceiling",
              ceiled.json().get("download_count") == 999, str(ceiled.json()))

        pub_mark = await client.post(f"/api/verify/{trail_receipt}/sign", json={
            "customer_signature": PNG_MARK, "customer_signed_name": "  Trail Buyer  ",
        })
        check("the buyer signs on the public page with no link and no session",
              pub_mark.status_code == 200, str(pub_mark.status_code)[:200])
        mark_body = pub_mark.json() if pub_mark.status_code == 200 else {}
        check("the sign reply is the mark's own receipt",
              set(mark_body) == {"status", "receipt_no", "signed_at", "signed_name"}
              and mark_body.get("receipt_no") == trail_receipt and mark_body.get("signed_name") == "Trail Buyer",
              str(mark_body)[:200])
        signed_doc = await db.sales.find_one({"_id": trail_sale})
        check("the public mark lands on the sale", signed_doc.get("customer_signature") == PNG_MARK, str(signed_doc)[:160])
        check("the public name is trimmed to what was typed", signed_doc.get("customer_signed_name") == "Trail Buyer")
        check("the public mark stamps its own time and the pull",
              bool(signed_doc.get("customer_signed_at")) and bool(signed_doc.get("synced_at")))
        check("the download trail survived the signature",
              int(signed_doc.get("receipt_download_count") or 0) == 999
              and signed_doc.get("receipt_downloaded_at") == first_stamp, str(signed_doc)[:200])
        page_resp = await client.get(f"/api/verify/{trail_receipt}")
        page_body = page_resp.json()
        page = json.dumps(page_body)
        check("the page now shows who signed it and when",
              page_body.get("signed_name") == "Trail Buyer" and bool(page_body.get("signed_at")), str(page)[:200])
        check("the page never publishes the signature image itself", PNG_MARK not in page, page[:160])
        check("the page never publishes the buyer's phone", "08066667777" not in page, page[:160])
        check("the page never publishes the cost behind the line", "2000" not in page, page[:160])

        twice = await client.post(f"/api/verify/{trail_receipt}/sign", json={
            "customer_signature": TINY_WEBP, "customer_signed_name": "Someone Else",
        })
        check("a second public mark is refused", twice.status_code == 409, str(twice.status_code))
        check("the refusal tells the stranger to ask the store",
              "already signed" in str(twice.json().get("detail", "")).lower(), str(twice.json())[:200])
        held = await db.sales.find_one({"_id": trail_sale})
        check("the refusal kept the first mark whole",
              held.get("customer_signature") == PNG_MARK and held.get("customer_signed_name") == "Trail Buyer")

        retake = await client_a.post(f"/api/sales/{trail_sale}/signature-link")
        retake_token = retake.json().get("url", "").rsplit("/", 1)[-1] if retake.status_code == 201 else ""
        retake_row = await db.signature_links.find_one(
            {"token_hash": hashlib.sha256(retake_token.encode("utf-8")).hexdigest()}
        )
        retake_refused = await client.post(
            f"/api/public/sign/{retake_token}", json={"customer_signature": TINY_WEBP, "customer_signed_name": "Overwriter"},
        )
        check("a link minted after the fact cannot overwrite the mark either",
              retake_refused.status_code == 409, str(retake_refused.status_code))
        check("that refusal left the link unspent",
              (await db.signature_links.find_one({"_id": retake_row["_id"]}))["used_at"] is None)
        check("a link onto a signed receipt reads as already signed",
              (await client.get(f"/api/public/sign/{retake_token}")).json().get("already_signed") is True)

        for label, payload in (
            ("svg", {"customer_signature": "data:image/svg+xml;base64,PHN2Zz48c2NyaXB0PmFsZXJ0KDEpPC9zY3JpcHQ+PC9zdmc+",
                     "customer_signed_name": "Ada"}),
            ("oversized", {"customer_signature": "data:image/png;base64," + "S" * 60_000, "customer_signed_name": "Ada"}),
            ("empty", {"customer_signature": "", "customer_signed_name": "   "}),
        ):
            bad = await client.post(f"/api/verify/{trail_receipt}/sign", json=payload)
            check(f"the public sign route refuses an {label} mark", bad.status_code == 400, str(bad.status_code))
        check("refused marks did not touch the receipt",
              (await db.sales.find_one({"_id": trail_sale})).get("customer_signed_name") == "Trail Buyer")

        # A sale push is a whole-document replace, and the copy sitting in a till's browser predates
        # the customer acting on the public page. Replaying it must not blank the evidence.
        res_replay = await push(client_a, [event("sale", "create", {"sale": {
            **till_copy, "updated_at": ts(-120),
        }})])
        check("the till can still re-push a sale the customer already marked",
              list(res_replay.values())[0]["status"] == "applied", str(list(res_replay.values())))
        replayed = await db.sales.find_one({"_id": trail_sale})
        check("replaying an older copy keeps the signature", replayed.get("customer_signature") == PNG_MARK,
              str(replayed)[:160])
        check("replaying an older copy keeps the name and the moment",
              replayed.get("customer_signed_name") == "Trail Buyer"
              and replayed.get("customer_signed_at") == signed_doc.get("customer_signed_at"))
        check("replaying an older copy keeps the download trail",
              int(replayed.get("receipt_download_count") or 0) == 999
              and replayed.get("receipt_downloaded_at") == first_stamp, str(replayed)[:200])
        check("the receipt stays verifiable after the replay",
              (await client.get(f"/api/verify/{trail_receipt}")).status_code == 200)

        doc_a_hook = await db.settings.find_one({"_id": f"{tenant_a}::MAIN"})
        doc_a_hook["webhook_url"] = "https://hooks.example.test/uchpos-receipts"
        doc_a_hook["updated_at"] = ts(40)
        doc_a_hook.pop("_id")
        res_hook = await push(client_a, [event("settings", "update", doc_a_hook)])
        check("a store can save a receipt webhook on its own settings",
              (await db.settings.find_one({"_id": f"{tenant_a}::MAIN"})).get("webhook_url")
              == "https://hooks.example.test/uchpos-receipts", str(list(res_hook.values())))
        check("the public page never reveals where the store's webhooks go",
              "hooks.example.test" not in json.dumps((await client.get(f"/api/verify/{trail_receipt}")).json()))

        pull_trail = await pull(client_a)
        trail_row = next((s for s in pull_trail["sales"] if s.get("id") == trail_sale), {})
        check("the store's pull carries the customer's mark and thumbnail",
              trail_row.get("customer_signature") == PNG_MARK
              and trail_row.get("customer_signed_name") == "Trail Buyer"
              and bool(trail_row.get("customer_signed_at")), str(sorted(trail_row))[:200])
        check("the store's pull carries the download trail",
              int(trail_row.get("receipt_download_count") or 0) == 999
              and bool(trail_row.get("receipt_downloaded_at")), str(trail_row)[:160])
        pull_b_trail = await pull(client_b)
        check("B never receives A's customer trail",
              all(s.get("id") != trail_sale for s in pull_b_trail["sales"]))
        trail_audit = await db.audit_logs.find(
            {"tenant_id": tenant_a, "entity_id": trail_sale, "action": "sale_signed_public"}
        ).to_list(5)
        check("a public mark is audited once", len(trail_audit) == 1, str(len(trail_audit)))
        check("the public mark audit stores no image bytes",
              PNG_MARK not in json.dumps([{k: v for k, v in r.items() if k != "_id"} for r in trail_audit], default=str))

        # ---------- what a store's webhook is told, and what it is never told ----------
        hook = receipt_event(
            {"store_name": "Alpha Electronics", "branch_name": "Main Branch",
             "webhook_url": "https://hooks.example.test/uchpos-receipts"},
            RECEIPT_SIGNED, trail_receipt, download_count=999, signed_name="Trail Buyer",
        )
        check("the webhook event is exactly the shape the store subscribed to",
              set(hook) == {"event", "receipt_no", "branch_name", "timestamp", "download_count", "signed_name"},
              str(sorted(hook)))
        check("the signed event says which receipt and who marked it",
              hook["event"] == RECEIPT_SIGNED and hook["receipt_no"] == trail_receipt
              and hook["signed_name"] == "Trail Buyer" and hook["download_count"] == 999, str(hook))
        check("a downloaded event carries no name to leak",
              receipt_event({}, RECEIPT_DOWNLOADED, trail_receipt, download_count=1)["signed_name"] == "")
        hook_text = json.dumps(hook)
        for secret in ("cost_price", "customer_phone", "tenant_id", "sale_id", "total", "items",
                       "0806", "_id", "email"):
            check(f"the webhook payload holds no {secret}", secret not in hook_text, hook_text[:200])
        for url, dialable in (
            ("https://hooks.example.test/uchpos-receipts", True),
            ("http://hooks.example.test/uchpos-receipts", False),
            ("https://127.0.0.1:8787/hook", False),
            ("https://169.254.169.254/latest/meta-data", False),
            ("https://10.0.0.5/hook", False),
            ("https://shop.local/hook", False),
            ("https://localhost:3000/hook", False),
            ("https://intranet/hook", False),
            ("https://metadata.google.internal/hook", False),
            ("", False),
            ("not a url at all", False),
            ("javascript:alert(1)", False),
        ):
            check(f"the dialer {'accepts' if dialable else 'refuses'} {url or '(blank)'}",
                  bool(webhook_target(url)) is dialable, str(webhook_target(url)))

        # ---------- the same guessing budget covers the two new write routes ----------
        for _ in range(VERIFY_MAX_ATTEMPTS):
            await client.get(f"/api/verify/NO-SUCH-{uuid.uuid4().hex[:8].upper()}")
        check("the download route shares the guessing budget",
              (await client.post(f"/api/verify/{trail_receipt}/downloaded")).status_code == 429)
        check("the sign route shares the guessing budget",
              (await client.post(f"/api/verify/{trail_receipt}/sign",
                                 json={"customer_signature": PNG_MARK, "customer_signed_name": "Late"})).status_code == 429)
        async for guard in db.login_attempts.find({"_id": {"$regex": "^verify:"}}):
            await db.login_attempts.delete_one({"_id": guard["_id"]})
        check("the write routes open again once the budget resets",
              (await client.post(f"/api/verify/{trail_receipt}/downloaded")).status_code == 200)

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

        # ---------- item photo ----------
        # The picker squeezes to 320px/50KB before queueing, so the server's job is to bound what it
        # accepts and to let the picture ride the pull — a till with no network still shows a face.
        with_photo = dict(newer, image_url=TINY_WEBP, updated_at=ts(700))
        res_photo = await push(client_a, [event("product", "update", with_photo)])
        check(
            "a product accepts the photo the picker produced",
            list(res_photo.values())[0]["status"] == "applied",
            str(list(res_photo.values())),
        )
        check(
            "the photo is stored on the tenant's own product",
            (await db.products.find_one({"_id": prod_a}))["image_url"] == TINY_WEBP,
        )

        oversize = dict(with_photo, image_url="data:image/png;base64," + "A" * 60_000, updated_at=ts(800))
        res_big = await push(client_a, [event("product", "update", oversize)])
        big_v = list(res_big.values())[0]
        check("an oversized item photo is refused", big_v["status"] == "conflict" and "too large" in big_v["message"], str(big_v)[:160])
        check(
            "the refused photo leaves the stored one alone",
            (await db.products.find_one({"_id": prod_a}))["image_url"] == TINY_WEBP,
        )

        smuggled = dict(with_photo, image_url="<img src=x onerror=alert(1)>", updated_at=ts(900))
        res_smuggled = await push(client_a, [event("product", "update", smuggled)])
        check(
            "an item photo that is not an image data URL is refused",
            list(res_smuggled.values())[0]["status"] == "conflict",
            str(list(res_smuggled.values()))[:160],
        )
        check(
            "only the accepted photo survives on the document",
            (await db.products.find_one({"_id": prod_a}))["image_url"] == TINY_WEBP,
        )

        photo_pull = await pull(client_a)
        pulled = next(p for p in photo_pull["products"] if p["id"] == prod_a)
        check(
            "the photo rides the pull so every till shows it",
            pulled.get("image_url") == TINY_WEBP,
            str(pulled)[:160],
        )
        cleared_photo = dict(with_photo, image_url="", updated_at=ts(1000))
        res_clear = await push(client_a, [event("product", "update", cleared_photo)])
        check(
            "removing a photo is an accepted write",
            list(res_clear.values())[0]["status"] == "applied",
            str(list(res_clear.values())),
        )
        check(
            "the removed photo is gone from the server copy",
            not (await db.products.find_one({"_id": prod_a})).get("image_url"),
        )

        # ---------- device photo ----------
        # A unit can be written two ways: a direct device edit, and the trade-in block a sale
        # carries. Both go through one guard, or a till could smuggle a raw camera file past the
        # picker by riding it into an accepted sale.
        device_photo = dict(unit_doc(unit_a), image_url=TINY_WEBP, updated_at=ts(1100))
        res_unit_photo = await push(client_a, [event("serialized_unit", "update", device_photo)])
        check(
            "a device accepts the photo the picker produced",
            list(res_unit_photo.values())[0]["status"] == "applied",
            str(list(res_unit_photo.values())),
        )
        check(
            "the device photo is stored on the tenant's own unit",
            (await db.serialized_units.find_one({"_id": unit_a}))["image_url"] == TINY_WEBP,
        )

        device_big = dict(device_photo, image_url="data:image/png;base64," + "A" * 60_000, updated_at=ts(1200))
        res_unit_big = await push(client_a, [event("serialized_unit", "update", device_big)])
        unit_big_v = list(res_unit_big.values())[0]
        check(
            "an oversized device photo is refused",
            unit_big_v["status"] == "conflict" and "too large" in unit_big_v["message"],
            str(unit_big_v)[:160],
        )

        device_svg = dict(device_photo, image_url="data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=", updated_at=ts(1300))
        res_unit_svg = await push(client_a, [event("serialized_unit", "update", device_svg)])
        check(
            "a vector masquerading as a device photo is refused",
            list(res_unit_svg.values())[0]["status"] == "conflict",
            str(list(res_unit_svg.values()))[:160],
        )
        check(
            "the refused device photos leave the stored one alone",
            (await db.serialized_units.find_one({"_id": unit_a}))["image_url"] == TINY_WEBP,
        )

        device_pull = await pull(client_a)
        pulled_unit = next(u for u in device_pull["serialized_units"] if u["id"] == unit_a)
        check(
            "the device photo rides the pull so every till shows it",
            pulled_unit.get("image_url") == TINY_WEBP,
            str(pulled_unit)[:160],
        )

        res_unit_clear = await push(
            client_a,
            [event("serialized_unit", "update", dict(device_photo, image_url="", updated_at=ts(1400)))],
        )
        check(
            "removing a device photo is an accepted write",
            list(res_unit_clear.values())[0]["status"] == "applied",
            str(list(res_unit_clear.values())),
        )
        check(
            "the removed device photo is gone from the server copy",
            not (await db.serialized_units.find_one({"_id": unit_a})).get("image_url"),
        )

        smuggled_unit_id = uid("uni")
        res_tradein_photo = await push(client_a, [event("sale", "create", {
            "sale": {
                "id": uid("sal"),
                "receipt_no": f"ISO-A-{uuid.uuid4().hex[:6].upper()}",
                "branch_id": "MAIN",
                "items": [{"type": "accessory", "entity_id": prod_a, "name": "Isolation Test Charger",
                           "qty": 1, "unit_price": 7500, "line_total": 7500, "cost_price": 4000}],
                "subtotal": 7500, "discount": 0, "total": 7500,
                "payments": [{"method": "Cash", "amount": 7500}],
                "payment_status": "paid",
                "created_at": ts(-30), "updated_at": ts(1500),
            },
            "trade_in_units": [dict(unit_doc(smuggled_unit_id), imei_1="999999999999977",
                                    image_url="data:image/png;base64," + "A" * 60_000)],
        })])
        tradein_v = list(res_tradein_photo.values())[0]
        check(
            "a sale cannot smuggle an oversized device photo in as a trade-in",
            tradein_v["status"] == "conflict" and "too large" in tradein_v["message"],
            str(tradein_v)[:160],
        )
        check(
            "the refused trade-in device was never registered",
            await db.serialized_units.find_one({"_id": smuggled_unit_id}) is None,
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
        cashier_photo = await client_cashier.patch("/api/auth/me", json={"avatar_url": TINY_WEBP})
        check(
            "a cashier saves their own photo without any extra rights",
            cashier_photo.status_code == 200,
            str(cashier_photo.status_code),
        )
        check(
            "the cashier photo reaches the cashier row and nowhere else",
            (await db.users.find_one({"_id": cashier["_id"]})).get("avatar_url") == TINY_WEBP
            and (await db.users.find_one({"_id": a["user"]["id"]})).get("avatar_url", "") == "",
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

        # ---------- dispatch riders ----------
        rider_id = uid("rid")
        rider_payload = {
            "id": rider_id, "name": "Praise Gokada", "phone": "08031112222",
            "company_or_plate": "PHC-412-QA", "notes": "Carries two phones at once",
            "active": True, "created_at": ts(), "updated_at": ts(),
        }
        res_rider = await push(client_a, [event("rider", "create", rider_payload)])
        check(
            "A can register a rider",
            list(res_rider.values())[0]["status"] == "applied",
            str(list(res_rider.values())),
        )
        check(
            "the rider is stamped with the pushing store's tenant, not the payload's",
            (await db.riders.find_one({"_id": rider_id}))["tenant_id"] == tenant_a,
        )
        res_rider_hijack = await push(client_b, [event("rider", "create", {
            **rider_payload, "name": "Stolen Ride", "tenant_id": tenant_b,
        })])
        check(
            "B cannot take over A's rider id",
            list(res_rider_hijack.values())[0]["status"] == "conflict",
            str(list(res_rider_hijack.values())),
        )
        check(
            "the refused takeover left A's rider intact",
            (await db.riders.find_one({"_id": rider_id}))["name"] == "Praise Gokada",
        )
        res_rider_blank = await push(client_a, [event("rider", "create", {
            "id": uid("rid"), "name": "   ", "phone": "08030001111", "active": True,
            "created_at": ts(), "updated_at": ts(),
        })])
        check(
            "a rider with no name is refused",
            list(res_rider_blank.values())[0]["status"] == "conflict",
            str(list(res_rider_blank.values())),
        )
        res_rider_b = await push(client_b, [event("rider", "create", {
            "id": uid("rid"), "name": "Bravo's own boy", "phone": "08039998888",
            "active": True, "created_at": ts(), "updated_at": ts(),
        })])
        check(
            "B keeps its own separate rider directory",
            list(res_rider_b.values())[0]["status"] == "applied",
            str(list(res_rider_b.values())),
        )
        riders_b = (await pull(client_b))["riders"]
        check(
            "riders never cross tenants on pull",
            all(r["id"] != rider_id for r in riders_b),
            str([r["id"] for r in riders_b]),
        )
        riders_a = (await pull(client_a))["riders"]
        check("A pulls back its own rider", any(r["id"] == rider_id for r in riders_a))
        res_rider_off = await push(client_a, [event("rider", "update", {
            **rider_payload, "active": False, "updated_at": ts(),
        })])
        check(
            "A can retire its rider",
            list(res_rider_off.values())[0]["status"] == "applied",
            str(list(res_rider_off.values())),
        )
        check(
            "the retired rider keeps its history instead of vanishing",
            (await db.riders.find_one({"_id": rider_id}))["active"] is False,
        )

        # ---------- rider default fee + tombstone ----------
        res_rider_fee = await push(client_a, [event("rider", "update", {
            **rider_payload, "active": True, "default_fee": "1500.456", "updated_at": ts(),
        })])
        check(
            "a rider's default fee is accepted and rounded to kobo",
            list(res_rider_fee.values())[0]["status"] == "applied",
            str(list(res_rider_fee.values())),
        )
        stored_fee = (await db.riders.find_one({"_id": rider_id})).get("default_fee")
        check(
            "the stored fee is a number the till can add up, not the submitted string",
            isinstance(stored_fee, float) and stored_fee == 1500.46,
            repr(stored_fee),
        )
        res_rider_fee_junk = await push(client_a, [event("rider", "update", {
            **rider_payload, "active": True, "default_fee": "free if you hurry", "updated_at": ts(),
        })])
        check(
            "a non-numeric default fee is refused rather than stored",
            list(res_rider_fee_junk.values())[0]["status"] == "conflict",
            str(list(res_rider_fee_junk.values())),
        )
        check(
            "the refused fee left the working figure intact",
            (await db.riders.find_one({"_id": rider_id}))["default_fee"] == 1500.46,
        )
        res_rider_fee_neg = await push(client_a, [event("rider", "update", {
            **rider_payload, "active": True, "default_fee": -500, "updated_at": ts(),
        })])
        check(
            "a rider cannot be paid a negative fee through the sync payload",
            (await db.riders.find_one({"_id": rider_id}))["default_fee"] == 0.0,
            str(list(res_rider_fee_neg.values())),
        )
        res_rider_fee_blank = await push(client_a, [event("rider", "update", {
            **rider_payload, "active": True, "default_fee": "", "updated_at": ts(),
        })])
        check(
            'a cleared fee means "ask each time", so the key disappears',
            "default_fee" not in (await db.riders.find_one({"_id": rider_id})),
            str(list(res_rider_fee_blank.values())),
        )
        res_rider_deleted = await push(client_a, [event("rider", "update", {
            **rider_payload, "active": False, "deleted": True, "updated_at": ts(),
        })])
        check(
            "a never-dispatched rider may be tombstoned",
            list(res_rider_deleted.values())[0]["status"] == "applied",
            str(list(res_rider_deleted.values())),
        )
        deleted_doc = await db.riders.find_one({"_id": rider_id})
        check(
            "the tombstone is a real flag and switches the rider off",
            deleted_doc["deleted"] is True and deleted_doc["active"] is False,
            repr(deleted_doc.get("deleted")),
        )
        res_rider_deleted_junk = await push(client_a, [event("rider", "update", {
            **rider_payload, "active": False, "deleted": "not really", "updated_at": ts(),
        })])
        check(
            "a junk delete flag still resolves to a plain boolean",
            (await db.riders.find_one({"_id": rider_id}))["deleted"] is True,
            str(list(res_rider_deleted_junk.values())),
        )
        riders_a_deleted = (await pull(client_a))["riders"]
        check(
            "A is told its rider was deleted rather than the row going quiet",
            any(r["id"] == rider_id and r.get("deleted") is True for r in riders_a_deleted),
            str([r for r in riders_a_deleted if r["id"] == rider_id]),
        )
        res_rider_undeleted = await push(client_a, [event("rider", "update", {
            **rider_payload, "active": True, "deleted": False, "updated_at": ts(),
        })])
        check(
            "a tombstone is reversible, so a mistaken delete is not a lost roster",
            list(res_rider_undeleted.values())[0]["status"] == "applied"
            and (await db.riders.find_one({"_id": rider_id}))["deleted"] is False,
            str(list(res_rider_undeleted.values())),
        )

        # ---------- cashier dispatch rights ----------
        cashier_login_till = await client.post(
            "/api/auth/login", json={"username": cashier["username"], "password": "StaffPass123"}
        )
        client_till = httpx.AsyncClient(
            transport=transport, base_url="http://testserver", timeout=30,
            headers={"Authorization": f"Bearer {cashier_login_till.json()['access_token']}"},
        )
        res_cashier_rider = await push(client_till, [event("rider", "create", {
            "id": uid("rid"), "name": "Counter pick", "phone": "08035556666",
            "active": True, "created_at": ts(), "updated_at": ts(),
        })])
        check(
            "a cashier may register the rider who is waiting at the counter",
            list(res_cashier_rider.values())[0]["status"] == "applied",
            str(list(res_cashier_rider.values())),
        )
        cashier_riders = (await pull(client_till))["riders"]
        check(
            "cashiers are sent the rider directory they need to assign offline",
            any(r["id"] == rider_id for r in cashier_riders),
            str([r["id"] for r in cashier_riders]),
        )
        res_cashier_dispatch = await push(client_till, [event("sale_delivery", "update", {
            "sale_id": sale_id_a, "delivery_status": "out_for_delivery", "updated_at": ts(),
        })])
        check(
            "a cashier may walk a parcel out",
            list(res_cashier_dispatch.values())[0]["status"] == "applied",
            str(list(res_cashier_dispatch.values())),
        )
        res_cashier_settle = await push(client_till, [event("sale_delivery", "update", {
            "sale_id": sale_id_a, "pod_settled": True, "updated_at": ts(),
        })])
        check(
            "a cashier cannot settle the POD money",
            list(res_cashier_settle.values())[0]["status"] == "conflict",
            str(list(res_cashier_settle.values())),
        )
        unsettled = await db.sales.find_one({"_id": sale_id_a})
        check(
            "the refused settle left the cash with the rider",
            not unsettled.get("pod_settled"),
            str(unsettled.get("pod_settled")),
        )
        await client_till.aclose()

        # ---------- delivery tracking on sales ----------
        res_dispatch = await push(client_a, [event("sale_delivery", "update", {
            "sale_id": sale_id_a, "receipt_no": sale_a["sale"]["receipt_no"],
            "rider_id": rider_id, "rider_name": "Praise Gokada", "rider_phone": "08031112222",
            "delivery_status": "out_for_delivery", "delivery_address": "12 Aba Road, PH",
            "payment_on_delivery": True, "pod_amount_due": 15000, "pod_settled": False,
            "dispatched_at": ts(), "updated_at": ts(),
        })])
        check(
            "A can put its sale out for delivery",
            list(res_dispatch.values())[0]["status"] == "applied",
            str(list(res_dispatch.values())),
        )
        dispatched = await db.sales.find_one({"_id": sale_id_a})
        check(
            "the dispatch snapshot lands on the sale",
            dispatched["delivery_status"] == "out_for_delivery"
            and dispatched["rider_name"] == "Praise Gokada"
            and float(dispatched["pod_amount_due"]) == 15000,
            str({k: dispatched.get(k) for k in ("delivery_status", "rider_name", "pod_amount_due")}),
        )
        check(
            "dispatch leaves the money and the return status alone",
            float(dispatched["total"]) == 15000 and dispatched.get("status") != "returned",
            str({k: dispatched.get(k) for k in ("total", "status")}),
        )
        check(
            "a dispatch update does not erase a proof-of-delivery signature",
            dispatched["customer_signature"] == sig_a,
        )
        res_bad_status = await push(client_a, [event("sale_delivery", "update", {
            "sale_id": sale_id_a, "delivery_status": "teleported", "updated_at": ts(),
        })])
        check(
            "an unknown delivery status is refused",
            list(res_bad_status.values())[0]["status"] == "conflict",
            str(list(res_bad_status.values())),
        )
        res_bad_pod = await push(client_a, [event("sale_delivery", "update", {
            "sale_id": sale_id_a, "pod_amount_due": "not-a-number", "updated_at": ts(),
        })])
        check(
            "a non-numeric POD amount is refused",
            list(res_bad_pod.values())[0]["status"] == "conflict",
            str(list(res_bad_pod.values())),
        )
        res_foreign_dispatch = await push(client_b, [event("sale_delivery", "update", {
            "sale_id": sale_id_a, "delivery_status": "delivered", "pod_settled": True,
            "delivered_at": ts(), "updated_at": ts(),
        })])
        check(
            "B cannot deliver or settle A's sale",
            list(res_foreign_dispatch.values())[0]["status"] == "conflict",
            str(list(res_foreign_dispatch.values())),
        )
        after_ridealong = await db.sales.find_one({"_id": sale_id_a})
        check(
            "the rejected dispatch wrote nothing",
            after_ridealong["delivery_status"] == "out_for_delivery"
            and after_ridealong.get("pod_settled") is False,
            str({k: after_ridealong.get(k) for k in ("delivery_status", "pod_settled")}),
        )
        res_foreign_sale = await push(client_b, [event("sale_delivery", "update", {
            "sale_id": uid("sal"), "delivery_status": "delivered", "updated_at": ts(),
        })])
        check(
            "B cannot dispatch a sale that does not exist in its store",
            list(res_foreign_sale.values())[0]["status"] == "conflict",
            str(list(res_foreign_sale.values())),
        )
        sales_b = (await pull(client_b))["sales"]
        check(
            "no sale carrying A's rider ever reaches B's pulls",
            all(s.get("rider_id") != rider_id for s in sales_b),
            str([s.get("rider_id") for s in sales_b]),
        )
        waybill_id = uid("sal")
        res_waybill = await push(client_a, [event("sale", "create", {
            "sale": {
                "id": waybill_id, "receipt_no": f"ISO-A-{uuid.uuid4().hex[:6].upper()}",
                "branch_id": "MAIN",
                "items": [{"type": "accessory", "entity_id": prod_a, "name": "Isolation Test Charger",
                           "qty": 1, "unit_price": 7500, "line_total": 7500, "cost_price": 4000}],
                "subtotal": 7500, "discount": 0, "total": 7500,
                "payments": [{"method": "Cash", "amount": 7500}], "payment_status": "paid",
                "rider_id": rider_id, "rider_name": "Praise Gokada", "rider_phone": "08031112222",
                "delivery_status": "pending_dispatch", "delivery_address": "12 Aba Road, PH",
                "payment_on_delivery": True, "pod_amount_due": 7500, "pod_settled": False,
                "created_at": ts(-30), "updated_at": ts(),
            }
        })])
        check(
            "a waybill sale may be checked out already carrying a rider",
            list(res_waybill.values())[0]["status"] == "applied",
            str(list(res_waybill.values())),
        )
        waybill = await db.sales.find_one({"_id": waybill_id})
        check(
            "the delivery fields survive the sync write",
            waybill["delivery_status"] == "pending_dispatch"
            and waybill["rider_id"] == rider_id
            and float(waybill["pod_amount_due"]) == 7500,
            str({k: waybill.get(k) for k in ("delivery_status", "rider_id", "pod_amount_due")}),
        )
        res_owner_settle = await push(client_a, [event("sale_delivery", "update", {
            "sale_id": waybill_id, "pod_settled": True, "updated_at": ts(),
        })])
        check(
            "the owner settles the rider's cash back into the till",
            list(res_owner_settle.values())[0]["status"] == "applied",
            str(list(res_owner_settle.values())),
        )
        settled = await db.sales.find_one({"_id": waybill_id})
        check(
            "settling POD keeps the amount that was owed on record",
            settled["pod_settled"] is True and float(settled["pod_amount_due"]) == 7500
            and settled["delivery_status"] == "pending_dispatch",
            str({k: settled.get(k) for k in ("pod_settled", "pod_amount_due", "delivery_status")}),
        )

        # ---------- proof of delivery captured at the door ----------
        pod_sig = "data:image/png;base64," + "P" * 2048
        pod_photo = "data:image/webp;base64," + "Q" * 4096
        res_pod = await push(client_a, [event("sale_delivery", "update", {
            "sale_id": sale_id_a, "delivery_status": "delivered", "delivered_at": ts(),
            "pod_recipient": "Zainab Obi", "pod_signature": pod_sig,
            "pod_note": "Left with the security desk at Block C.", "pod_photo": pod_photo,
            "pod_by": rider_id, "pod_by_name": "Praise Gokada", "updated_at": ts(),
        })])
        check(
            "A closes its own parcel with a proof of delivery",
            list(res_pod.values())[0]["status"] == "applied",
            str(list(res_pod.values())),
        )
        proof = await db.sales.find_one({"_id": sale_id_a})
        check(
            "every proof column lands on the sale",
            proof["delivery_status"] == "delivered" and proof["pod_recipient"] == "Zainab Obi"
            and proof["pod_signature"] == pod_sig and proof["pod_photo"] == pod_photo
            and proof["pod_by_name"] == "Praise Gokada",
            str({k: proof.get(k) for k in ("delivery_status", "pod_recipient", "pod_by_name")}),
        )
        check("the doorstep proof carries its own timestamp", bool(proof.get("delivered_at")))
        check(
            "the proof of delivery leaves the money and the till signature where they were",
            float(proof["total"]) == 15000 and proof["customer_signature"] == sig_a,
            str({k: proof.get(k) for k in ("total", "customer_signature")}),
        )
        for label, hostile in (
            ("oversized signature", {"pod_signature": "data:image/png;base64," + "S" * 46_000}),
            ("svg signature", {"pod_signature": "data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+"}),
            ("html signature", {"pod_signature": "data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg=="}),
            ("oversized photo", {"pod_photo": "data:image/jpeg;base64," + "H" * 53_000}),
            ("svg photo", {"pod_photo": "data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+"}),
            ("photo parked as an object", {"pod_photo": {"huge": "base64"}}),
        ):
            res_hostile = await push(client_a, [event("sale_delivery", "update", {
                "sale_id": sale_id_a, "updated_at": ts(), **hostile,
            })])
            check(
                f"a {label} is refused",
                list(res_hostile.values())[0]["status"] == "conflict",
                str(list(res_hostile.values())),
            )
        held = await db.sales.find_one({"_id": sale_id_a})
        check(
            "a refused proof never overwrote the accepted one",
            held["pod_signature"] == pod_sig and held["pod_photo"] == pod_photo,
        )
        res_long_pod = await push(client_a, [event("sale_delivery", "update", {
            "sale_id": waybill_id, "pod_recipient": "R" * 300, "pod_note": "n" * 900,
            "pod_by": "u" * 200, "pod_by_name": "N" * 300, "updated_at": ts(),
        })])
        check(
            "a long doorstep note is kept, cut rather than rejected",
            list(res_long_pod.values())[0]["status"] == "applied",
            str(list(res_long_pod.values())),
        )
        trimmed = await db.sales.find_one({"_id": waybill_id})
        check(
            "the proof copy is cut to the ceilings the app's own form enforces",
            len(trimmed["pod_recipient"]) == 120 and len(trimmed["pod_note"]) == 300
            and len(trimmed["pod_by"]) == 64 and len(trimmed["pod_by_name"]) == 120,
            str({k: len(str(trimmed.get(k) or "")) for k in
                 ("pod_recipient", "pod_note", "pod_by", "pod_by_name")}),
        )
        res_foreign_pod = await push(client_b, [event("sale_delivery", "update", {
            "sale_id": sale_id_a, "pod_recipient": "Someone Else", "pod_signature": pod_sig,
            "updated_at": ts(),
        })])
        check(
            "B cannot write a proof onto A's parcel",
            list(res_foreign_pod.values())[0]["status"] == "conflict",
            str(list(res_foreign_pod.values())),
        )
        pull_pod = await pull(client_a)
        check(
            "A's pull hands the proof back to every till in the store",
            any(s.get("pod_recipient") == "Zainab Obi" and s.get("pod_signature") == pod_sig
                for s in pull_pod["sales"]),
            str([s.get("pod_recipient") for s in pull_pod["sales"]]),
        )
        pull_pod_b = await pull(client_b)
        check(
            "B's pull carries no proof from A's parcel",
            all(not s.get("pod_recipient") for s in pull_pod_b["sales"]),
        )

        # ---------- archiving a settled parcel out of the deliveries queue ----------
        client_archiver = httpx.AsyncClient(
            transport=transport, base_url="http://testserver", timeout=30,
            headers={"Authorization": f"Bearer {cashier_login_till.json()['access_token']}"},
        )
        res_cashier_archive = await push(client_archiver, [event("sale_delivery", "update", {
            "sale_id": sale_id_a, "delivery_archived": True, "updated_at": ts(),
        })])
        check(
            "a cashier cannot hide a parcel from the queue",
            list(res_cashier_archive.values())[0]["status"] == "conflict",
            str(list(res_cashier_archive.values())),
        )
        res_archive_owed = await push(client_a, [event("sale_delivery", "update", {
            "sale_id": sale_id_a, "delivery_archived": True, "updated_at": ts(),
        })])
        check(
            "not even the owner may archive a parcel whose cash has not come back",
            list(res_archive_owed.values())[0]["status"] == "conflict",
            str(list(res_archive_owed.values())),
        )
        res_both_at_once = await push(client_a, [event("sale_delivery", "update", {
            "sale_id": sale_id_a, "pod_settled": True, "delivery_archived": True, "updated_at": ts(),
        })])
        check(
            "settling and archiving in one push does not slip past the money guard",
            list(res_both_at_once.values())[0]["status"] == "conflict",
            str(list(res_both_at_once.values())),
        )
        unarchived = await db.sales.find_one({"_id": sale_id_a})
        check(
            "a refused archive wrote nothing onto the parcel",
            not unarchived.get("delivery_archived") and not unarchived.get("pod_settled"),
            str({k: unarchived.get(k) for k in ("delivery_archived", "pod_settled")}),
        )
        res_foreign_archive = await push(client_b, [event("sale_delivery", "update", {
            "sale_id": waybill_id, "delivery_archived": True, "updated_at": ts(),
        })])
        check(
            "another store cannot archive A's parcel",
            list(res_foreign_archive.values())[0]["status"] == "conflict",
            str(list(res_foreign_archive.values())),
        )
        before_archive = await db.sales.find_one({"_id": waybill_id})
        res_archive = await push(client_a, [event("sale_delivery", "update", {
            "sale_id": waybill_id, "delivery_archived": True, "updated_at": ts(),
        })])
        check(
            "the owner archives the parcel that came back settled",
            list(res_archive.values())[0]["status"] == "applied",
            str(list(res_archive.values())),
        )
        archived = await db.sales.find_one({"_id": waybill_id})
        check(
            "archiving is a flag on the same sale rather than a deletion",
            archived is not None and archived["delivery_archived"] is True
            and archived["_id"] == before_archive["_id"]
            and archived["receipt_no"] == before_archive["receipt_no"]
            and float(archived["total"]) == float(before_archive["total"])
            and float(archived["pod_amount_due"]) == 7500
            and archived["items"] == before_archive["items"]
            and archived["payments"] == before_archive["payments"],
            str({k: archived.get(k) for k in ("delivery_archived", "total", "pod_amount_due")}),
        )
        pull_archived = await pull(client_a)
        check(
            "the archive rides the sale back out to every till in the store",
            any(s["id"] == waybill_id and s.get("delivery_archived") for s in pull_archived["sales"]),
            str([s.get("delivery_archived") for s in pull_archived["sales"] if s["id"] == waybill_id]),
        )
        res_unarchive = await push(client_a, [event("sale_delivery", "update", {
            "sale_id": waybill_id, "delivery_archived": False, "updated_at": ts(),
        })])
        check(
            "an archived parcel can be brought back",
            list(res_unarchive.values())[0]["status"] == "applied",
            str(list(res_unarchive.values())),
        )
        revived = await db.sales.find_one({"_id": waybill_id})
        check(
            "un-archiving leaves the money and the receipt where they were",
            revived["delivery_archived"] is False and float(revived["total"]) == float(before_archive["total"]),
            str({k: revived.get(k) for k in ("delivery_archived", "total")}),
        )
        await client_archiver.aclose()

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

        # The proxy builds its one outbound URL from the id it extracts, never from the string it
        # was sent, so these assert the guard itself rather than only the endpoint's answer.
        refused_links = [
            "http://169.254.169.254/latest/meta-data",
            f"http://docs.google.com/spreadsheets/d/{SHEET_ID}/edit",
            f"https://docs.google.com.evil.com/spreadsheets/d/{SHEET_ID}/edit",
            f"https://notdocs.google.com/spreadsheets/d/{SHEET_ID}/edit",
            f"https://evil.com/spreadsheets/d/{SHEET_ID}/edit",
            f"https://127.0.0.1:8000/spreadsheets/d/{SHEET_ID}",
            f"https://[::1]/spreadsheets/d/{SHEET_ID}",
            f"https://user:pw@docs.google.com/spreadsheets/d/{SHEET_ID}/edit",
            f"https://docs.google.com:8443/spreadsheets/d/{SHEET_ID}/edit",
            f"https://docs.google.com/document/d/{SHEET_ID}/edit",
            f"https://docs.google.com/spreadsheets/u/1/view/{SHEET_ID}",
            "https://docs.google.com/spreadsheets/d/shortid/edit",
            f"https://docs.google.com/spreadsheets/d/{SHEET_ID}../../etc/passwd",
            "not a link at all",
            "",
        ]
        check(
            "no address that is not a spreadsheet hands back an id",
            all(_google_sheet_id(link) is None for link in refused_links),
            str([link for link in refused_links if _google_sheet_id(link)]),
        )
        accepted_links = [
            f"https://docs.google.com/spreadsheets/d/{SHEET_ID}",
            f"https://docs.google.com/spreadsheets/d/{SHEET_ID}/edit?usp=sharing",
            f"https://docs.google.com/spreadsheets/d/{SHEET_ID}/edit#gid=1234567890",
            f"https://docs.google.com/spreadsheets/u/1/d/{SHEET_ID}/edit?usp=drivesdk",
            f"https://docs.google.com/spreadsheets/d/{SHEET_ID}/export?format=xlsx",
            f"https://docs.google.com/spreadsheets/d/{SHEET_ID}/pub?output=csv",
        ]
        check(
            "every shape of a real sheet link yields just the id",
            all(_google_sheet_id(link) == SHEET_ID for link in accepted_links),
            str([link for link in accepted_links if _google_sheet_id(link) != SHEET_ID]),
        )
        check(
            "a hostile query or fragment cannot redirect the outbound request",
            _google_sheet_id(f"https://docs.google.com/spreadsheets/d/{SHEET_ID}/edit?host=169.254.169.254")
            == SHEET_ID,
        )
        check(
            "Google's own download hosts pass the redirect guard, lookalikes do not",
            _is_google_host("content-sheets.google.com")
            and _is_google_host("doc-10-9g-sheets.googleusercontent.com")
            and not _is_google_host("docs.google.com.evil.com")
            and not _is_google_host("google.com.attacker.net")
            and not _is_google_host(None)
            and not _is_google_host(""),
        )
        check(
            "the proxy stays inside 15 seconds and 10 MB",
            SHEET_FETCH_TIMEOUT == 15.0 and SHEET_FETCH_MAX_BYTES == 10 * 1024 * 1024,
            f"{SHEET_FETCH_TIMEOUT}s / {SHEET_FETCH_MAX_BYTES}B",
        )

        non_google = await client_a.post("/api/integrations/sheets/fetch", json={"url": "http://169.254.169.254/latest/meta-data"})
        check("the sheet proxy refuses non-Google hosts", non_google.status_code == 400, str(non_google.status_code))
        lookalike = await client_a.post("/api/integrations/sheets/fetch", json={"url": "https://docs.google.com.evil.com/spreadsheets/d/x/edit"})
        check("a lookalike host is refused too", lookalike.status_code == 400, str(lookalike.status_code))
        not_sheet = await client_a.post("/api/integrations/sheets/fetch", json={"url": "https://docs.google.com/document/d/x/edit"})
        check("a non-sheet Google link is refused", not_sheet.status_code == 400, str(not_sheet.status_code))
        metadata = await client_a.post(
            "/api/integrations/sheets/fetch",
            json={"url": f"https://evil.com/spreadsheets/d/{SHEET_ID}/edit"},
        )
        check(
            "a genuine id on a foreign host is still refused",
            metadata.status_code == 400,
            str(metadata.status_code),
        )
        anon_sheet = await client.post("/api/integrations/sheets/fetch", json={"url": "https://docs.google.com/spreadsheets/d/x/edit"})
        check("the sheet proxy needs a token", anon_sheet.status_code in (401, 403), str(anon_sheet.status_code))

        # ---------- claimed ids cannot be re-issued ----------
        # A sale is the one record whose create touches five collections, so the ownership
        # check has to run before any of them. These probes assert both halves: the refusal,
        # and that the attacker's own rows never moved either.
        prod_a_before = int((await db.products.find_one({"_id": prod_a}))["quantity_on_hand"])
        prod_b_before = int((await db.products.find_one({"_id": prod_b}))["quantity_on_hand"])

        takeover = await push(client_b, [event("sale", "create", {
            "sale": {
                "id": sale_id_a,
                "receipt_no": f"ISO-TAKEN-{uuid.uuid4().hex[:6].upper()}",
                "branch_id": "MAIN",
                "items": [{
                    "type": "accessory", "entity_id": prod_b, "name": "Isolation Test Charger",
                    "qty": 1, "unit_price": 7500, "line_total": 7500, "cost_price": 1,
                }],
                "subtotal": 7500, "discount": 0, "total": 7500,
                "payments": [{"method": "Cash", "amount": 7500}],
                "payment_status": "paid",
                "created_at": ts(-30), "updated_at": ts(),
            }
        })])
        stolen_v = list(takeover.values())[0]
        check(
            "B cannot publish a sale under A's sale id",
            stolen_v["status"] == "conflict" and "another store" in stolen_v["message"],
            str(stolen_v),
        )
        check("the refusal ships no copy of A's receipt back", stolen_v.get("server_doc") is None, str(stolen_v)[:200])
        stolen = await db.sales.find_one({"_id": sale_id_a})
        check("A's receipt total survives the attempt", float(stolen["total"]) == 15000, str(stolen["total"]))
        check("A still owns the receipt", stolen["tenant_id"] == tenant_a)

        tradein = await push(client_b, [event("sale", "create", {
            "sale": {
                "id": uid("sal"),
                "receipt_no": f"ISO-B-{uuid.uuid4().hex[:6].upper()}",
                "branch_id": "MAIN",
                "items": [{
                    "type": "accessory", "entity_id": prod_b, "name": "Isolation Test Charger",
                    "qty": 1, "unit_price": 7500, "line_total": 7500,
                }],
                "subtotal": 7500, "discount": 0, "total": 7500,
                "payments": [{"method": "Cash", "amount": 7500}],
                "payment_status": "paid",
                "created_at": ts(-30), "updated_at": ts(),
            },
            # A device A bought, re-labelled as B's trade-in: accepting it would move the
            # unit into B's partition and drop it out of A's pulls.
            "trade_in_units": [unit_doc(unit_a)],
        })])
        tradein_v = list(tradein.values())[0]
        check(
            "B cannot absorb A's device by naming it a trade-in",
            tradein_v["status"] == "conflict" and "belongs to another store" in tradein_v["message"],
            str(tradein_v),
        )
        kept_unit = await db.serialized_units.find_one({"_id": unit_a})
        check("A's device keeps its owner", kept_unit["tenant_id"] == tenant_a)
        check("A's device is still on A's shelf", kept_unit["status"] == "in_stock", str(kept_unit["status"]))
        check(
            "both refusals landed before any write",
            int((await db.products.find_one({"_id": prod_b}))["quantity_on_hand"]) == prod_b_before
            and await db.sales.count_documents({"tenant_id": tenant_b}) == 0,
        )

        # ---------- the write wrapper is the backstop ----------
        # stock_ledger is handled without its own ownership check: everything else in the
        # push path funnels through _StampedCollection, which must refuse it there.
        ledger_id = uid("led")
        res_led = await push(client_a, [event("stock_ledger", "adjust", {
            "id": ledger_id, "product_id": prod_a, "change": 3, "reason": "Physical count",
            "created_at": ts(), "updated_at": ts(),
        })])
        check("A can post its own stock adjustment", list(res_led.values())[0]["status"] == "applied", str(list(res_led.values())))
        check(
            "the adjustment moves A's stock by exactly its delta",
            int((await db.products.find_one({"_id": prod_a}))["quantity_on_hand"]) == prod_a_before + 3,
        )
        res_led_b = await push(client_b, [event("stock_ledger", "adjust", {
            "id": ledger_id, "product_id": prod_b, "change": 5, "reason": "Claimed count",
            "created_at": ts(), "updated_at": ts(),
        })])
        led_v = list(res_led_b.values())[0]
        check(
            "B cannot claim A's stock ledger id",
            led_v["status"] == "conflict" and "belongs to another store" in led_v["message"],
            str(led_v),
        )
        led_row = await db.stock_ledger.find_one({"_id": ledger_id})
        check("the ledger line keeps A's tenant and delta", led_row["tenant_id"] == tenant_a and int(led_row["change"]) == 3)

        # ---------- every guarded collection refuses the same takeover ----------
        exp_a = uid("exp")
        await push(client_a, [event("expense", "create", {
            "id": exp_a, "category": "Transport", "amount": 2500, "payment_method": "cash",
            "branch_id": "MAIN", "date": ts()[:10], "created_at": ts(), "updated_at": ts(),
        })])
        shift_a = uid("shf")
        await push(client_a, [event("cash_drawer_shift", "create", {
            "id": shift_a, "staff_name": "Alpha Cashier", "status": "open", "opening_float": 5000,
            "branch_id": "MAIN", "opened_at": ts(), "created_at": ts(), "updated_at": ts(),
        })])
        for label, entity_type, payload in (
            ("device", "serialized_unit", unit_doc(unit_a)),
            ("customer", "customer", {
                "id": backdated_id, "name": "Renamed By B", "customer_type": "walk_in",
                "created_at": ts(), "updated_at": ts(600),
            }),
            ("expense", "expense", {
                "id": exp_a, "category": "Transport", "amount": 999, "branch_id": "MAIN",
                "created_at": ts(), "updated_at": ts(600),
            }),
            ("shift", "cash_drawer_shift", {
                "id": shift_a, "staff_name": "Someone Else", "status": "open", "opening_float": 0,
                "created_at": ts(), "updated_at": ts(600),
            }),
        ):
            res_probe = await push(client_b, [event(entity_type, "update", payload)])
            probe_v = list(res_probe.values())[0]
            check(
                f"B cannot overwrite A's {label} by id",
                probe_v["status"] == "conflict" and "another store" in probe_v["message"],
                str(probe_v),
            )
            check(f"the {label} refusal leaks nothing back", probe_v.get("server_doc") is None, str(probe_v)[:200])
        check(
            "A's customer row is untouched by the rename attempt",
            (await db.customers.find_one({"_id": backdated_id}))["name"] == "Offline Till Customer",
        )
        check(
            "A's expense row is untouched by the re-price attempt",
            float((await db.expenses.find_one({"_id": exp_a}))["amount"]) == 2500,
        )
        check(
            "A's expense keeps the tender it was paid with",
            (await db.expenses.find_one({"_id": exp_a})).get("payment_method") == "cash",
        )
        bogus_expense = uid("exp")
        bad_method = await push(client_a, [event("expense", "create", {
            "id": bogus_expense, "category": "Fuel", "amount": 300, "payment_method": "Cash",
            "branch_id": "MAIN", "date": ts()[:10], "created_at": ts(), "updated_at": ts(),
        })])
        bad_v = list(bad_method.values())[0]
        check(
            "an expense naming a tender the app never issues is refused",
            bad_v["status"] == "conflict",
            str(bad_v)[:200],
        )
        check(
            "the refused expense never reaches the ledger",
            await db.expenses.count_documents({"_id": bogus_expense}) == 0,
        )
        kept_shift = await db.cash_drawer_shifts.find_one({"_id": shift_a})
        check(
            "A's drawer keeps its own float and staff name",
            kept_shift["tenant_id"] == tenant_a
            and float(kept_shift["opening_float"]) == 5000
            and kept_shift["staff_name"] == "Alpha Cashier",
            str(kept_shift)[:200],
        )

        # ---------- NoSQL operator injection through a sync payload ----------
        prod_count = await db.products.count_documents({})
        flat = await client_b.post("/api/sync/push", json={"events": [
            event("product", "update", {"id": prod_a, "quantity_on_hand": {"$ne": None}, "updated_at": ts(600)}),
        ]})
        check("a top-level $-operator is rejected before it reaches Mongo", flat.status_code == 422, str(flat.text)[:200])
        nested = await client_b.post("/api/sync/push", json={"events": [
            event("product", "update", {"id": prod_a, "compatible_models": [{"$regex": ".*"}], "updated_at": ts(600)}),
        ]})
        check("a $-operator buried in a nested list is rejected too", nested.status_code == 422, str(nested.status_code))
        deep_tree: dict[str, Any] = {"id": uid("cus"), "name": "Deep", "created_at": ts(), "updated_at": ts()}
        cursor_node = deep_tree
        for _ in range(30):
            cursor_node["inner"] = cursor_node = {}
        endless = await client_b.post("/api/sync/push", json={"events": [event("customer", "create", deep_tree)]})
        check("an absurdly nested payload is refused rather than walked", endless.status_code == 422, str(endless.status_code))
        check(
            "the rejected batches wrote nothing at all",
            await db.products.count_documents({}) == prod_count
            and int((await db.products.find_one({"_id": prod_a}))["quantity_on_hand"]) == prod_a_before + 3,
        )

        # ---------- reserved platform names ----------
        reserved_reg = await client.post("/api/auth/register", json={
            "business_name": "Copycat Root", "owner_name": "Attacker", "email": "", "phone": "",
            "username": RESERVED_ADMIN, "password": "AnotherPass123", "pin": "9999",
            "currency_code": "NGN",
        })
        check("signup refuses to hand out a reserved super-admin name", reserved_reg.status_code == 403, str(reserved_reg.status_code))
        reserved_staff = await client_a.post("/api/auth/users", json={
            "username": RESERVED_ADMIN, "display_name": "Sneaky", "role": "cashier",
            "password": "StaffPass123", "pin": "2468",
        })
        check("an owner cannot mint the reserved name as staff either", reserved_staff.status_code == 403, str(reserved_staff.status_code))
        check(
            "no account exists under the reserved name",
            await db.users.count_documents({"username": RESERVED_ADMIN}) == 0,
        )
        reg_rows = await db.login_attempts.find({"_id": {"$regex": "^register:"}}).to_list(5)
        check(
            "a refused signup is counted against the per-IP register budget",
            bool(reg_rows) and int(reg_rows[0]["count"]) >= 1,
            str(reg_rows),
        )
        check("a normal owner still cannot reach the fleet", (await client_a.get("/api/super-admin/kpis")).status_code in (401, 403))

        # ---------- guessing ceilings ----------
        locky = await register_store(client, "Locky", "7777")
        locky_name = locky["user"]["username"]
        bad = None
        for _ in range(3):
            bad = await client.post("/api/auth/login", json={"username": locky_name, "password": "WrongPass123"})
        check("a wrong password is still a plain 401 below the ceiling", bad.status_code == 401, str(bad.status_code))
        rows = await db.login_attempts.find({"_id": {"$regex": locky_name}}).to_list(5)
        check("failures are counted per account", bool(rows) and int(rows[0]["count"]) == 3, str(rows))
        ok_again = await client.post("/api/auth/login", json={"username": locky_name, "password": locky["password"]})
        check("the right password inside the window still gets in", ok_again.status_code == 200, str(ok_again.status_code))
        check("a success clears the counter", await db.login_attempts.count_documents({"_id": {"$regex": locky_name}}) == 0)
        last = None
        for _ in range(LOGIN_MAX_ATTEMPTS):
            last = await client.post("/api/auth/login", json={"username": locky_name, "password": "WrongPass123"})
        check("every attempt up to the ceiling is a 401", last.status_code == 401, str(last.status_code))
        blocked = await client.post("/api/auth/login", json={"username": locky_name, "password": "WrongPass123"})
        check("past the ceiling the form stops answering", blocked.status_code == 429, str(blocked.status_code))
        check(
            "the lockout tells the caller how long to wait",
            int(blocked.headers.get("retry-after") or 0) > 0,
            str(dict(blocked.headers)),
        )
        right = await client.post("/api/auth/login", json={"username": locky_name, "password": locky["password"]})
        check("the lockout covers the correct password too", right.status_code == 429, str(right.status_code))
        check("one locked account does not lock out its neighbours", (
            await client.post("/api/auth/login", json={"username": "bravo@example.test", "password": b["password"]})
        ).status_code == 200)

        client_locky = httpx.AsyncClient(
            transport=transport, base_url="http://testserver", timeout=30,
            headers={"Authorization": f"Bearer {locky['access_token']}"},
        )
        pin_bad = None
        for _ in range(LOGIN_MAX_ATTEMPTS):
            pin_bad = await client_locky.post("/api/auth/verify-pin", json={"pin": "1111"})
        check("a wrong manager PIN is a 401 up to the ceiling", pin_bad.status_code == 401, str(pin_bad.status_code))
        pin_blocked = await client_locky.post("/api/auth/verify-pin", json={"pin": "7777"})
        check("the PIN oracle stops answering after ten guesses", pin_blocked.status_code == 429, str(pin_blocked.status_code))

        # ---------- cashier redaction travels on the pull, not just the record endpoint ----------
        cashier_row = await db.users.find_one({"tenant_id": tenant_a, "role": "cashier"})
        cashier_re = await client.post(
            "/api/auth/login", json={"username": cashier_row["username"], "password": "StaffPass123"}
        )
        check("the test cashier can sign in again", cashier_re.status_code == 200, str(cashier_re.status_code))
        client_cashier2 = httpx.AsyncClient(
            transport=transport, base_url="http://testserver", timeout=30,
            headers={"Authorization": f"Bearer {cashier_re.json()['access_token']}"},
        )
        pull_cashier = await pull(client_cashier2)
        check(
            "a cashier pulls no audit snapshots",
            pull_cashier["audit_logs"] == [],
            str(pull_cashier["audit_logs"])[:200],
        )
        check("a cashier pulls no staff list", pull_cashier["users"] == [], str(pull_cashier["users"]))
        check("a cashier pulls no expenses", pull_cashier["expenses"] == [], str(pull_cashier["expenses"]))
        check(
            "a cashier pulls no drawer they never opened",
            pull_cashier["cash_drawer_shifts"] == [],
            str(pull_cashier["cash_drawer_shifts"]),
        )
        check(
            "the cashiers' sales copy holds no cost prices",
            bool(pull_cashier["sales"]) and all("cost_price" not in str(s) for s in pull_cashier["sales"]),
            str(pull_cashier["sales"])[:200],
        )
        audit_row = await db.audit_logs.find_one({"tenant_id": tenant_a})
        check("the owner's activity is auditable server-side", audit_row is not None)
        audit_id = (audit_row or {}).get("_id", "")
        cash_audit = (await client_cashier2.get(
            "/api/sync/record", params={"entity_type": "audit_log", "record_id": audit_id}
        )).json()
        check(
            "a cashier cannot read an audit snapshot by id either",
            cash_audit["found"] is False and bool(cash_audit.get("reason")),
            str(cash_audit)[:200],
        )
        check("the owner reads its own audit snapshot", (await client_a.get(
            "/api/sync/record", params={"entity_type": "audit_log", "record_id": audit_id}
        )).json()["found"] is True)
        check("B cannot read A's audit snapshot by id", (await client_b.get(
            "/api/sync/record", params={"entity_type": "audit_log", "record_id": audit_id}
        )).json()["found"] is False)

        # ---------- a payload has a ceiling, in both directions ----------
        from app.models import SyncEventIn, _MAX_PAYLOAD_UNITS  # noqa: PLC0415

        oversized = {"id": uid("sal"), "note": "z" * (_MAX_PAYLOAD_UNITS + 1_000)}
        legal = {"id": uid("sal"), "note": "y" * 20_000, "items": [{"name": "cable", "qty": i} for i in range(200)]}
        try:
            SyncEventIn(client_event_id=uid("evt"), entity_type="sale", action="create",
                        payload=oversized, created_at=ts())
            model_refused = False
        except ValueError:
            model_refused = True
        check(
            "a payload past the ceiling fails validation",
            model_refused,
        )
        try:
            SyncEventIn(client_event_id=uid("evt"), entity_type="sale", action="create",
                        payload=legal, created_at=ts())
            model_accepts = True
        except ValueError as exc:
            model_accepts = False
            check("a real-sized sale still validates", False, str(exc))
        if model_accepts:
            check("a real-sized sale still validates", True)
        sales_before = await db.sales.count_documents({"tenant_id": tenant_a})
        fat_push = await client_b.post("/api/sync/push", json={"events": [{
            "client_event_id": uid("evt"), "entity_type": "sale", "action": "create",
            "payload": oversized, "created_at": ts(),
        }]})
        check(
            "the HTTP layer refuses an oversized body with 422",
            fat_push.status_code == 422,
            str(fat_push.status_code),
        )
        check(
            "the refused body wrote nothing",
            await db.sales.count_documents({"tenant_id": tenant_b}) == 0
            and await db.sales.count_documents({"tenant_id": tenant_a}) == sales_before,
        )

        # ---------- one store cannot claim another's payment ----------
        ref_a = f"uch-{tenant_a[:8]}-isoPayment01"
        await db.billing_transactions.insert_one({
            "_id": ref_a, "id": ref_a, "reference": ref_a, "tenant_id": tenant_a,
            "provider": "paystack", "status": "pending", "amount": 5000, "currency": "NGN",
            "plan_id": "pro", "billing_cycle": "monthly",
            "created_at": ts(), "updated_at": ts(),
        })
        sub_b_before = await db.subscriptions.find_one({"_id": tenant_b})
        b_probe = await client_b.get(f"/api/billing/verify/{ref_a}")
        check(
            "B is refused before Paystack is ever asked about A's reference",
            b_probe.status_code == 403,
            str(b_probe.status_code),
        )
        check(
            "a reference this store never minted is refused too",
            (await client_a.get("/api/billing/verify/uch-00000000-notmine01")).status_code == 403,
        )
        check(
            "A's own row is still visible to A, so the refusal is about ownership",
            ref_a in [t.get("reference") for t in (await client_a.get("/api/billing/transactions")).json().get("transactions", [])],
        )
        forged = json.dumps({
            "event": "charge.success",
            "data": {
                "reference": ref_a, "amount": 500000, "currency": "NGN",
                "metadata": {"tenant_id": tenant_b, "plan_id": "business", "billing_cycle": "monthly"},
            },
        }).encode("utf-8")
        good_sig = hmac.new(PAYSTACK_KEY.encode("utf-8"), forged, hashlib.sha512).hexdigest()
        hook_bad = await client.post(
            "/api/billing/webhook/paystack", content=forged,
            headers={"x-paystack-signature": "0" * 128},
        )
        hook_forged = await client.post(
            "/api/billing/webhook/paystack", content=forged,
            headers={"x-paystack-signature": good_sig, "content-type": "application/json"},
        )
        check("an unsigned webhook is refused", hook_bad.status_code == 401, str(hook_bad.status_code))
        check(
            "a correctly signed webhook still cannot re-point a payment at another store",
            hook_forged.status_code == 400,
            f"{hook_forged.status_code} {hook_forged.text[:160]}",
        )
        check(
            "the refused webhook leaves the charge pending under its real owner",
            (await db.billing_transactions.find_one({"_id": ref_a}))["status"] == "pending",
        )
        check(
            "the refused webhook did not upgrade B",
            (await db.subscriptions.find_one({"_id": tenant_b})) == sub_b_before,
        )

        # ---------- manager override PIN: who may approve, and who is told ----------
        mgr_resp = await client_a.post("/api/auth/users", json={
            "username": f"iso-alpha-mgr-{uuid.uuid4().hex[:8]}",
            "display_name": "Alpha Manager", "role": "store_manager",
            "password": "StaffPass123", "pin": "4821",
        })
        check("the owner can hire a store manager", mgr_resp.status_code == 201, str(mgr_resp.status_code))
        mgr_row = await db.users.find_one({"tenant_id": tenant_a, "role": "store_manager"})
        mgr_id = mgr_row["_id"]
        cashier_id = cashier_row["_id"]

        ok_approval = await client_cashier2.post("/api/auth/verify-manager-pin", json={
            "manager_id": mgr_id, "pin": "4821", "reason": "Void a mis-rung sale",
        })
        check(
            "a manager PIN clears a cashier's override",
            ok_approval.status_code == 200 and ok_approval.json()["valid"] is True,
            str(ok_approval.text)[:160],
        )
        check(
            "the answer names the approver and the role that cleared it",
            ok_approval.json()["manager_role"] == "store_manager"
            and ok_approval.json()["manager_name"] == "Alpha Manager",
            str(ok_approval.json()),
        )
        approval_row = await db.audit_logs.find_one(
            {"tenant_id": tenant_a, "action": "manager_override_approved"}
        )
        check("an approved override is auditable", approval_row is not None)
        check(
            "the audit entry separates the asker from the approver",
            approval_row is not None
            and approval_row["requested_by"] == cashier_id
            and approval_row["approved_by"] == mgr_id,
            str(approval_row and {k: approval_row.get(k) for k in ("requested_by", "approved_by")})[:200],
        )

        self_approval = await client_cashier2.post(
            "/api/auth/verify-manager-pin", json={"manager_id": cashier_id, "pin": "1357"}
        )
        check(
            "a cashier's own correct PIN cannot approve an override",
            self_approval.status_code == 403,
            str(self_approval.status_code),
        )
        bad_pin = await client_cashier2.post(
            "/api/auth/verify-manager-pin", json={"manager_id": mgr_id, "pin": "0000"}
        )
        check("a wrong manager PIN is refused", bad_pin.status_code == 403, str(bad_pin.status_code))
        still_in = await client_cashier2.get("/api/auth/me")
        check(
            "the refusal answers 403, so the cashier stays signed in with the cart intact",
            still_in.status_code == 200,
            str(still_in.status_code),
        )
        ghost = await client_cashier2.post(
            "/api/auth/verify-manager-pin", json={"manager_id": uid("nobody"), "pin": "4821"}
        )
        check(
            "an unknown approver gets the same answer as a wrong PIN",
            ghost.status_code == 403 and ghost.json()["detail"] == bad_pin.json()["detail"],
            str(ghost.text)[:160],
        )
        b_approval = await client_b.post(
            "/api/auth/verify-manager-pin", json={"manager_id": mgr_id, "pin": "4821"}
        )
        check(
            "another store cannot burn a manager PIN it does not own",
            b_approval.status_code == 403,
            str(b_approval.status_code),
        )
        check(
            "the cross-tenant probe left no approval anywhere",
            await db.audit_logs.count_documents({
                "action": "manager_override_approved", "approved_by": mgr_id
            }) == 1,
        )
        check(
            "the same PIN still works for the store that owns it",
            (await client_a.post("/api/auth/verify-manager-pin", json={
                "manager_id": mgr_id, "pin": "4821", "reason": "",
            })).status_code == 200,
        )
        throttled = None
        for _ in range(LOGIN_MAX_ATTEMPTS):
            throttled = await client_b.post(
                "/api/auth/verify-manager-pin", json={"manager_id": mgr_id, "pin": "0000"}
            )
        check(
            "the override oracle is capped like every other PIN oracle",
            throttled is not None and throttled.status_code == 429,
            str(throttled and throttled.status_code),
        )

        # ---------- the drawer opens, closes once and stays shut ----------
        drawer = uid("shf")
        opened = await push(client_cashier2, [event("cash_drawer_shift", "create", {
            "id": drawer, "staff_id": cashier_id, "staff_name": "Alpha Cashier", "till_label": "TILL-2",
            "status": "open", "opening_float": 5000, "expected_cash": 5000, "counted_cash": 0,
            "variance": 0, "branch_id": "MAIN", "opened_at": ts(-7200), "created_at": ts(-7200),
            "updated_at": ts(-7200),
        })])
        check(
            "a cashier may open their own drawer",
            list(opened.values())[0]["status"] == "applied",
            str(list(opened.values())),
        )
        open_row = await db.cash_drawer_shifts.find_one({"_id": drawer})
        check(
            "the drawer keeps its tenant, till label and float",
            open_row["tenant_id"] == tenant_a and open_row["till_label"] == "TILL-2"
            and float(open_row["opening_float"]) == 5000,
            str(open_row)[:200],
        )
        close_payload = {
            "id": drawer, "staff_id": cashier_id, "staff_name": "Alpha Cashier", "till_label": "TILL-2",
            "status": "closed", "opening_float": 5000, "expected_cash": 42000, "counted_cash": 41500,
            "counted_pos": 3000, "variance": 999999, "notes": "Two notes torn at the edge",
            "approved_by": mgr_id, "approved_by_name": "Alpha Manager", "branch_id": "MAIN",
            "opened_at": ts(-7200), "closed_at": ts(), "created_at": ts(-7200), "updated_at": ts(60),
        }
        closed = await push(client_cashier2, [event("cash_drawer_shift", "update", close_payload)])
        check(
            "the count is written by the cashier who made it",
            list(closed.values())[0]["status"] == "applied",
            str(list(closed.values())),
        )
        closed_row = await db.cash_drawer_shifts.find_one({"_id": drawer})
        check(
            "the server recomputes the variance instead of trusting the client",
            float(closed_row["variance"]) == -500.0 and closed_row["status"] == "closed",
            str(closed_row["variance"]),
        )
        check("the counted POS slips ride along", float(closed_row["counted_pos"]) == 3000)
        close_audit = await db.audit_logs.find_one(
            {"tenant_id": tenant_a, "entity_id": drawer, "action": "shift_closed"}
        )
        check("closing a drawer is audited server-side", close_audit is not None)
        check(
            "the shift_closed entry carries the money the PIN was keyed over",
            close_audit is not None
            and float(close_audit["amount_delta"]) == -500.0
            and close_audit["requested_by"] == cashier_id
            and close_audit["approved_by"] == mgr_id,
            str(close_audit and {k: close_audit.get(k) for k in ("requested_by", "approved_by", "amount_delta")})[:200],
        )
        replay = await push(client_cashier2, [event("cash_drawer_shift", "update", close_payload)])
        check(
            "the same close replays as a duplicate, never as a rewrite",
            list(replay.values())[0]["status"] == "duplicate",
            str(list(replay.values())),
        )
        reopen = await push(client_cashier2, [event("cash_drawer_shift", "update", {
            **close_payload, "status": "open", "counted_cash": 0, "variance": 0, "updated_at": ts(3600),
        })])
        reopen_v = list(reopen.values())[0]
        check(
            "a closed drawer refuses to be reopened",
            reopen_v["status"] == "conflict" and "closed and locked" in reopen_v["message"],
            str(reopen_v)[:200],
        )
        check(
            "the refusal hands the till back the locked count",
            reopen_v.get("server_doc") is not None
            and float(reopen_v["server_doc"]["counted_cash"]) == 41500,
            str(reopen_v)[:200],
        )
        check(
            "the signed-off count survived the attempt",
            float((await db.cash_drawer_shifts.find_one({"_id": drawer}))["counted_cash"]) == 41500,
        )
        b_drawer = await push(client_b, [event("cash_drawer_shift", "update", {
            **close_payload, "counted_cash": 1, "variance": 0, "updated_at": ts(7200),
        })])
        b_drawer_v = list(b_drawer.values())[0]
        check(
            "another store cannot rewrite a locked drawer by guessing its id",
            b_drawer_v["status"] == "conflict" and "another store" in b_drawer_v["message"],
            str(b_drawer_v)[:200],
        )
        negative = await push(client_cashier2, [event("cash_drawer_shift", "create", {
            "id": uid("shf"), "staff_id": cashier_id, "staff_name": "Alpha Cashier", "status": "closed",
            "opening_float": 0, "expected_cash": 1000, "counted_cash": -1000, "variance": 0,
            "branch_id": "MAIN", "created_at": ts(), "updated_at": ts(),
        })])
        check(
            "a drawer cannot be counted into negative cash",
            list(negative.values())[0]["status"] == "conflict",
            str(list(negative.values())),
        )

        # ---------- drawer visibility follows the role, not the tenant ----------
        mgr_drawer = uid("shf")
        await push(client_a, [event("cash_drawer_shift", "create", {
            "id": mgr_drawer, "staff_id": mgr_id, "staff_name": "Alpha Manager", "status": "open",
            "opening_float": 20000, "expected_cash": 20000, "counted_cash": 0, "variance": 0,
            "branch_id": "MAIN", "created_at": ts(), "updated_at": ts(),
        })])
        cashier_drawers = (await pull(client_cashier2))["cash_drawer_shifts"]
        check(
            "a cashier is sent their own drawer and nobody else's",
            any(s["id"] == drawer for s in cashier_drawers)
            and not any(s["id"] == mgr_drawer for s in cashier_drawers),
            str([s.get("id") for s in cashier_drawers]),
        )
        owner_drawers = (await pull(client_a))["cash_drawer_shifts"]
        check(
            "the owner sees every drawer in the store",
            {drawer, mgr_drawer} <= {s["id"] for s in owner_drawers},
            str([s.get("id") for s in owner_drawers]),
        )

        # ---------- transport hardening ----------
        hdr_resp = await client.get("/api/health")
        check("the API refuses MIME sniffing", hdr_resp.headers.get("x-content-type-options") == "nosniff", str(dict(hdr_resp.headers)))
        check("the API refuses to be framed", hdr_resp.headers.get("x-frame-options") == "DENY")
        check("referrer leakage is limited", hdr_resp.headers.get("referrer-policy") == "strict-origin-when-cross-origin")
        check("API responses are not cacheable", "no-store" in (hdr_resp.headers.get("cache-control") or ""))
        check(
            "health reports status without leaking the connection string",
            "mongodb" not in str(hdr_resp.json()).lower(),
            str(hdr_resp.json()),
        )
        err = await client.post("/api/sync/push", json={"events": [event("bogus", "create", {})]})
        check("a malformed request never echoes a stack trace", "Traceback" not in err.text, err.text[:200])

        await client_locky.aclose()
        await client_cashier2.aclose()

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
        # Enumerated from the live database instead of the list above, so a collection added
        # next month is covered the day it first stores a row rather than the day someone
        # remembers to edit this test. login_attempts is the deliberate exception: it is keyed
        # by address + identifier before anyone is authenticated, so there is no tenant to name.
        globally_keyed = {"login_attempts", "subscriptions"}
        untagged = []
        for name in await db.list_collection_names():
            if name in globally_keyed:
                continue
            count = await db[name].count_documents({"tenant_id": {"$exists": False}})
            if count:
                untagged.append(f"{name}:{count}")
        check("every collection in the database is tenant-tagged", not untagged, str(untagged))
        check(
            "the sweep saw more than the hand-written list",
            len(set(await db.list_collection_names()) - globally_keyed) >= len(TENANTED_COLLECTIONS) - 2,
            str(await db.list_collection_names()),
        )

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
