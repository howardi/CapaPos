# CapaPOS — Offline-First Inventory & POS

Production-ready PWA for electronics retail (phones, computers, accessories) that works **fully offline** and syncs automatically when online.

- **Frontend:** React + TypeScript + Vite + Tailwind CSS + PWA (Service Worker) + Dexie.js (IndexedDB)
- **Backend:** Python FastAPI + Motor (async MongoDB driver) + JWT auth
- **Database:** MongoDB Atlas (works with any MongoDB, incl. local)
- **Sync:** outbox pattern — every mutation is written locally first, queued with a `client_event_id`, and pushed idempotently; server changes come back as deltas.

## Features

| Area | What you get |
| --- | --- |
| POS Terminal | Scanner-ready smart search (barcode / SKU / IMEI / serial), mixed cart (serialized + bulk), discounts (fixed/%), split payments (Cash / Bank Transfer / POS Card), customer attach, offline checkout, printable 58mm/80mm thermal receipt with exact IMEI, warranty expiry and QR |
| Trade-In / Swap | Attach a trade-in device to a sale: IMEI/serial intake, condition & tested-by, agreed trade-in value offset, trade-in receipts |
| Inventory | Serialized devices (IMEI1/IMEI2/serial, condition, battery health, carrier lock, warranty) and bulk accessories (SKU, barcode, compatible models, reorder level, low-stock alerts), multi-line IMEI paste intake, quick restock `+qty`, 21 pre-defined accessory categories (speakers, earbuds, wearables, power, gaming…) |
| Stock alerts | Low-stock rule `quantity_on_hand <= reorder_level` — bell notification, Inventory nav badge, Dashboard card, and a post-checkout warning when a sale crosses the threshold |
| Customers | Customer directory (phone/name/email) and per-device timeline — full IMEI lifecycle: intake → sale → return → transfer |
| Branches & transfers | Multi-branch store profiles with stock transfers between branches (in-transit tracking, receive with verification) |
| Label printing | Printable sticker labels with CODE128 barcode + IMEI/serial, model and price for shelf/box labeling |
| Warranty lookup | IMEI/serial → purchase date, customer, receipt, warranty status, return history |
| Sales & Returns | Full history, return/refund workflow with optional restock (`returned` / `in_stock`), End-of-Day Z-Report with profit/margin analytics grouped by payment method + CSV export |
| Import / Export Center | Fully offline Excel import/export (SheetJS) with templates, column auto-mapping and preview validation; optional Google Sheets two-way sync (OAuth, server-side token storage) with graceful fallback when unconfigured |
| Receipts & printing | Three templates — 58mm thermal (stacked), 80mm thermal, A4 invoice (signature line) — with per-store print settings: copies, auto-print, font scale, margins, content toggles |
| Sync Center | Live queue view, manual "Sync Now", conflict review and resolution (admin/manager) |
| Offline login | 4–6 digit PIN unlock cached locally (salted SHA-256, same algorithm server & client) |
| Hardening | Exponential backoff sync retries (30s → 10min cap), claim-first idempotency so re-pushed events can never double-deduct stock, downloadable JSON backup of the full local database |
| RBAC | `super_admin` (platform), `owner_admin`, `store_manager`, `cashier` — cost prices and profit hidden from cashiers, stock/return/settings gated by role (enforced in UI and on the server) |
| Multi-tenant SaaS | Every store is an isolated tenant: `/register` self-serve onboarding (auto-created tenant + main branch + settings + owner), staff sign-in via store slug, per-tenant IndexedDB (`CapaPOS_<tenant_id>`), tenant-scoped unique SKUs/IMEIs/receipts, plan limits (trial/starter/pro/enterprise) with graceful upgrade messages, super-admin console to suspend / reactivate / re-plan tenants |

## Project layout

```
backend/            FastAPI app
  app/
    main.py         app factory, CORS, /api/health
    config.py       env-driven settings
    db.py           Motor client + tenant-scoped indexes (legacy global-unique indexes auto-dropped)
    security.py     bcrypt passwords, salted-SHA256 PINs, JWT (embeds tenant_id), RBAC deps
    plans.py        plan defaults, limit enforcement, tenant status checks
    seed.py         creates super_admin + seed tenant (owner_admin + settings)
    routes/
      auth.py       POST /api/auth/login (store slug), POST /api/auth/register, GET /api/auth/me
      users.py      user management (admin only), PIN verify
      tenants.py    super-admin console (list/suspend/reactivate/plan) + branch management
      sync.py       POST /api/sync/push (claim-first idempotent), GET /api/sync/pull?since=
      inventory.py  GET /api/inventory/lookup?q=
      reports.py    GET /api/reports/summary?from=&to=
      integrations.py  Google Sheets OAuth + export/import (server-side, per-tenant token storage)
  tests/
    test_isolation.py  automated multi-tenant isolation test (38 checks)
frontend/           React PWA
  src/
    db/dexie.ts         IndexedDB schema, per-tenant DB proxy (switchTenantDb), outbox writes
    services/syncEngine.ts  push/pull worker ('online' event + 30s interval, exponential backoff)
    services/api.ts     REST client with JWT + 401 handling
    context/            Auth (tenant session, offline PIN), Sync status, Toasts
    components/         ReceiptView (3 templates), StockAlertBell, Layout…
    pages/              Register, Login, Dashboard, POS, Inventory, Warranty, Sales, Z-Report,
                        Sync, Settings (store/printing/users/branches), Super Admin, Import/Export
    lib/categories.ts   accessory category catalogue
```

## Setup

### 1. Backend

```bash
cd backend
python -m venv .venv
.venv/Scripts/activate        # Windows (Git Bash)  |  source .venv/bin/activate (macOS/Linux)
pip install -r requirements.txt
cp .env.example .env          # set MONGO_URI (Atlas or local), JWT_SECRET, admin credentials
python -m app.seed            # creates super_admin + the seed tenant's owner_admin
uvicorn app.main:app --reload --port 8000
```

Seeding creates two accounts:

- **Platform super admin** — username `superadmin`, password `SuperAdmin123!`, PIN `0000` (tenant-less; logs in with the store slug field **blank** and lands on the Super Admin console).
- **Seed tenant staff** — store slug `main`, username `admin`, password `ChangeMe123!`, PIN `1234`.

All of these are configurable in `.env` (`SUPER_ADMIN_*`, `ADMIN_*`, `SEED_TENANT_*`) — change them before seeding any shared environment.

**Self-serve onboarding:** new stores register themselves at the app's **Create a free account** screen (`POST /api/auth/register`) — the store slug is auto-generated from the business name if not supplied, and registration auto-logs the owner into an empty dashboard.

**Google Sheets sync (optional):** set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and `GOOGLE_REDIRECT_URI` in `.env` (OAuth web client from console.cloud.google.com; redirect URI must match exactly). Tokens are stored server-side only and never synced to clients. When unconfigured, the app still works — Excel import/export is fully offline and the Google card shows a "not configured" notice.

> Note: conflict-safe multi-document writes use pre-check + apply (no transactions), so a standalone `mongod` works. On Atlas (replica set) this is production-safe.

### 2. Frontend

```bash
cd frontend
npm install
cp .env.example .env.local    # VITE_API_URL, default http://localhost:8000
npm run dev                   # http://localhost:5173
```

Production build: `npm run build` → static output in `frontend/dist` (PWA service worker included).

### 3. Local MongoDB (optional, for testing)

```bash
docker run -d --name capapos-mongo -p 27017:27017 mongo:7
```

## Multi-tenant architecture

- **Hierarchy:** Platform (`super_admin`) → Tenant (`tenant_id`) → Branch (`branch_id`) → Staff. Every business-data collection carries a `tenant_id`, and uniqueness (SKU, barcode, IMEI, serial, receipt number, `client_event_id`, username) is enforced by **tenant-scoped compound indexes** — two stores can hold the same IMEI without colliding. Pre-multi-tenant global-unique indexes are dropped automatically on startup.
- **Zero trust:** the tenant id is taken **only** from the verified JWT (embedded at login and cross-checked against the user document on every request). Tenant ids in request bodies, paths or query strings are ignored — a pushed sync event whose `tenant_id` doesn't match the caller's JWT is rejected as a `conflict`. Suspended tenants are blocked at the auth layer (403 on login and on any existing token).
- **Client isolation:** the PWA opens a separate IndexedDB per tenant — `CapaPOS_<tenant_id>` — so cached data, offline PIN hashes and unsynced outbox events can never bleed between stores sharing a device. Logging out warns when the current tenant still has unsynced events (they are kept, not wiped).
- **Plans:** each tenant has a `plan` object — `trial` / `starter` / `pro` / `enterprise`, status `active` / `suspended` / `expired`, and limits (`max_branches`, `max_users`, `max_devices`, `allow_google_sheets`, `allow_credit_sales`, `allow_audit_log`; `-1` = unlimited). Limits are enforced gracefully with an "Upgrade your plan…" message (as sync conflicts for offline pushes); the super-admin console (Super Admin page, `/api/super-admin/*`) lists tenants with user/branch counts, suspends/reactivates, and edits plans.
- **Isolation test:** `cd backend && .venv/Scripts/python tests/test_isolation.py` — 38 automated checks covering same-SKU/IMEI intake across two tenants, cross-tenant read/modify/sync rejection, slug-required staff login, cashier RBAC (owner_admin + super-admin routes), suspension and plan-limit enforcement.

## Sync & conflict model

- Every local mutation writes to IndexedDB **and** appends an event to `sync_queue` in one transaction.
- The sync worker pushes pending events (`POST /api/sync/push`) then pulls deltas (`GET /api/sync/pull?since=`), on `online` events and every 30s. The navbar badge shows `Online • Synced`, `Syncing…`, `Offline • N pending`, or `Conflict Alert`.
- **Exponential backoff:** consecutive failures back the retry off from 30s up to a 10-minute cap; any success or reconnect resets it.
- **Idempotency:** each `client_event_id` is claimed atomically (unique insert, `processing` status) **before** it is applied. A replay returns `duplicate` — an offline checkout re-pushed after reconnect can never double-deduct stock. If a claim is stuck in `processing` (server died mid-apply), the Sync Center Retry confirms server state first.
- **Bulk accessories:** quantities only ever change via `stock_ledger` deltas — the server ignores `quantity_on_hand` on product updates and refuses adjustments that would go negative.
- **Serialized units:** events are processed in chronological order; the first terminal to sell an IMEI wins. A second sale of the same IMEI becomes a `conflict` for an admin/manager to resolve in the Sync Center.
- Stale writes (older `updated_at` than the server copy) are rejected as conflicts rather than silently overwriting.
- **Local backup:** Settings → Download Local Backup exports the full IndexedDB (products, units, sales, customers, ledger, transfers, queue) as a JSON file — keep it somewhere safe.

## API reference

| Endpoint | Auth | Purpose |
| --- | --- | --- |
| `POST /api/auth/register` | — | public store signup → auto-creates tenant + branch + settings + owner_admin, returns JWT (auto-login) |
| `POST /api/auth/login` | — | `store_slug` + username/password → JWT + cached offline users (PIN hashes) + tenant + settings; no slug = super-admin login |
| `POST /api/auth/users` / `PATCH /api/auth/users/{id}` | owner_admin | create / edit staff (password, PIN, role, active) |
| `POST /api/sync/push` | any | idempotent batch processor (sale / serialized_unit / stock_ledger / product / customer / transfer / settings); cashier limited to sale + customer; events must match the JWT tenant |
| `GET /api/sync/pull?since=<iso>` | any | delta fetch for all collections since last sync (tenant-scoped) |
| `GET /api/inventory/lookup?q=` | any | product/IMEI/barcode search (tenant-scoped) |
| `GET /api/reports/summary?from=&to=` | any | totals, payment breakdown; gross profit manager+ only |
| `GET /api/branches` / `POST /api/branches` | staff / manager+ | list or create branches (plan-limited) |
| `GET /api/super-admin/tenants` | super_admin | platform console: all tenants with user/branch counts |
| `POST /api/super-admin/tenants/{id}/suspend` / `/reactivate` | super_admin | block / restore tenant logins |
| `PATCH /api/super-admin/tenants/{id}/plan` | super_admin | change plan name, status or limits |
| `GET /api/integrations/google-sheets/status` | any | OAuth configured/authorized/linked status (always 200) |
| `GET /api/integrations/google-sheets/authorize` | manager+ | returns Google OAuth consent URL (state carries tenant) |
| `POST /api/integrations/google-sheets/export` | manager+ | export Summary / Serialized Units / Accessories / Payments tabs to a Google Sheet |
| `POST /api/integrations/google-sheets/import` | manager+ | read Serialized Units + Accessories tabs back from a Google Sheet |
| `GET /api/health` | — | service + database status |

## Security notes

- Passwords are bcrypt-hashed; PINs are salted SHA-256 (same scheme client & server so offline unlock works). PINs are 4–6 digits, so treat the offline cache as terminal-level security, not strong auth.
- Never commit `.env` files (both `.env.example` files are templates only).
- Cashiers cannot see cost prices, profit, or push stock mutations — the server rejects cashier stock events.
- Tenant ids are never trusted from client input: every scoped query uses the JWT-verified tenant, and cross-tenant sync events are rejected as conflicts.
- Google OAuth tokens are stored server-side keyed by tenant and never synced to clients.
