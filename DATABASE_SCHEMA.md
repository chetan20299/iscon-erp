# Database Schema

PostgreSQL 17. Migrations: [web/migrations/](web/migrations/), applied in filename order by
`npm run db:migrate` (tracked in `schema_migrations`). **Never edit an applied migration. Add a new one.**

Diagram and planned tables: [ARCHITECTURE.md §5](ARCHITECTURE.md#5-entityrelationship-diagram).

## Roles

| Role | Used by | Rights |
|---|---|---|
| owner (`postgres`) | migrations, seed | everything |
| `erp_app` | all tenant code | SELECT/INSERT/UPDATE as granted, **never DELETE**. RLS limits it to `app.tenant_id`. |
| `erp_platform` | Super Admin code only | allow-all RLS policies, still no DELETE |

Login passwords for `erp_app` / `erp_platform` are set by the migration runner from `DATABASE_URL_APP` /
`DATABASE_URL_PLATFORM`.

## Request context

Set at the start of every transaction (see `web/src/lib/db.ts`):

| Setting | Read by |
|---|---|
| `app.tenant_id` | `current_tenant_id()`: all RLS policies |
| `app.user_id` | `current_app_user_id()`: audit trigger, "own row" policies |

## Tables (Phase 1)

### subscription_plans (platform-level)
| Column | Type | Notes |
|---|---|---|
| id | uuid PK | |
| code | text UNIQUE | `^[a-z0-9_]{2,40}$` |
| name, description | text | |
| price_monthly, price_yearly | numeric(12,2) | INR, ≥ 0 |
| trial_days | int | 0–365 |
| limits | jsonb | keys: max_brands, max_outlets, max_warehouses, max_users, max_monthly_transactions, max_storage_mb. `null` = unlimited |
| features | text[] | keys from `web/src/lib/plans.ts` |
| is_active, is_public | bool | inactive plans stay visible to tenants already on them |
| sort_order | int | |

Seeded by `0002_default_plans.sql`: Free Trial, Starter, Growth, Professional, Enterprise.

### tenants
One SaaS customer. `status` ∈ active / suspended / closed, plus `status_reason`. `gstin` is format-checked.

### brands
`(tenant_id, code)` unique; `code` `^[A-Z0-9]{2,12}$` (used in document numbers later). `industry`,
`currency` (INR), `timezone` (Asia/Kolkata).

### subscriptions
History is kept. **At most one current subscription per tenant** (partial unique index on statuses
trialing/active/past_due/grace/suspended). `price` is locked at subscribe time, so later plan price changes don't
affect it. To find "latest", order by *current first, then created_at*. A plan change cancels and inserts in one
transaction, so both rows share the same `created_at`.

### users
Global identity. `email` lower-case unique. `password_hash` is scrypt
(`scrypt$N$r$p$salt$hash`). `is_platform_admin`, `status`, `must_change_password`, `preferred_language`
(en/hi/gu; used as the display language, no migration was needed for Hindi/Gujarati). `erp_app` may update only its own row, and only these columns: name, phone, language, password fields,
last_login_at. It can never update `is_platform_admin` or `status`.

### roles
Per tenant. `code` set for the 8 built-in roles (unique per tenant). `permissions text[]` holds keys from
`web/src/lib/permissions.ts`. `brand_admin` always resolves to all permissions in code.

### memberships
User ↔ tenant. `UNIQUE (tenant_id, user_id)`. Composite FKs `(tenant_id, role_id)` and `(tenant_id, brand_id)`
block cross-tenant references. Scope: `brand_id` (null = all), `outlet_ids[]`, `warehouse_ids[]` (empty = all;
enforced once outlets exist in Phase 2). Disabling sets `status`, `disabled_at`, `disabled_by`. Rows are never removed.

### sessions
`id` = SHA-256 of the cookie token (the token itself is never stored). `tenant_id` = active business.
7-day absolute expiry, 24-hour idle timeout, `revoked_at` for logout, password change, disable or suspension.

### login_attempts
For login throttling: 5 failures per email / 30 per IP in 15 minutes. Sign-ups are recorded with marker
email `#register` (5 per IP per hour).

### audit_logs (append-only)
`tenant_id, user_id, action, entity, entity_id, old_data, new_data, ip, created_at`.
Row changes come from trigger `audit_row_change()` on every business table (`password_hash` stripped). Events
(`auth.login`, `auth.password_changed`, `tenant.registered`, …) are inserted by the app.
UPDATE/DELETE are rejected by trigger `audit_logs_immutable` and not granted to app roles.

## Tables (Phase 2, migration 0005)

Every table has `tenant_id`, RLS on the current tenant, an audit trigger, and no DELETE grant (records are set to inactive instead). Links between tables use composite foreign keys `(tenant_id, id)`, so a row can never point into another business.

| Table | Key columns / rules |
|---|---|
| `tenants.is_demo` | demo businesses: one-click demo login and SAMPLE previews (only when `DEMO_MODE=true`) |
| document_sequences | `(tenant_id, key) → last_value`. Used by `next_number()`; gap-free, one row lock per key |
| units | `code`, `name`, `dimension` mass/volume/count/pack, `factor_to_base` (g, ml, pcs). 14 defaults per business |
| product_categories | `brand_id`, `name` unique per brand |
| products | `sku` unique, `barcode` unique when set, `product_type` (8), `stock_unit_id`/`purchase_unit_id`/`consumption_unit_id`, `purchase_price` (per purchase unit, ex-GST), `selling_price` (required when `is_sellable`), `min/max_stock`, `reorder_level/qty`, `gst_rate`, `hsn_code`, `track_batches/expiry`, `shelf_life_days`, `image_document_id` |
| product_units | `(product_id, unit_id) → factor`: how many stock units are in one of that unit |
| vendors | `code`, GSTIN (format CHECK + app checksum, unique when set), PAN, mobile, bank account/IFSC, UPI, `payment_terms_days`, `credit_limit`, `opening_balance` (+ = we owe), `status` active/inactive/blocked |
| vendor_products | `(vendor, product, unit)` unique, `price`, `lead_time_days`, `min_order_qty`, at most one active preferred vendor per product |
| vendor_price_history | written by trigger `record_vendor_price` on insert and on price/unit change |
| warehouses | `code` (WH-01), address, GSTIN, `manager_user_id` (must be a member) |
| warehouse_bins | `(warehouse_id, code)` unique |
| outlets | `code` (OUT-001), `outlet_type`, `ownership` franchise/company, `franchise_owner_id` (must be a member; none for company outlets), `supply_warehouse_id`, `status` active/inactive/closed |
| documents | `entity_type` + `entity_id`, `label`, `file_name`, `mime_type` (checked from bytes), `size_bytes` ≤ 4 MB, `sha256` |
| document_blobs | `document_id → content bytea`. Kept separate so lists never load file bytes |

`memberships.outlet_ids` / `warehouse_ids` limit what a staff member sees. Empty means everything, which suits head-office roles. A franchise owner always sees the outlets they own.

## Tables (Phase 3, migration 0006)

Stock is changed only by `stock_post()`. The app role (erp_app) may SELECT every stock table and INSERT only movements, batches and count lines. It cannot UPDATE or DELETE any of them. A mistake is fixed with a reversal entry.

| Table | Key columns / rules |
|---|---|
| stock_movements | one entry (header). `number` (OPN-, IN-, USE-, WST-, TRF-, ADJ-, CNT-, REV- + 5 digits), `movement_type` (opening, stock_in, issue, wastage, transfer, adjustment, count, reversal), `from_type/from_id`, `to_type/to_id` (warehouse or outlet), `reason`, `reference` (bill/challan), `notes`, `idempotency_key` UNIQUE per tenant, `reverses_movement_id` (partial unique: reversed at most once), `created_by` |
| stock_batches | `(tenant, product, batch_no)` unique, `expiry_date`, `mfg_date`. Write-once |
| stock_ledger | one row per line: `product_id`, location, `batch_id`, `qty` (≠ 0; + in, − out, in stock units), `unit_cost`, `value`, `balance_after` (≥ 0), `entered_qty`/`entered_unit_id` (what the user typed) |
| stock_balances | PK `(tenant, product, location_type, location_id)`, `qty ≥ 0`, `avg_cost` (weighted average), generated `warehouse_id`/`outlet_id` with real FKs |
| stock_batch_balances | per batch per location, `qty ≥ 0` |
| stock_count_lines | `movement_id`, `product_id`, `expected_qty`, `counted_qty`, `unit_cost` (the count result, kept even when there is no difference) |

Trigger `lock_stock_unit` on products refuses a stock unit change once the product has ledger rows (`STOCK_UNIT_LOCKED`).

## Tables (Phase 4, migration 0007)

Money is never edited or deleted. erp_app may INSERT documents and UPDATE only status columns (plus the settings row).
Settlements (`payment_allocations`) are written only by functions; a correction is a negative row that reverses an earlier one.
Every table has RLS on `current_tenant_id()`, composite FKs `(tenant_id, id)`, an audit trigger and (documents) an `idempotency_key` unique per tenant.

| Table | Key columns / rules |
|---|---|
| purchase_settings | one row per tenant: `po_second_approval_above` (50000), `payment_approval_above` (25000), `reminder_before_days` (3), `overdue_repeat_days` (7), `over_receipt_percent` (0) |
| purchase_requests / _lines | `PR-` number, warehouse, `needed_by`, status submitted → approved / rejected / cancelled → ordered; lines: product, unit, qty, optional suggested vendor |
| purchase_orders / _lines | `PO-`, vendor, warehouse, optional request, status pending_approval → approved → sent → partly_received → received / closed; cancelled, rejected. `approvals_needed` 1 or 2, totals CHECK `total = subtotal + tax_total`. Lines snapshot `factor` (stock units per ordered unit), `rate`, `gst_rate`; `cancelled_qty` ≤ qty |
| approvals | `doc_type` (purchase_request, purchase_order, vendor_payment), `level` 1/2, decision, note. UNIQUE per doc+level and per doc+person |
| goods_receipts / _lines | `GRN-`, order, vendor, warehouse, challan, vehicle, `movement_id` (the `grn` stock entry). Lines: CHECK `received = accepted + rejected`, reason required when rejected, batch/expiry |
| purchase_invoices / _lines | `BILL-`, vendor, optional order, `vendor_invoice_no`, generated `invoice_no_norm` (A–Z0–9 only, upper) and `fiscal_year` (start year, April–March). CGST/SGST or IGST (CHECK), freight, round off ±1, CHECK total. Status open / disputed / cancelled. Unique index `purchase_invoices_no_duplicate` (tenant, vendor, invoice_no_norm, fiscal_year) where not cancelled |
| vendor_payments | `PAY-` / `RFD-`, kind payment / refund, method, `reference` (required unless cash), status pending_approval → posted / rejected; posted → bounced / reversed. `planned_allocations` (bills to settle when approved). Unique index `vendor_payments_no_duplicate_ref` (tenant, vendor, method, upper(reference)) for live payments |
| vendor_notes | `DN-` (debit, raised by us) / `CN-` (credit, from vendor), amount, reason, optional bill, receipt and `movement_id` (`purchase_return` stock entry) |
| payment_allocations | bill ← payment or note, `amount` (negative = reversal of `reverses_id`, which is UNIQUE). No direct INSERT for erp_app |
| notifications | `audience` (a permission code: everyone holding it sees it), `kind`, title, body, `link` (app path only, CHECK), `dedupe_key` UNIQUE per tenant |
| notification_reads | (notification, user): read state per person |

Views (all `security_invoker`): `purchase_invoice_balances(invoice_id, settled, outstanding)`, `vendor_payment_balances(payment_id, allocated, unallocated)`,
`vendor_ledger(vendor_id, entry_date, entry_at, entry_type, doc_id, doc_no, amount)`: opening + bills − payments + refunds ± bounces/reversals − notes.
Stock movement types `grn` (GRN-) and `purchase_return` (PRT-) added.

## Tables (Phase 5, migration 0008)

Same money rules as Phase 4: insert-only, status columns are the only updates, settlements only through functions.

| Table / column | Key columns / rules |
|---|---|
| products.franchise_price | per stock unit, before GST; empty = cost + `purchase_settings.franchise_markup_percent` (10) |
| outlets.credit_limit, payment_terms_days | empty limit = no limit; credit days 0–120 (default 7) |
| purchase_settings.order_auto_approve_below | 0 = every outlet order is approved by a person |
| franchise_orders / _lines | `FO-`, outlet, supplying warehouse, status submitted → approved → dispatched → received; rejected, cancelled. Lines snapshot `factor`, `rate`, `gst_rate`; CHECKs approved ≤ ordered, dispatched ≤ approved, received ≤ dispatched, damaged ≤ received. `dispatch_movement_id` (DSP-), `receipt_movement_id` (RCV-) |
| franchise_invoices / _lines | `FI-`, outlet, order (one live invoice per order), invoice/due date, CGST/SGST or IGST, total; status open / cancelled |
| franchise_payments | `FP-`, outlet, amount, method, reference, status pending → posted / rejected; posted → bounced. Unique index `franchise_payments_no_duplicate_ref` for live payments. Optional proof document |
| franchise_allocations | invoice ← payment, negative = reversal of `reverses_id` (UNIQUE). No direct INSERT for erp_app |
| notifications.outlet_id | optional; then only people with that outlet in scope see it |

Views (`security_invoker`): `franchise_invoice_balances`, `franchise_payment_balances`, `outlet_ledger(outlet_id, entry_date, entry_at, entry_type invoice/payment/bounced, doc_id, doc_no, amount)` (+ = outlet owes more).
Functions (SECURITY DEFINER, tenant-checked): `franchise_allocate`, `franchise_auto_allocate(payment)` (oldest due first), `franchise_reverse_allocation`, `set_franchise_payment_status(payment, status, note)` (allowed: pending→posted/rejected, posted→bounced; posting auto-settles, bouncing reverses).
Stock movement types `dispatch` (DSP-) and `order_receipt` (RCV-) added. `franchise_owner` role loses `payments.view`.

## Tables (Phase 6, migration 0009)

Sales history is insert-only. A wrong entry is reversed with a note (`status`, `status_note`, `status_by`, `status_at` are the only columns the app can update). Sales never move stock.

| Table | Key columns / rules |
|---|---|
| recipes | menu item (`product_id`), `version`, `yield_qty` (> 0), status active / retired, `retired_at`. Partial unique index `recipes_one_active`: one active version per item. Saving a change retires the old version and inserts version + 1 |
| recipe_lines | material, `qty` in `unit_id`, `factor` to the stock unit, `wastage_percent` (0–100); one line per material per recipe |
| sales_entries | `SAL-`, outlet, `business_date`, `source` manual / import / pos, `external_ref` (bill no. or file batch), gross, discount, net, tax (GST inside the price), cash, upi, card, other. CHECKs: `net = gross − discount`, `cash + upi + card + other = net`, reversed needs a note. Unique `(tenant, outlet, source, external_ref)`: a POS bill or import batch posts once. Idempotency key unique |
| sales_lines | item, qty, rate, amount, gst_rate, `recipe_id` = the recipe version used |
| sales_consumption | theoretical use per entry and material: sold ÷ yield × qty × factor × (1 + loss %), `unit_cost` = outlet average cost or standard purchase cost. Not audited (derived) |
| api_keys | POS keys: `prefix` (`isk_` + 8 hex), `key_hash` (sha-256; the key itself is never stored), allowed `outlet_ids` (empty = all), `created_by`, `revoked_at/by`, `last_used_at` (written by erp_platform only) |

Actual use (Used vs recipe page) = outlet stock ledger out-movements of type issue, count and adjustment (reversals follow the original type). Wastage is shown separately.

## Tables (Phases 7–9, migrations 0010–0019)

| Migration | Table / change | Key columns / rules |
|---|---|---|
| 0010 print & GST | tenants | `address`, `pincode`, `invoice_terms`, `logo_document_id` |
| | purchase_settings | `gst_price_mode` standard / inclusive / exclusive |
| | sales_entries, franchise_orders, franchise_invoices, purchase_orders, purchase_invoices | `prices_include_gst` snapshot at creation (no UPDATE grant) |
| 0011 expenses | expense_settings | auto-approve limit |
| | expense_categories | per business; defaults seeded |
| | expenses | `EXP-`, location_type outlet / warehouse / head_office, category, date, amount, GST, method, paid to, `bill_document_id`, status pending / approved / rejected / reversed (status columns only are updatable) |
| | recurring_expenses | day of month, start, stop; `generate_recurring_expenses(date, tenant)` runs in the reminders cron |
| | budgets | month, category, location, amount |
| 0012 risk | risk_rules | 11 rules: limit, severity, on/off |
| | risk_alerts | rule, outlet, evidence JSON, links; one per problem per week (unique dedupe key) |
| | investigations / investigation_notes | `INV-`, status, assigned to; notes timeline, files |
| | outlet_risk_scores | 0–100 per outlet per day |
| | `app_user_can(permission)` | RLS helper: risk tables need `risk.view` |
| 0013 billing | billing_invoices | `SUB-`, period, amount, GST, status |
| | billing_payments, billing_events | Razorpay ids; webhook events stored once (unique event id) |
| | subscriptions / plans | trial end, grace end, read-only, scheduled downgrade |
| 0014 security | user_mfa | `user_id` PK, `secret_enc` (AES-GCM), `enabled_at`, `last_step` (replay guard) |
| | mfa_recovery_codes | sha-256 `code_hash`, `used_at`, `revoked_at` |
| | rate_limits | `key` PK, `window_start`, `count` (window resets in place) |
| | sessions.mfa_pending, tenants.mfa_required | `'verify'`/`'enrol'`; default true |
| 0015 reports | roles | adds `reports.export` |
| 0016 outlet-only roles | roles.outlet_only | bool, default false. True for `franchise_owner`, `outlet_manager`, `cart_operator`; custom roles without head-office permissions backfilled. Outlet-only people never see or act on a warehouse |
| 0017 lock date, categories | tenants.lock_date | date, null = no lock. Set by `settings.manage` (app role may update only this column) |
| | `lock_date_guard()` triggers | on sales_entries, expenses, purchase_invoices, vendor_payments, franchise_invoices, franchise_payments, stock_movements (insert). Raise `DATE_LOCKED` for a date on or before the lock date (stock uses the IST created date, or the reversed movement's date) |
| | `generate_recurring_expenses` | a locked day moves to lock date + 1 |
| | expense_categories | custom categories: add, rename, turn off; never deleted |
| | notifications.user_id | a notification for one person only (for example the maker of an expense); index `notifications_user` |
| 0018 cancel plan, errors | subscriptions.cancel_requested_at | set when the business cancels; plan runs to period end, then suspended, data kept |
| | error_logs | unexpected server errors. No `tenant_id`. `erp_app` INSERT only, `erp_platform` SELECT only, RLS on, index `error_logs_recent`. Emails and numbers of 6+ digits masked. Rows older than 90 days removed daily by `prune_error_logs()` (0020: SECURITY DEFINER, `search_path = public, pg_temp`, touches only `error_logs`, EXECUTE for `erp_platform` only) |
| 0019 outlet reorder | outlet_reorder_levels | `(tenant, outlet, product)` unique, `reorder_level` and `reorder_qty` numeric(18,4), RLS, no DELETE. Permission `inventory.reorder` (area_manager) |
| 0020 error-log retention | `prune_error_logs()` | deletes `error_logs` rows older than 90 days; SECURITY DEFINER; EXECUTE for `erp_platform` only; called by the daily cron |
| 0021 order-line indexes | purchase_request_lines, purchase_order_lines, franchise_order_lines | index `(tenant_id, product_id)` for the on-order lookups in reorder suggestions |

MFA and rate-limit tables are per user or IP: no `tenant_id`, RLS `user_id = current_app_user_id()`, no row audit (secrets never reach `audit_logs`; the app logs `auth.mfa_*` events). No DELETE grants anywhere.

## Functions

| Function | Purpose |
|---|---|
| `current_tenant_id()`, `current_app_user_id()` | read request context |
| `auth_find_user(email)` | SECURITY DEFINER. Login lookup across tenants, returns only id/hash/status/admin flag. |
| `invite_find_or_create_user(email, name, phone, hash)` | SECURITY DEFINER. Requires tenant context. Returns the existing user unchanged or creates one with `must_change_password`. |
| `admin_reset_password(user_id, hash)` | SECURITY DEFINER. Sets a temporary password **only** if the user's sole membership is in the current tenant and they are not a Super Admin. Ends their sessions and writes an audit row. |
| `audit_row_change()` | audit trigger |
| `set_updated_at()` | keeps `updated_at` current |
| `next_number(key, prefix, width)` | next gap-free document number for the current tenant, e.g. `VEN-0006` |
| `seed_default_units(tenant)` | adds the 14 standard units to a new business |
| `record_vendor_price()` | trigger: price history |
| `allocate_to_invoice(invoice, payment?, note?, amount, reason?)` | SECURITY DEFINER. Locks bill and payment/note, checks same tenant and vendor, posted source, open bill; refuses `OVER_ALLOCATION_INVOICE` / `OVER_ALLOCATION_SOURCE` (DETAIL has the amount left) |
| `reverse_allocation(allocation, reason)` | SECURITY DEFINER. Inserts the negative row; once only (`ALLOCATION_ALREADY_REVERSED`) |
| `set_payment_status(payment, status, note)` | SECURITY DEFINER. pending_approval → posted/rejected, posted → bounced/reversed (else `PAYMENT_STATUS_CHANGE`). Bounce/reverse undoes every live settlement of the payment |
| `generate_payment_reminders(date)` | SECURITY DEFINER, EXECUTE for erp_platform only. For every active business: "due in N days", "due today", overdue on day 1 then every N days. Dedupe key bill+stage+date: running it again the same day creates nothing. Exact days: a day the job does not run is skipped, not caught up |
| `stock_post(movement, product, loc_type, loc, qty, unit_cost?, batch?, entered_qty?, entered_unit?)` | SECURITY DEFINER. The only writer of stock. Checks tenant, that the movement was created in this transaction, product and location belong to the tenant. Inflow: needs a batch for batch-tracked items, updates weighted average. Outflow: at average cost, raises `INSUFFICIENT_STOCK`; batch-tracked items take earliest expiry first (`INSUFFICIENT_BATCH_STOCK`). Locks the balance rows. Returns `(batch_id, qty, unit_cost, balance_after)` per ledger row |

## RLS summary

| Table | erp_app sees |
|---|---|
| tenants | current tenant, plus names of tenants the user belongs to |
| brands, roles | current tenant (read/write) |
| memberships | current tenant, plus the user's own memberships elsewhere (read) |
| users | self, plus members of the current tenant. Updates only self. |
| subscriptions | current tenant (read only) |
| subscription_plans | active plans, plus the plan the tenant is on (read only) |
| audit_logs | current tenant (read). Insert for own tenant or tenant-less events. |
| sessions, login_attempts | all rows (auth infrastructure; no tenant data, token stored hashed) |
| schema_migrations | nothing |

`0003_hardening.sql` revokes everything from Supabase's `anon` / `authenticated` roles. The app does not use
Supabase's auto-generated Data API, and that API must not expose these tables.
