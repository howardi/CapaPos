# UchPOS — Offline-First Inventory & POS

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
| Stock alerts | Smart low-stock engine — accessories: `reorder_level` + `target_stock_level` (suggested order = max(target − qty, reorder)); serialized: grouped by model + storage + branch against `min_model_stock` (default 2) with per-model overrides. "Low Stock & Restock" tab with filters (out/low × type × branch), quick restock, IMEI intake, one-click `.xlsx` / `.csv` / WhatsApp export, bell notifications with deep links and a clickable Dashboard KPI |
| Dark / light theme | Tailwind class strategy with CSS variables — deep-navy dark default and slate light theme, Sun/Moon toggle in the header, Settings → Appearance (Dark / Light / System) persisted per device + tenant; receipts, Z-reports, barcode labels and credit statements always print black-on-white |
| UI polish | Notification bell dropdown, live online/offline user card, POS keyboard shortcuts (F2 search, F4 trade-in, F8 complete sale, Esc close) with keycap hints, responsive collapsible sidebar drawer, horizontal-scroll tables, skeleton loaders and empty states |
| Retail safeguards | `allow_negative_stock` (default off, enforced locally and on the server), duplicate IMEI/serial guards, cart-preserving idle auto-lock (15 min, PIN resume), `max_cashier_discount_pct` with below-cost manager override + audit, return condition choice (`in_stock` restock vs `damaged` quarantine — damaged/returned units never appear in POS search), logout confirmation when unsynced events are pending |
| Customers | Customer directory (phone/name/email) and per-device timeline — full IMEI lifecycle: intake → sale → return → transfer |
| Customer types & smart pricing | 10 structured buyer types (`walk_in`, `regular`, `dealer`, `sub_dealer`, `corporate`, `credit`, `repair_tech`, `online_order`, `vip`, `staff`) drive the counter automatically: walk-in is a zero-input fast checkout; dealer / sub-dealer / repair-tech / staff get a **cost + margin wholesale price suggestion** (capped at retail, always cashier-overridable, shown with a `Wholesale` badge and struck-through retail); corporate opens the **A4 INVOICE** with BILLED TO, tax reg no, deliver-to and store bank details; online orders reveal the delivery address and a dispatch fee; credit / sub-dealer unlock installment terms against the customer's credit limit with an over-limit confirmation. Owners set which types appear in POS, the wholesale margin and the default dispatch fee in **Settings → Customer Types**. `/customers` and `/sales` carry type filter chips and colored badges, sales snapshot the type/tier/dispatch fee at checkout, and product forms suggest the 6 core categories |
| Dynamic POS category tabs | The POS browse strip is a tenant-dynamic, horizontally scrollable pill bar built from the store's own inventory — always starts with `All`, every tab carries a live item-count badge, and an `In Stock Only` toggle hides sold-out categories instead of emptying the shelf |
| Branches & transfers | Multi-branch store profiles with stock transfers between branches (in-transit tracking, receive with verification) |
| Label printing | **Print Label** on every inventory row (serialized + accessories), a **Print Selected Labels (N)** bulk action with a select-all checkbox in both tables, and a live scaled print preview before `window.print()`. Four stock sizes — 50×25mm, **50×30mm**, 40×30mm thermal and an **A4 sticker sheet** laid out as a 3 × 8 grid (24 labels/page, continuation sheets page-broken automatically). Each label carries the store name, product name, spec/condition subtitle, selling price in the store currency and a scannable **CODE128** barcode of the SKU / IMEI / serial with the human-readable code under it. A copies selector (1–99) prints the same label in bulk for accessories, and the print job injects its own `@page size` so a 50×30 job targets 50×30 paper |
| Warranty lookup | IMEI/serial → purchase date, customer, receipt, warranty status, return history |
| Repairs & job tickets | Offline-first repair workshop: tickets with tenant-scoped numbers (`REP-1001…`), customer + WhatsApp-normalized phone, device details, fault description, assigned technician, parts used (deducted from bulk inventory, restored on remove/cancel), labour + estimated total, deposit split payments, printable Repair Claim Ticket (58/80/A4) and final Repair Receipt with warranty expiry, status pipeline with Kanban board, one-click WhatsApp status alerts, balance collection at pickup. Revenue reported separately in the Z-Report |
| Warranty & RMA tracker | A **Warranty / RMA** section on `/repairs` (URL-addressable as `/repairs?section=claims`, so no extra sidebar entry) plus a claims card on the device timeline. Log a **Customer Warranty** claim or a **Supplier RMA** against an IMEI/serial — typing an identifier looks the device up and pre-fills the product name, and linking a repair ticket pre-fills the customer, phone and fault. Each claim gets a tenant-scoped number (`WAR-1001…`), product, issue description, optional customer / supplier / linked ticket, `date_opened`, `expected_return_date` and `resolution_notes`, and moves through **Pending Inspection → Sent to Supplier → Replaced / Repaired / Rejected → Closed** with KPI cards for open, at-supplier, **overdue** (expected back date passed) and resolved. Every status change is appended to an immutable `status_history` on the claim, written to the audit trail and re-rendered as a dated event on that device's **Device Timeline**, so scanning the IMEI later shows the whole claim history. One-click **WhatsApp status update** opens `wa.me` with the store, device, claim number, status, supplier and expected-back date already composed |
| Suppliers & purchase orders | Supplier directory (with auto-suggest from vendor credit records), POs with tenant-scoped numbers (`PO-1001…`), draft → ordered → received pipeline, one-click "Create Purchase Order" from Low Stock & Restock pre-filled with the suggested reorder quantity, receive items with bulk stock intake + batch IMEI/serial intake at landed cost, A4 print, Excel export, WhatsApp send to supplier |
| Sales & Returns | Full history, return/refund workflow with optional restock (`returned` / `in_stock`), End-of-Day Z-Report with profit/margin analytics grouped by payment method (sales + repair revenue) + CSV export |
| Itemized Sales report | `/sales` → **Itemized Sales** tab (deep-linkable at `/sales?tab=itemized`) flattens every `Sale.items[]` line into one row per item sold, read straight from IndexedDB so it works fully offline with no backend or sync changes. **From/To** date range (defaults to the current month, compared with local-timezone `startOfDayIso` / `endOfDayIso` bounds), search across item name, IMEI / serial / SKU, receipt number and customer, plus **Item Type** (All / Devices (Serialized) / Accessories), **Status** (All / Completed / Returned), **Cashier** and **Customer Type** dropdowns whose options come from the records themselves. A live KPI strip recomputes **Total Lines / Qty Sold**, **Total Revenue** (Σ qty × unit price) and **Total Gross Profit** (from the `cost_price` snapshotted on the receipt) over the filtered rows, and a clickable **Receipt #** opens the existing receipt modal. **Export Excel** (bundled `xlsx`) and **Export CSV** (BOM-prefixed) emit the filtered rows with raw numeric values, so formulas work in the spreadsheet. The pure maths lives in `src/lib/itemizedSales.ts`, which is what reconciles the tab against the Receipts list (Σ line values = Σ receipt subtotals) and against Profit & Loss (line revenue − discounts + dispatch fees − cost = the statement's gross profit before refunds). Cashiers see no margin anywhere: the cost/profit column, the profit KPI and both export fields are gated on `role !== 'cashier'`, mirroring the server, which strips `cost_price` from sale lines on cashier pulls |
| Import / Export Center | Fully offline Excel import/export (SheetJS) with templates, column auto-mapping and preview validation; optional Google Sheets two-way sync (OAuth, server-side token storage) with graceful fallback when unconfigured |
| Bulk import wizard | An **`Import Excel / Sheet`** button on **Inventory**, **Customers** and **Suppliers & POs**, plus **Settings → Data Import & Export**, runs a 3-step wizard for **Inventory (devices + accessories in one sheet)**, **Devices**, **Products**, **Customers** and **Suppliers & Creditors** from `.xlsx` / `.xls` / `.csv` files, pasted rows, or a Google Sheets link. Spreadsheet parsing is 100% local (SheetJS); the **Paste cells** source reads a block copied straight out of Excel or Google Sheets — tab- or comma-separated, title lines above the header skipped — so a handful of rows never has to be saved as a file first. A multi-sheet workbook is not limited to one tab: **`Import all N sheets`** plans every tab on its own terms (its own header row, its own `detectKind` guess, its own column map) and merges them into one run, showing a per-sheet card of what it was read as and how many rows are ready, rejected or ignored; the merged table then identifies each row by sheet plus the name and key the row was actually built from, since a device's columns and a customer's cannot share one header set. Repeating an identifier across tabs is treated as a filing mistake — the second copy is rejected with `Duplicate IMEI/serial: already on the "iPhones" tab` rather than stocking one device twice. A shared Google tab is read straight from the browser and only falls back to `POST /api/integrations/sheets/fetch` when Google withholds CORS headers, so no OAuth setup is needed for link import. Step 2 auto-maps columns from friendly aliases (`Price`/`Retail Price`, `Phone`/`WhatsApp`, `We Owe`/`Opening Payable`…), previews the first five parsed rows with money/date/quantity formatting and lets every field be remapped by hand, and blocks the commit while a row is unusable — missing name, non-numeric price or quantity, a decimal serial quantity, an unknown product category, an already-used SKU / IMEI / barcode, an over-limit credit, a past due date. Rows already in the database are flagged and the mode defaults to **Skip Duplicates**; **Update Existing** merges instead (specialty fills a blank supplier contact, a new quantity becomes an audited stock-ledger adjustment rather than a silent overwrite). Opening balances follow the row: a customer debt becomes a real receivable in Credit, a supplier's "we owe" becomes a payable in the two-way ledger, both marked as opening balances so a re-import cannot double them. Every valid row is written into Dexie stamped with the current tenant + branch and queued to the outbox in the same transaction, then summarised as `X added, Y updated, Z skipped` |
| Receipts & printing | Three templates — 58mm thermal (stacked), 80mm thermal, A4 invoice (signature line) — with per-store print settings: copies, auto-print, font scale, margins, content toggles |
| Credit & installments | Credit checkout mode in POS (customer + phone required): down payment + balance financed, plan (Custom / Weekly / Bi-Weekly / Monthly), due date, payment status (`partial` / `overdue` / `paid_off`). Dedicated Credit screen with balances, overdue alerts, offline-safe payment recording (append-only, server recomputes balances), printable 58/80/A4 statements. Managers can waive or change terms — cashiers can only record payments |
| Creditors & payables | Two extra tabs on `/credit` for managers: **Creditors / Payables** lists every open bill the shop owes — unsettled purchase orders plus vendor item records where the dealer holds the balance — with search, branch filter and a **Pay Creditor** settlement (Cash / Bank Transfer / POS, reference, date, note) that writes offline and queues to the outbox. **Two-Way Ledger** nets each dealer across both directions so one line shows who really owes whom. Manager-only KPI cards above the tabs: Total Receivable, Total Payable and Net Position (`Receivable − Payable`) |
| WhatsApp receipts | "Send on WhatsApp" on every receipt (POS, sales history, statements) plus payment reminders for overdue/upcoming installments. Nigerian phone normalization (080… → 23480…); message includes store, receipt no, itemized devices with IMEI/serial, totals, trade-in credit, balance, due date and warranty expiry |
| Audit trail | Append-only, immutable audit log (IndexedDB + MongoDB, synced via the outbox). Auto-captures price overrides, manual discounts, returns/refunds, stock adjustments, IMEI status/trade-in changes, credit waivers/term edits, repair cancellations/price changes/part removals, PO stock receipts, sync conflict resolutions, settings/user changes. Owner-only `/audit` screen with filters and XLSX export. Entries can never be edited or deleted — re-pushing a modified entry is rejected as a duplicate |
| Sync Center | Live queue view, manual "Sync Now", conflict review and resolution (admin/manager): every rejected event shows its collection, record id, both `updated_at` stamps and a field-by-field diff, with per-record and bulk **Keep Local** / **Keep Server** |
| Offline login | 4–6 digit PIN unlock cached locally (salted SHA-256, same algorithm server & client) |
| Hardening | Exponential backoff sync retries (30s → 10min cap), claim-first idempotency so re-pushed events can never double-deduct stock, full local **backup & restore** — one-click JSON download of every table (incl. credit, payments, audit trail, offline PIN profiles, sync queue) and restore with confirmation that replaces local data and syncs pending events |
| RBAC | `owner_admin`, `store_manager`, `cashier` — cost prices and profit hidden from cashiers, stock/return/settings gated by role (enforced in UI and on the server) |
| SaaS billing | Tenant-level subscriptions (`trial` / `starter` / `pro` / `enterprise`, monthly or annual) with Paystack inline checkout and server-side signed-webhook verification (HMAC-SHA512, idempotent references), usage bars and plan limits, and graceful degradation: an expired subscription never blocks sales, history, offline checkout or exports — it only pauses creating new branches, users, repairs and suppliers/POs while allowing renew or data export |
| Onboarding | 3-minute first-run wizard for new stores (auto-triggered for owners who haven't completed it): store profile + currency, first branch + receipt paper size, manager override PIN + optional first staff, starter inventory (Excel/CSV import, first device, or skip to dashboard) |
| Super-admin portal | Platform-level `/super-admin` restricted to `is_super_admin` users: tenant KPIs (total stores, active paying, trialing, MRR, sync errors), searchable/filterable tenants table (store, owner contact, plan, branches, last sync, status), actions — extend trial, change plan, suspend/reactivate, and a read-only diagnostics view that never exposes customer data or credentials |
| Expenses & true net profit | `/expenses` ledger (category, amount, date, payment method, note) with month/branch filters, KPI cards and `.xlsx` export. **True Net Profit** = gross profit − repair parts COGS − total expenses, shown on the Dashboard and Z-Report (manager and above only; cashiers never see profit figures) |
| Shifts & commissions | Cash drawer shifts per staff member — open with a float, close with a physical count; expected cash is derived from real cash movements (cash sales, repair/credit collections, refunds, cash expenses) and any over/short variance forces a reason that is written to the audit trail. Commissions: per-staff sales/repair rates in Settings → Staff & Commissions, monthly report on `/shifts` with Excel export (cashiers only see their own drawers) |
| Profit & Loss statement | `/reports/pnl` (owner + manager; cashiers are redirected) with **Today / Yesterday / Last 7 Days / This Month / Last Month / Custom Range** presets and an A4 print + CSV export. Every line is derived from stored records, never estimated: **Gross Sales Revenue** (billed `sale.total` for the period) − **returns & refunds** − **COGS** (line-level `cost_price` at time of sale, relieved only for units that physically came back) = **Gross Profit & Gross Margin %**, **+ repair & service revenue** collected in the period − **parts billed to those tickets** = **Service Income**, − **operating expenses** (grouped by category, soft-deleted rows ignored), − **staff commissions** accrued with the identical formula and rates as the Commissions report = **Net Profit & Net Margin %**. Because `returned_items[].refund_amount` stores the whole-sale net refund on *every* returned line, the refund is recomputed from the original sale lines with the same discount proration instead of being summed, so a 2-line return never books twice. The printed statement footnotes the two cash-basis caveats (deposits count as revenue, a ticket paid across two periods bills its parts in each) and reconciles with the Z-Report's profit whenever there are no returns or dispatch fees |
| Daily digest & reminders | `/digest` builds the end-of-day summary (revenue, transactions, items sold, gross profit, repair collections, expenses, net profit, cash in/out, drawer variance, new credit, overdue count, vendor balances, pickups waiting, low stock, open drawers) and sends it as one pre-filled WhatsApp message. Reminder cards for overdue credit installments, vendor balances due, repairs awaiting pickup and "we owe you" confirmations — each opens `wa.me` with the message already composed |
| Public warranty verification | Customer-facing `/verify/:receiptCode` — no login, no session. The QR printed on every receipt encodes this URL; customers can also type a receipt number. The server returns a strict whitelist (store name/logo/phone, receipt no, purchase date, paid total, item names, brand/model/storage/colour, masked IMEI/serial `****1234`, warranty status + expiry). Cost prices, profit, customer contact details, staff names/PINs and device history are never exposed |
| Public marketing homepage | Unauthenticated visitors land on `/` — an editorial landing page with a sticky glass nav, split hero (shop photo or gradient fallback + floating sync / IMEI-warranty / offline-mode cards), feature strip, repairs & receipt-branding section, offline-sync explainer, real plan pricing with a monthly/annual toggle, resources and a closing CTA. Sign-in sits at `/login` (`/register` and unknown paths redirect there); authenticated users still route straight to the Dashboard |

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
      sync.py       POST /api/sync/push (claim-first idempotent), GET /api/sync/pull?since=, GET /api/sync/record
      inventory.py  GET /api/inventory/lookup?q=
      reports.py    GET /api/reports/summary?from=&to=
      integrations.py  Google Sheets OAuth + export/import (server-side token storage)
      billing.py    plans/usage, Paystack checkout init, verify, signed webhook
      super_admin.py  tenant KPIs, list/detail, plan & status actions (platform super admin)
      verify.py     GET /api/verify/{receipt_code} — public, whitelisted receipt fields
frontend/           React PWA
  src/
    db/dexie.ts         IndexedDB schema + local-first mutation helpers (outbox writes)
    services/syncEngine.ts  push/pull worker ('online' event + 30s interval, exponential backoff)
    services/api.ts     REST client with JWT + 401 handling
    context/            Auth (incl. offline PIN), Sync status, Subscription (billing), Toasts
    components/         ReceiptView (3 templates), StockAlertBell, RenewalBanner,
                        DataImportModal (3-step bulk import wizard), Layout…
    pages/              Login, Dashboard, POS, Inventory, Warranty, Sales, Z-Report,
                        Repairs, Suppliers & POs, Expenses, Shifts & Commissions,
                        Daily Digest, Sync, Settings (store/printing/users),
                        Import/Export Center, Onboarding wizard, Subscription & Billing,
                        Super Admin console, Verify (public receipt portal)
    lib/categories.ts   accessory category catalogue
    lib/dataImport.ts   shared import core — SheetJS/CSV parsing, Google link → CSV URL
                        rewrite, column alias matching, row validation, whole-workbook planning
                        (planSheets), pasted-cell parsing, template download
```

## Naming note

The product is **UchPOS** (repo `CapaPos`, package history under the old name). Four identifiers still use the original `capapos` spelling on purpose, because renaming them would cost real users data: the IndexedDB database name `capapos` and the `capapos_theme`, `capapos_session` and `capapos_pos_cart` localStorage keys. Everything else (loggers, package name, symbols, docs, UI copy, the `MONGO_DB` default) says UchPOS.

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

Seeding is opt-in and idempotent: the API only creates an owner when `BOOTSTRAP_ADMIN_PASSWORD`
(or the legacy `ADMIN_PASSWORD`) is set in `.env`, and the same check runs on boot, so a
deployment can log in on any device the moment it is up. Re-running it never resets a password
the operator rotated, and `BOOTSTRAP_ADMIN_PIN` is mandatory in production — a blank PIN there
skips the seed instead of creating a guessable offline unlock. Public beta stores still sign
themselves up at `/register`.

**Google Sheets sync (optional):** set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and `GOOGLE_REDIRECT_URI` in `.env` (OAuth web client from console.cloud.google.com; redirect URI must match exactly). Tokens are stored server-side only and never synced to clients. When unconfigured, the app still works — Excel import/export is fully offline and the Google card shows a "not configured" notice. The bulk importer's **Google Sheet URL** tab is separate from this and needs none of those keys: it reads any tab set to *Anyone with the link → Viewer*, and unauthenticated environments that cannot reach Google's CSV endpoints directly fall back to the server-side `POST /api/integrations/sheets/fetch` proxy.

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
docker run -d --name uchpos-mongo -p 27017:27017 mongo:7
```

## Cloud deployment

### Frontend (Vercel)

1. Push the repo to GitHub, then **Add New Project** in Vercel.
2. Set **Root Directory** to `frontend`, framework **Vite**. Build command `npm run build`, output `dist`.
3. Add environment variable `VITE_API_URL` = your deployed backend URL (e.g. `https://your-api.onrender.com`).
4. Deploy. `frontend/vercel.json` rewrites every route to `index.html` (excluding the service worker and static assets, with `sw.js` served no-cache and hashed assets immutable), and the service worker precaches the whole app shell so the PWA boots offline after the first visit. A till that stays open across a deploy re-checks `sw.js` every 20 minutes and on tab focus, then shows a **Reload now** banner instead of reloading mid-sale.

### Backend (Render, Railway, Heroku or any container host)

**Option A — Render/Railway/Heroku:** point the service at the `backend` directory. `Procfile` runs the seed on release (creates the default admin on first boot only) and serves `uvicorn app.main:app --host 0.0.0.0 --port $PORT`.

**Option B — Docker:** `backend/Dockerfile` builds a slim Python 3.13 image that seeds then serves the API.

**Option C — VPS (bare metal):** install Python ≥ 3.11, clone the repo, follow the local setup steps, then run `uvicorn app.main:app --host 0.0.0.0 --port 8000` behind nginx/caddy with TLS. The frontend build (`npm run build`) can be served from the same box or from Vercel.

**Option D — Vercel (what `uchpos-api.vercel.app` runs on today):** import the same repository as a second Vercel project with **Root Directory** `backend`. `backend/vercel.json` declares the FastAPI preset and a 60 s ceiling for `app/main.py`, and `backend/.vercelignore` keeps `.venv/`, `.env`, `tests/` and `scripts/` out of the upload.

### Keeping both Vercel projects in sync with `main`

The frontend and the API are two projects on one repository, so each needs its own Root Directory and both need the repository actually connected (`Settings → Git → Connect Git Repository`, Production Branch `main`). A project linked with Root Directory `.` builds the repository root — which holds no installable app — and produces an empty deployment while the real domains quietly stop receiving pushes. A project uploaded only with `vercel --prod` has no Git connection at all, so pushing to `main` deploys nothing from then on. After wiring, `git push` should create one production deployment per project; confirm with `vercel ls uchpos` and `vercel ls uchpos-api`, then check the live build by loading `https://<frontend>/assets/index-*.js` and looking for a chunk only the newest release has.

Environment variables (set in the host dashboard, from `backend/.env.example`):

| Variable | Required | Notes |
| --- | --- | --- |
| `ENVIRONMENT` | yes in production | `production` (or `prod`) refuses to boot without a real `JWT_SECRET` and disables `/docs`, `/redoc` and `/openapi.json` |
| `MONGO_URI` | yes | MongoDB Atlas connection string (or any MongoDB ≥ 7) |
| `MONGO_DB` | yes | must match the database in your URI — the driver selects by name, not from the connection path |
| `JWT_SECRET` | yes | random ≥ 32 bytes — `python -c "import secrets; print(secrets.token_hex(32))"` |
| `CORS_ORIGINS` | yes | your frontend URL, e.g. `https://your-app.vercel.app`. `CORS_ALLOWED_ORIGINS` is accepted as an alias and merged in |
| `CORS_ORIGIN_REGEX` | optional | defaults to `^https://[a-z0-9-]+\.vercel\.app$` so Vercel preview hosts work without a redeploy; set empty to disable |
| `BOOTSTRAP_ADMIN_USERNAME` / `_EMAIL` / `_PASSWORD` / `_PIN` / `_STORE_NAME` / `_SUPER_ADMIN` | first boot only | seeds one owner account so a private install can log in immediately. `BOOTSTRAP_ADMIN_*` wins over the legacy `ADMIN_USERNAME` / `ADMIN_PASSWORD` / `ADMIN_PIN` names. Re-running is safe: an existing username is reused and only missing fields are backfilled, so a restart never resets a password or PIN the operator rotated. Leave unset on a shared beta database and register at `/register` instead |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` / `GOOGLE_REDIRECT_URI` | optional | Google Sheets integration; redirect URI must match the OAuth client exactly |
| `PAYSTACK_SECRET_KEY` / `PAYSTACK_PUBLIC_KEY` | optional | enables Paystack inline checkout + webhook verification; when unset, billing endpoints return 503 and the super-admin manages plans manually |
| `SUPER_ADMIN_USERNAMES` | optional | comma-separated usernames granted platform super-admin access to `/super-admin` (in addition to any user flagged `is_super_admin` in the DB) |

**Paystack webhook (production):** point Paystack's webhook at `https://<api-host>/api/billing/webhook/paystack` (event `charge.success`). The handler verifies the `x-paystack-signature` HMAC-SHA512 over the raw body and applies each reference idempotently — subscriptions activate/auto-renew only via this signed path.

MongoDB Atlas: for cloud hosts with dynamic egress (Render, Railway, Vercel functions) set Network Access to `0.0.0.0/0` — IP allow-listing cannot track those hosts. The sync engine uses pre-check + apply writes (no multi-document transactions), so the free M0 tier works; keep an eye on its 512 MB storage cap (store logos are resized to 400 px client-side for that reason).

**Backups (recommended):** take two independent backups — (1) **MongoDB Atlas** scheduled cloud backups (or `mongodump` cron on a VPS); (2) **local JSON backups** from each terminal via Settings → Backup & Restore, stored off-device (e.g. a shared drive or cloud folder), since each terminal holds the full local dataset. Restore is a one-click operation in Settings.

**Important:** never commit `.env` files or any secrets — both `.env.example` files are templates only.

## Printer test checklist (go-live)

Before opening, print each template from a real device and check:

1. **80mm thermal** — sale receipt: logo renders (not a broken box), store name/phone/address correct, all IMEIs fully visible without wrapping, totals right-aligned, QR code scans, cutter position leaves the footer intact.
2. **58mm thermal** — same checks on narrow paper; WhatsApp line and bank details (if enabled) should not wrap mid-number.
3. **A4 invoice** — print from Chrome/Safari with "Background graphics" enabled; signature line on its own page area, no clipped borders.
4. **Barcode labels** — CODE128 scans on the intended scanner (test on glossy and matte label stock).
5. **Z-Report + Repair Claim Ticket + Repair Receipt + PO** — headers, currency symbol (₦ or configured), and totals legible in both 80mm and A4 modes.
6. **Auto-print** — Settings → Printing: enable auto-print and confirm the print dialog fires once (not twice) per sale.
7. Test in both **dark and light theme** — receipts always print black-on-white regardless.

## Sync & conflict model

- Every local mutation writes to IndexedDB **and** appends an event to `sync_queue` in one transaction.
- The sync worker pushes pending events (`POST /api/sync/push`) then pulls deltas (`GET /api/sync/pull?since=`), on `online` events and every 30s. The navbar badge shows `Online • Synced`, `Syncing…`, `Offline • N pending`, or `Conflict Alert (N)`.
- **Exponential backoff:** consecutive failures back the retry off from 30s up to a 10-minute cap; any success or reconnect resets it.
- **Idempotency:** each `client_event_id` is claimed atomically (unique insert, `processing` status) **before** it is applied. A replay returns `duplicate` — an offline checkout re-pushed after reconnect can never double-deduct stock. If a claim is stuck in `processing` (server died mid-apply), the Sync Center Retry confirms server state first.
- **Bulk accessories:** quantities only ever change via `stock_ledger` deltas — the server ignores `quantity_on_hand` on product updates and refuses adjustments that would go negative.
- **Serialized units:** events are processed in chronological order; the first terminal to sell an IMEI wins. A second sale of the same IMEI becomes a `conflict` for an admin/manager to resolve in the Sync Center.
- **Stale writes** (older `updated_at` than the server copy) are rejected as conflicts rather than silently overwriting — but only when the values actually differ. A backdated replay of fields the server already holds is answered `duplicate` with a "No-op skipped" note, so timestamp churn between terminals never fills the conflict list with noise.
- **Conflict review:** the navbar badge and the Sync Center's Conflicts card both open a Sync Conflicts modal listing, per rejected event, the Mongo collection, the record id, this terminal's `updated_at` against the server's, and a field-by-field diff of what actually changed. **Keep Local** re-pushes the terminal's version under a fresh `client_event_id` stamped ahead of the server copy (a till whose clock ran ahead used to be unwinnable); **Keep Server** writes MongoDB's copy over the local row and retires every queued event for that record. Both are available in bulk behind a confirmation, and each resolution is written to the immutable audit trail. Cashiers can read conflicts; only a manager or admin can resolve them. The server's copy arrives with the rejection and `GET /api/sync/record` fills it in for older events, so the diff works offline too. A rejected event whose server copy the terminal already matches is retired the moment it is seen — no differing fields means there was nothing to decide — so the badge counts real conflicts only.
- **Local backup & restore:** Settings → Backup & Restore. Backup downloads the full IndexedDB (products, units, sales, customers, ledger, transfers, credit accounts, payments, repair tickets, suppliers, purchase orders, warranty claims, audit trail, offline PIN profiles, settings, meta and the sync queue) as a JSON file — keep it somewhere safe, e.g. before replacing a machine. Restore replaces all local data with a backup file (with a confirmation dialog); pending events in the backup sync automatically, and the restore itself is recorded in the audit trail.
- **Bulk import:** each committed wizard run is one Dexie transaction per table group, so a row that fails mid-write leaves nothing half-imported, and every accepted row is queued to the outbox in the same transaction — an offline store imports a price list and the rows sync on the next connection. The server applies the usual tenant stamp and idempotency rules, so an import replayed from two terminals cannot double a product's stock: quantities move only through `stock_ledger` adjustments (reason `adjustment`, reference `Bulk import stock correction`), and opening receivables/payables are marked as such and de-duplicated per customer or supplier. The whole run is summarised in one `data_imported` audit entry.

## API reference

| Endpoint | Auth | Purpose |
| --- | --- | --- |
| `POST /api/auth/login` | — | username/password → JWT + cached offline users (PIN hashes) + settings |
| `POST /api/auth/users` / `PATCH /api/auth/users/{id}` | admin | create / edit staff (password, PIN, role, active) |
| `POST /api/sync/push` | any | idempotent batch processor (sale / serialized_unit / stock_ledger / product / customer / transfer / settings / credit_account / credit_payment / repair_ticket / supplier / purchase_order / expense / cash_drawer_shift / vendor_credit / vendor_credit_payment / creditor_payment / warranty_claim / audit_log); cashier limited to sale + customer + credit_payment + vendor_credit_payment + audit_log + cash_drawer_shift, with costs stripped from repair/PO pulls. A stale write whose values the server already holds answers `duplicate` ("No-op skipped") instead of `conflict` |
| `GET /api/sync/pull?since=<iso>` | any | delta fetch for all collections since last sync |
| `GET /api/sync/record?entity_type=&record_id=` | any | one tenant-scoped record as the server holds it — the conflict modal's fallback for events rejected before the server copy was returned |
| `GET /api/inventory/lookup?q=` | any | product/IMEI/barcode search |
| `GET /api/reports/summary?from=&to=` | any | totals, payment breakdown; gross profit manager+ only |
| `GET /api/integrations/google-sheets/status` | any | OAuth configured/authorized/linked status (always 200) |
| `GET /api/integrations/google-sheets/authorize` | manager+ | returns Google OAuth consent URL |
| `POST /api/integrations/google-sheets/export` | manager+ | export Summary / Serialized Units / Accessories / Payments tabs to a Google Sheet |
| `POST /api/integrations/google-sheets/import` | manager+ | read Serialized Units + Accessories tabs back from a Google Sheet |
| `POST /api/integrations/sheets/fetch` | manager+ | server-side read of a link-shared Google Sheet tab as CSV — the bulk importer's fallback when Google sends no CORS headers; the target host is allow-listed and re-checked after redirects |
| `GET /api/billing/plans` | any | plan catalogue + current subscription, limits & usage (14-day trial auto-created per tenant on first call) |
| `POST /api/billing/checkout` | owner | Paystack initialize (503 when keys unconfigured) |
| `POST /api/billing/verify/{reference}` | owner | verify checkout payment → activates the plan |
| `POST /api/billing/webhook/paystack` | Paystack HMAC | signed `charge.success` events activate/extend subscriptions idempotently |
| `GET /api/super-admin/kpis` / `tenants` / `tenants/{id}` | super admin | platform KPIs, tenant search/filter, tenant detail + diagnostics |
| `POST /api/super-admin/tenants/{id}/trial/extend` / `plan` / `status` | super admin | trial extension, plan changes and suspend/reactivate, all audited |
| `GET /api/verify/{receipt_code}` | — | public receipt & warranty lookup for the QR on printed receipts — whitelist-only payload (store, receipt no, date, total, item specs, masked IMEI, warranty status) |
| `GET /api/health` | — | service + database status |

## Security notes

- Passwords are bcrypt-hashed; PINs are salted SHA-256 (same scheme client & server so offline unlock works). PINs are 4–6 digits, so treat the offline cache as terminal-level security, not strong auth.
- Never commit `.env` files (both `.env.example` files are templates only).
- Cashiers cannot see cost prices, profit, or push stock mutations — the server rejects cashier stock events and strips cost/profit fields (including sale item costs) from every pull and lookup. Cashiers also never receive the audit log.
- Credit accounting is server-authoritative: balances are always recomputed from the payment ledger on the server, so client-spoofed balances or costs are discarded. Payments and audit entries are append-only — neither can be edited or deleted once synced. Creditor settlements (`creditor_payments`) are tenant-stamped on the server, rejected when the purchase order belongs to another tenant, and never accepted from the cashier role.
- The Sheets fetch proxy is not an open relay: it only accepts `docs.google.com` / `sheets.google.com` spreadsheet links, re-checks the resolved host after following redirects, and is limited to managers and admins. Excel/CSV parsing never leaves the device — no file bytes are uploaded.
