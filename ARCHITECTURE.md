# Franchise ERP SaaS — Architecture

Multi-tenant inventory, purchase, franchise-ordering and accounting platform for franchise businesses.
First customer: an Indian food-cart franchise (Iscon Panipuri). Nothing in the core is food-specific.

Status of every item below: see [DEVELOPMENT_STATUS.md](DEVELOPMENT_STATUS.md).

---

## 1. Product architecture

```
SaaS Platform (Super Admin)
 └── Tenant  = one paying customer (company). Holds the subscription.
      └── Brand(s)            — one on most plans, several on Enterprise
           ├── Warehouses      — central stock, bins/racks           (Phase 2)
           ├── Outlets         — carts, kiosks, stores               (Phase 2)
           ├── Vendors         — may be shared across brands         (Phase 2)
           ├── Products, units, recipes, prices, taxes               (Phases 2, 6)
           └── People          — users with a role and a location scope
```

**People and access.** A *user* is a global identity (one email, one password). Access to a business is a
*membership*: (tenant, user, role, scope). Scope narrows a membership to a brand and/or a list of outlets or
warehouses. So a franchise owner with three outlets is one user whose membership lists three outlets. A vendor
supplying two brands has two memberships. One login can switch between businesses.

**Roles.** Every tenant gets eight built-in roles at registration and can add custom ones. A role is a list of
permission keys from one catalogue ([web/src/lib/permissions.ts](web/src/lib/permissions.ts)). The Brand Admin role is
locked to "all permissions", so a tenant can never lock itself out.

| Role | Purpose | Key permissions |
|---|---|---|
| Super Admin | SaaS owner (platform flag, not a tenant role) | All tenants, plans, suspensions |
| Brand Admin | Head Office | Everything |
| Area Manager | Watches a group of outlets | View stock/outlets, approve orders, investigate risk |
| Warehouse Manager | Receive, store, dispatch | Stock moves/adjust/count, GRN, dispatch |
| Purchase Manager | Buys from vendors | Vendors, purchase request/approve |
| Accounts Manager | Money | Payments record/approve, expenses, audit |
| Franchise Owner | Owns outlets | Place/receive orders, sales, own payments |
| Outlet Manager | Runs an outlet | Orders, sales, stock count, expenses |
| Cart Operator | Staff at the cart | Check stock, stock count, record sales |
| Vendor (Phase 4) | Supplier portal | Own POs, invoices, payments |

Permission rules enforced on the server:

- Nobody can grant a role, or create a role, holding permissions they do not hold themselves.
- Nobody can change their own role or disable themselves.
- There is always at least one active Brand Admin.

---

## 2. System flow

```mermaid
flowchart LR
  subgraph Vendors
    V[Vendor]
  end
  subgraph HeadOffice[Head Office]
    PR[Purchase Request] --> AP{Approval} --> PO[Purchase Order]
    FOA{Approve franchise order}
    PAY[Vendor payment]
  end
  subgraph Warehouse
    GRN[Goods Receipt + QC] --> STK[(Inventory Ledger)]
    PICK[Pick & pack] --> DISP[Dispatch / challan]
  end
  subgraph Outlet[Franchise outlet]
    ORD[Material order] 
    RCV[Confirm received qty]
    SALE[Sales entry / POS import]
    CNT[Daily stock count]
  end
  PO --> V --> GRN
  GRN --> INV[Vendor invoice] --> PAY
  ORD --> FOA --> PICK
  DISP --> RCV --> STK
  STK -. stock out .-> PICK
  SALE --> BOM[Recipe / BOM engine] --> THEO[Theoretical consumption]
  CNT --> REC[Reconciliation]
  THEO --> REC --> RISK[Risk & fraud alerts]
  STK --> REC
  RISK --> HO[HO dashboard]
  PAY --> LEDGER[(Vendor ledger)]
  RCV --> FINV[Franchise invoice] --> FLEDGER[(Franchisee ledger)]
```

Every arrow that moves stock or money writes an **immutable ledger row** in the same database transaction as
the business document (GRN, dispatch, sale…). Balances can always be rebuilt from ledgers.

---

## 3. Multi-tenancy and data isolation

**Model:** one PostgreSQL database with shared tables. Every tenant-owned row carries `tenant_id`.
Isolation is enforced **by the database**, not only by application code:

1. The app connects as role `erp_app`. That role has no ownership and no `BYPASSRLS`.
2. Every request runs in a transaction that first calls
   `set_config('app.tenant_id', …, true)` and `set_config('app.user_id', …, true)`. These settings are local to
   the transaction, which makes them safe with connection poolers in transaction mode.
3. Row Level Security policies allow `erp_app` only rows where `tenant_id = current_tenant_id()`.
   If the setting is missing, `current_tenant_id()` is NULL and no rows match. **Fail closed.**
4. Composite foreign keys (`(tenant_id, role_id) → roles(tenant_id, id)`) make cross-tenant references
   impossible, even with a bug in a policy.
5. Super Admin screens use a second role, `erp_platform`, with explicit allow-all policies. The app switches to
   it only after verifying `users.is_platform_admin`.
6. Two narrow `SECURITY DEFINER` functions handle the only cross-tenant lookups: finding a user by email at login,
   and finding or creating a user when inviting staff.

Tests in [web/tests/tenant-isolation.test.ts](web/tests/tenant-isolation.test.ts) prove reads, writes, updates and
foreign keys cannot cross tenants, and that every table has RLS on.

**Scale path:** an index on `(tenant_id, …)` for every hot query, time-partitioning of ledger and audit tables when
they pass about 50M rows, read replicas for reports, and moving a very large tenant to its own database. The last
one needs no code change, because tenant context comes from the session.

---

## 4. Integrity rules (apply to every phase)

| Rule | Mechanism |
|---|---|
| Never delete financial/stock records | `erp_app` has **no DELETE grant** on any table. Corrections are reversal/adjustment documents. |
| Every change is traceable | Row-level audit trigger on every business table (old/new JSON, user, tenant, time). Event audit for logins, password changes and so on. |
| Audit cannot be edited | `audit_logs`: no UPDATE/DELETE grant, plus a trigger that rejects changes even by the owner. |
| No stock change without a ledger row | Phase 3: stock balances change only inside the function that inserts `inventory_ledger`. A direct UPDATE grant on balances is withheld. |
| No negative stock | Phase 3: `CHECK (qty_on_hand >= 0)` on balances and a `SELECT … FOR UPDATE` row lock in the same transaction. This also covers "two users order the last unit". |
| No double submit / duplicate payment | Buttons lock while saving (done). Phase 3+: an `Idempotency-Key` on every money/stock mutation, stored in `idempotency_keys (tenant_id, key) UNIQUE`. A retry returns the first result. |
| No duplicate invoices | Phase 4: `UNIQUE (tenant_id, vendor_id, normalized_invoice_no, fiscal_year)`. |
| No duplicate sales import | Phase 6: file hash plus `UNIQUE (tenant_id, outlet_id, source, external_ref)`. |
| Backdating | Phase 3: an `effective_at` column separate from `created_at`. Backdating beyond a configurable lock date needs approval and raises a risk signal. |
| Recipe changes mid-period | Phase 6: recipe *versions* with `valid_from`. Consumption uses the version valid at sale time. |
| Offline never confirms | Saves need the server. Offline, buttons show "No internet". Phase 3+: a queue with "Pending sync" status. An item is marked complete only after the server accepts it (idempotency key prevents doubles). |

All 20 edge cases from the brief and where each is handled: see §10.

---

## 5. Entity–relationship diagram

Solid = built (Phase 1). The planned tables are listed under the diagram with their phase.

```mermaid
erDiagram
  SUBSCRIPTION_PLANS ||--o{ SUBSCRIPTIONS : "plan of"
  TENANTS ||--o{ SUBSCRIPTIONS : has
  TENANTS ||--o{ BRANDS : owns
  TENANTS ||--o{ ROLES : defines
  TENANTS ||--o{ MEMBERSHIPS : grants
  USERS ||--o{ MEMBERSHIPS : holds
  ROLES ||--o{ MEMBERSHIPS : "assigned in"
  BRANDS |o--o{ MEMBERSHIPS : "scopes"
  USERS ||--o{ SESSIONS : "logs in"
  TENANTS ||--o{ AUDIT_LOGS : "records"

  SUBSCRIPTION_PLANS { uuid id text code numeric price_monthly jsonb limits text_arr features }
  TENANTS { uuid id text name text status }
  BRANDS { uuid id uuid tenant_id text code text industry }
  SUBSCRIPTIONS { uuid id uuid tenant_id uuid plan_id text status timestamptz current_period_end }
  USERS { uuid id text email text password_hash bool is_platform_admin }
  ROLES { uuid id uuid tenant_id text code text_arr permissions }
  MEMBERSHIPS { uuid id uuid tenant_id uuid user_id uuid role_id uuid_arr outlet_ids }
  SESSIONS { text id uuid user_id uuid tenant_id timestamptz expires_at }
  AUDIT_LOGS { bigint id uuid tenant_id uuid user_id text action jsonb old_data jsonb new_data }
```

Planned entities, by phase (all carry `tenant_id` and RLS):

- **Phase 2, master data:** `warehouses`, `warehouse_bins`, `outlets`, `franchise_owners` (link: outlet ↔ owner
  membership), `vendors`, `vendor_products` (vendor × product × price history), `product_categories`, `products`,
  `units`, `unit_conversions` (per product), `documents` (file metadata, private storage path).
- **Phase 3, inventory:** `inventory_ledger` (append-only: location, product, batch, qty ±, unit cost,
  movement type, source document, effective_at), `stock_balances` (location × product × batch),
  `inventory_batches` (batch no, mfg/expiry, FIFO cost layers), `stock_transfers` + lines,
  `stock_adjustments` + lines (with reason and approval), `stock_counts` + lines, `idempotency_keys`,
  `document_sequences` (gap-free numbers per brand per type per fiscal year).
- **Phase 4, purchase and payables:** `purchase_requests`, `purchase_orders`, `goods_receipt_notes`, `purchase_invoices`
  (+ lines each), `vendor_ledger`, `vendor_payments`, `payment_allocations` (payment ↔ invoice, reversible),
  `credit_notes`, `debit_notes`, `approvals` (generic multi-level workflow), `reminder_schedules`.
- **Phase 5, franchise ordering:** `franchise_orders` + `franchise_order_items` (ordered / approved / dispatched /
  received qty per line), `dispatches`, `franchise_invoices`, `franchisee_ledger`, `franchisee_payments`,
  `outlet_price_lists`.
- **Phase 6, sales and BOM:** `recipes`, `recipe_versions`, `recipe_items` (qty, unit, yield %, wastage allowance),
  `sales`, `sales_items`, `sales_imports`, `pos_connections`, `consumption_snapshots`.
- **Phase 7, control and finance:** `risk_rules`, `risk_alerts`, `investigations`, `investigation_notes`,
  `expense_categories`, `expenses`, `recurring_expenses`, `budgets`.
- **Cross-cutting:** `notifications`, `notification_outbox` (channel, dedupe_key UNIQUE, attempts, next_retry_at),
  `jobs` (Postgres-backed queue).

---

## 6. Technology stack and why

| Layer | Choice | Why |
|---|---|---|
| Web app | **Next.js 16 (App Router) + React 19 + TypeScript** | One codebase for UI and server. Server Components read the DB directly. Server Actions handle forms without hand-written API glue. |
| Styling | **Tailwind CSS 4** + a small set of own components | Mobile-first utilities. A handful of primitives (`src/components/ui.tsx`) cover everything so far. shadcn/ui can be added when complex widgets arrive (date-range picker, combobox, data grid). |
| Validation | **Zod 4** | Same schemas for every server action. |
| Database | **PostgreSQL 17** | Relational integrity, RLS, transactions and row locks, which an ERP ledger needs. **Firestore was rejected:** no multi-row ACID ledger semantics or SQL reporting. |
| DB driver | **postgres.js v4** + plain SQL migrations | Explicit SQL (needed for RLS, locks and ledgers). No ORM lock-in. |
| Auth | **Own sessions in Postgres** (scrypt hashes, opaque httpOnly cookie, DB-stored SHA-256 of token) | Keeps auth in the same transaction and RLS model, works on any Postgres host, no MAU limits, no vendor coupling. Trade-off: we own MFA and password reset (see status). Supabase Auth was considered. Its JWT/`auth.uid()` model ties RLS and local development to Supabase. |
| Hosting | **Vercel** (app) + **Supabase** (managed Postgres, storage) in **Mumbai** | Low operations work. Both regions are in India. Both can be replaced, because the app is plain Node + plain Postgres. |
| Background jobs | Postgres `jobs` table + a cron trigger (Supabase `pg_cron` → app endpoint, or Vercel Cron on Pro) | No extra queue service. Rows are locked with `FOR UPDATE SKIP LOCKED`. Move to a dedicated worker when volume demands it. |
| Files | Supabase Storage, **private buckets**, short-lived signed URLs | Invoice and receipt photos are never public. |
| Charts | Recharts (Phase 7) | As specified. |
| Testing | Vitest (DB + unit), Playwright (browser flows and 11 viewport widths) | Run against a real Postgres. |
| Payments | Razorpay Subscriptions (Phase 8) | Indian cards, UPI and e-mandate. |

---

## 7. API structure

- **UI mutations** use Server Actions (`web/src/app/actions/*`). Each one validates with Zod, re-checks the
  session and permission, and runs in one tenant-scoped transaction. It returns `{ ok | error | fieldErrors }`.
- **External REST API** at `/api/v1/*` for POS, mobile and integrations. Phase 1 has `health` and `me`.
  Planned shape (Phases 3–6):

```
GET    /api/v1/products?search=&category=&cursor=
GET    /api/v1/stock?location_id=&product_id=
POST   /api/v1/stock/movements            (Idempotency-Key required)
POST   /api/v1/franchise-orders           (Idempotency-Key required)
GET    /api/v1/franchise-orders/:id
POST   /api/v1/sales                      (batch; external_ref dedupe)
POST   /api/v1/sales/import               (CSV/XLSX)
GET    /api/v1/reports/:report?from=&to=&outlet_id=&format=csv|xlsx|pdf
```

API rules: tenant-scoped **API keys** (stored hashed, with scopes) for machine clients and session cookies for
the browser. Cursor pagination. Errors as `{ error: { code, message, fields? } }`. Rate limits per key.
Details: [API_DOCUMENTATION.md](API_DOCUMENTATION.md).

---

## 8. Front-end and device strategy

- **Mobile-first, designed per size.** Phones (<768px) get a top bar, a **bottom navigation**, single-column cards
  instead of tables, and full-width 48px+ buttons. Tablets (768–1023px) get an **icon rail** sidebar and two-column
  grids. Desktops (≥1024px) get the full sidebar, 4-column dashboards and data tables.
- 17px base font, plain Indian English labels, "+ Add Staff"-style action buttons, and confirmations before
  destructive actions.
- Every page is tested at 320, 360, 375, 390, 414, 768, 820, 1024, 1280, 1440 and 1920px for horizontal overflow
  ([web/e2e/responsive.spec.ts](web/e2e/responsive.spec.ts)).
- **PWA:** manifest, generated icons, standalone display, service worker. The service worker caches only hashed
  static assets and an offline page. It never caches pages or data, so a shared phone never shows the previous
  user's business data and figures are never stale. It never touches POST requests.
- **Languages:** English, Hindi and Gujarati, with no i18n library. Locale = `users.preferred_language`, else the `lang`
  cookie, else `en`. Server code uses `getT()` (`src/lib/i18n/server.ts`); client code uses `useT()` / `<T k>`
  (`src/lib/i18n/client.tsx`). Dictionaries are `src/lib/i18n/{en,hi,gu}.ts`, merged from `areas/*`. English is the
  source: a missing key in hi/gu fails to compile, and `tests/i18n.test.ts` checks keys and placeholders. `runAction`
  translates English action messages by exact match or `err.` / `ok.` template keys. Digits and money are always en-IN;
  dates use hi-IN / gu-IN month names with Latin digits. Noto Sans Devanagari and Gujarati are self-hosted through
  `next/font` and not preloaded. The language picker is on the login page and My Account. Printed GST bills and
  invoices, CSV/Excel exports and stored text stay English; every screen is translated.
- **Camera / barcode** (Phase 2–3): `<input type="file" accept="image/*" capture="environment">` for document photos.
  The `BarcodeDetector` API where available, with a JS fallback library elsewhere (iOS Safari).

---

## 9. Notifications and reminders (Phase 4+)

`notification_outbox` rows are written in the same transaction as the business event. A worker sends them through
channel adapters (in-app, email, WhatsApp Business API, SMS (with India DLT templates), web push) and retries with
backoff. **Duplicate prevention:** each reminder gets a deterministic `dedupe_key`, for example
`vendor_due:{invoice_id}:{due_stage}:{date}`, protected by a UNIQUE index. Failed sends stay visible with
their error and can be retried by hand.

---

## 10. The 20 edge cases from the brief

| # | Case | Handling | Phase |
|---|---|---|---|
| 1 | Two users order the last stock | Row lock on the balance row plus a non-negative CHECK. The second order gets "only N left". | 3/5 |
| 2 | Partial vendor delivery | GRN line qty ≤ PO open qty. PO stays "partially received". | 4 |
| 3 | Duplicate invoice upload | UNIQUE vendor + normalized invoice no + FY, and a file hash warning. | 4 |
| 4 | Payment made, internet drops | Idempotency key. The client re-sends and gets the original result. | 4 |
| 5 | Double-click payment | Button locks while pending (**done**) plus the idempotency key. | 1 / 4 |
| 6 | Network failure mid stock deduction | Single DB transaction: all or nothing. | 3 |
| 7 | PO cancelled after partial receipt | Only the open qty is cancelled. Received stock and its ledger rows stay. | 4 |
| 8 | Franchisee returns damaged goods | Return document → quarantine location → write-off or vendor debit note. | 5 |
| 9 | Expired stock found after delivery | Batch traceability, a return/claim flow, and a risk signal on the dispatching warehouse. | 3/5 |
| 10 | Physical stock above system | A count variance creates a positive adjustment with reason and approval. Not silent. | 3 |
| 11 | Negative inventory | CHECK constraint plus a lock. Override needs a permission and is logged. | 3 |
| 12 | Wrong unit conversion | Per-product conversions, preview of converted qty before save, correction by reversal. | 2/3 |
| 13 | Recipe change mid-period | Versioned recipes with `valid_from`. | 6 |
| 14 | Sales imported twice | File hash plus UNIQUE external_ref per outlet/source. | 6 |
| 15 | Payment on wrong invoice | Allocations are separate rows. Reverse and re-allocate. History kept. | 4 |
| 16 | User leaves the company | Disable membership → their sessions end at once, history kept (**done**). | 1 |
| 17 | Tenant suspended with pending orders | Suspension blocks login and ends sessions (**done**). Orders stay frozen in their state until reactivation. Data export stays available to the platform. | 1 / 8 |
| 18 | Transfer never received | "In transit" location, ageing alert, receive or write off with approval. | 3 |
| 19 | Notification fails | Outbox retries with backoff. Failure is visible and can be resent. | 4 |
| 20 | Wrong backdated entry | Lock date, reversal entries only, backdating alert. | 3 |

---

## 11. Hosting, free tiers and costs

Figures read from the official pricing pages on **6 Dec 2026**. Recheck before deciding. Prices are in USD.

| | Supabase Free | Supabase Pro ($25/mo) | Vercel Hobby (free) | Vercel Pro ($20/mo per seat) |
|---|---|---|---|---|
| Database | 500 MB | 8 GB, then $0.125/GB | — | — |
| File storage | 1 GB | 100 GB | — | — |
| Egress / bandwidth | 5 GB | 250 GB | 100 GB | 1 TB |
| Backups | **None** | Daily, kept 7 days. PITR +$100/mo | — | — |
| Inactivity | **Paused after 1 week** | Never paused | Paused if over limits | — |
| Functions | 500k edge invocations | 2M | 1M invocations, 300 s max | 300–800 s |
| Cron | (pg_cron available) | | **Once per day minimum** | Every minute |
| Commercial use | Allowed | Allowed | **Restricted to personal, non-commercial use** (check vercel.com/docs/plans/hobby) | Allowed |

Firebase (Spark) was evaluated for auth and notifications: 50k MAU auth, Firestore 1 GiB / 50k reads / 20k writes
per day. Cloud Functions and Cloud Storage need the paid Blaze plan. Not chosen for core data (see §6).

**What the free tiers mean in practice**

- **Development and demo: free tiers are fine.** Supabase Free + Vercel Hobby + local Docker Postgres.
- **Not for production.** Supabase Free has no backups and pauses when idle. Vercel Hobby forbids commercial use
  and allows only daily cron, which cannot run payment reminders on time.
- **Minimum production: about $45/month** (Supabase Pro + one Vercel Pro seat), roughly ₹3,800–4,000.
  Add PITR ($100/mo) once real money flows through the ledgers. Daily backups alone can lose up to 24 hours of
  transactions.
- **Per-use extras:** WhatsApp Business API (per-conversation fees through a BSP), SMS (DLT-registered templates),
  transactional email, Razorpay fees per payment. All are quoted by the provider; check current rates.
- **Cheaper alternative:** one VPS in India running Node + Postgres for about $10–20/mo. This needs you to manage backups,
  patching and monitoring. The code runs unchanged there (plain Node, plain Postgres, SQL migrations).

Production security requirements: [DEPLOYMENT_GUIDE.md](DEPLOYMENT_GUIDE.md#production-checklist).
