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
| Inventory | Serialized devices (IMEI1/IMEI2/serial, condition, battery health, carrier lock, warranty) and bulk accessories (SKU, barcode, compatible models, reorder level, low-stock alerts), multi-line IMEI paste intake, quick restock `+qty` |
| Warranty lookup | IMEI/serial → purchase date, customer, receipt, warranty status, return history |
| Sales & Returns | Full history, return/refund workflow with optional restock (`returned` / `in_stock`), printable End-of-Day Z-Report grouped by payment method |
| Sync Center | Live queue view, manual "Sync Now", conflict review and resolution (admin/manager) |
| Offline login | 4–6 digit PIN unlock cached locally (salted SHA-256, same algorithm server & client) |
| RBAC | `owner_admin`, `store_manager`, `cashier` — cost prices and profit hidden from cashiers, stock/return/settings gated by role |

## Project layout

```
backend/            FastAPI app
  app/
    main.py         app factory, CORS, /api/health
    config.py       env-driven settings
    db.py           Motor client + indexes
    security.py     bcrypt passwords, salted-SHA256 PINs, JWT, RBAC deps
    seed.py         creates default owner_admin + store settings
    routes/
      auth.py       POST /api/auth/login, GET /api/auth/me
      users.py      user management (admin only), PIN verify
      sync.py       POST /api/sync/push (idempotent), GET /api/sync/pull?since=
      inventory.py  GET /api/inventory/lookup?q=
      reports.py    GET /api/reports/summary?from=&to=
frontend/           React PWA
  src/
    db/dexie.ts         IndexedDB schema + local-first mutation helpers (outbox writes)
    services/syncEngine.ts  push/pull worker ('online' event + 30s interval)
    services/api.ts     REST client with JWT + 401 handling
    context/            Auth (incl. offline PIN), Sync status, Toasts
    pages/              Login, Dashboard, POS, Inventory, Warranty, Sales, Z-Report, Sync, Settings
```

## Setup

### 1. Backend

```bash
cd backend
python -m venv .venv
.venv/Scripts/activate        # Windows (Git Bash)  |  source .venv/bin/activate (macOS/Linux)
pip install -r requirements.txt
cp .env.example .env          # set MONGO_URI (Atlas or local), JWT_SECRET, admin credentials
python -m app.seed            # creates the default owner_admin user
uvicorn app.main:app --reload --port 8000
```

Default admin from seed: username `admin`, password `ChangeMe123!`, PIN `1234` (change via `.env` before seeding).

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

## Sync & conflict model

- Every local mutation writes to IndexedDB **and** appends an event to `sync_queue` in one transaction.
- The sync worker pushes pending events (`POST /api/sync/push`) then pulls deltas (`GET /api/sync/pull?since=`), on `online` events and every 30s. The navbar badge shows `Online • Synced`, `Syncing…`, `Offline • N pending`, or `Conflict Alert`.
- **Idempotency:** `client_event_id` is unique server-side; replays are returned as `duplicate`.
- **Bulk accessories:** quantities only ever change via `stock_ledger` deltas — the server ignores `quantity_on_hand` on product updates and refuses adjustments that would go negative.
- **Serialized units:** events are processed in chronological order; the first terminal to sell an IMEI wins. A second sale of the same IMEI becomes a `conflict` for an admin/manager to resolve in the Sync Center.
- Stale writes (older `updated_at` than the server copy) are rejected as conflicts rather than silently overwriting.

## API reference

| Endpoint | Auth | Purpose |
| --- | --- | --- |
| `POST /api/auth/login` | — | username/password → JWT + cached offline users (PIN hashes) + settings |
| `POST /api/auth/users` / `PATCH /api/auth/users/{id}` | admin | create / edit staff (password, PIN, role, active) |
| `POST /api/sync/push` | any | idempotent batch processor (sale / serialized_unit / stock_ledger / product / customer / settings) |
| `GET /api/sync/pull?since=<iso>` | any | delta fetch for all collections since last sync |
| `GET /api/inventory/lookup?q=` | any | product/IMEI/barcode search |
| `GET /api/reports/summary?from=&to=` | any | totals, payment breakdown; gross profit manager+ only |
| `GET /api/health` | — | service + database status |

## Security notes

- Passwords are bcrypt-hashed; PINs are salted SHA-256 (same scheme client & server so offline unlock works). PINs are 4–6 digits, so treat the offline cache as terminal-level security, not strong auth.
- Never commit `.env` files (both `.env.example` files are templates only).
- Cashiers cannot see cost prices, profit, or push stock mutations — the server rejects cashier stock events.
