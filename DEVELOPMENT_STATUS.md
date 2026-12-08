# Development Status

_Last updated: 7 Dec 2026 · Current phase: **9 — Security & ops (built; production deployment pending)** · Phases 7 and 8 complete_

Legend: ✅ done and tested · 🟡 partly done (limits stated) · ⏳ pending (phase shown)

## Phase 0 — Architecture ✅
Product architecture, system flow, ER diagram, roles and permissions, feature checklist, API structure, stack choice,
cost and free-tier review → [ARCHITECTURE.md](ARCHITECTURE.md).

## Phase 1 — Foundation

| Item | Status | Notes |
|---|---|---|
| Project setup (Next.js 16, TS, Tailwind 4, Zod, postgres.js) | ✅ | `web/` |
| Local Postgres via Docker, SQL migrations, seed | ✅ | 19 migrations (0001–0019; 0020 unused) |
| Multi-tenant isolation with Postgres RLS (fail-closed) | ✅ | 18 DB security tests |
| Separate DB roles: app / platform / owner; no DELETE grants | ✅ | |
| Append-only audit log (trigger on every table + auth events) | ✅ | owner cannot edit it either |
| Registration: tenant + brand + 8 roles + admin + 14-day trial | ✅ | |
| Login, logout, logout all devices, session list | ✅ | DB sessions, 7-day absolute / 24 h idle |
| Password policy, scrypt hashing, timing-safe failed logins | ✅ | |
| Login throttling (5/email, 30/IP per 15 min); sign-up limit 5/IP/hour | ✅ | |
| Forced password change for temporary passwords | ✅ | |
| Business switcher (one login, several businesses) | ✅ | |
| Staff: add (temp password), change role, disable/restore, admin password reset | ✅ | disabling ends their sessions at once |
| Roles: 8 built-in + custom, permission editor, no privilege escalation | ✅ | Brand Admin locked |
| Plan user limit enforced on add/restore staff | ✅ | other limits enforced as their modules ship |
| Head Office dashboard (live figures) + quick actions | ✅ | unbuilt modules shown as "Coming in Phase N", never fake numbers |
| Simple home for franchise owner / outlet manager / cart operator | 🟡 | layout ready; its buttons work as Phases 3–6 ship |
| Super Admin: overview (businesses, trials, paying, expired, MRR, ARR, users) | ✅ | |
| Super Admin: customers list, suspend (ends sessions) / activate, manual plan change | ✅ | |
| Super Admin: plan management (prices, trial days, limits, features) | ✅ | |
| Audit trail screen with filters and paging | ✅ | |
| Responsive shell: bottom nav (phone), icon rail (tablet), sidebar (desktop) | ✅ | checked at 11 widths, 320–1920px |
| Phone cards instead of tables | ✅ | staff list |
| PWA: manifest, icons, standalone, service worker, offline page, online banner | ✅ | install prompt needs HTTPS (works on Vercel) |
| Offline safety: saves blocked offline, never queued silently | ✅ | Phase 3 added an on-phone stock count draft |
| Security headers (CSP, HSTS, frame-deny, nosniff) | ✅ | Phase 9: nonce CSP per request; frames same-origin only (bill preview) |
| REST: `/api/v1/health`, `/api/v1/me` | ✅ | |
| Supabase hardening (Data API roles revoked, RLS on every table) | ✅ | |

### Not done in Phase 1 (deliberately, with reason)
| Item | When | Why / risk |
|---|---|---|
| **MFA (TOTP) for admins** | ✅ Phase 9 | required for Super Admin and Brand Admin of real businesses |
| Self-service password reset (email/SMS) | When an email/SMS provider is chosen | needs email/SMS delivery; admin reset exists now. Phase 4 built in-app notifications only |
| Hindi / Gujarati UI | ✅ | built without a library (`src/lib/i18n`, en/hi/gu, language picker on login and My Account, no migration). Every screen translated, including Super Admin. Stays English by design: printed GST bills/invoices, CSV/Excel exports, and text saved in the database (notification text, role names, typed notes) |
| Dashboard date/outlet/vendor filters, drill-down reports | Phase 3–7 | no transactions exist yet to filter |
| Super Admin: storage/API usage, system health, error logs, payment collection | Phases 8–9 | |
| shadcn/ui | when complex widgets are needed | own 10 small components suffice so far |
| Generic API rate limiting | ✅ Phase 9 | login, POS API, documents, report export |
| Outlet/warehouse scope enforcement on memberships | ✅ Phase 2 | |

## Phase 2 — Master data ✅

| Item | Status | Notes |
|---|---|---|
| Units (14 defaults per business + custom) and conversions | ✅ | mass/volume convert automatically; packs need "1 box = ? packets" |
| Product categories | ✅ | |
| Products: 8 types, SKU auto-numbering, barcode (camera scan where supported), 3 units, GST/HSN, stock levels, batch/expiry flags, photo | ✅ | stock unit can still change; Phase 3 locks it once stock moves |
| Vendors: GSTIN check digit, PAN matched to GSTIN, bank/UPI, terms, credit limit, opening balance | ✅ | bank details shown only to `vendors.manage` / `payments.view` |
| Vendor price list per product and unit, preferred vendor, price history, compare per stock unit | ✅ | history written by DB trigger |
| Warehouses with manager and bins | ✅ | plan limit `max_warehouses` |
| Outlets: type, franchise/company, owner, supplying warehouse | ✅ | plan limit `max_outlets` |
| Franchise owners page; add owner → add outlet | ✅ | |
| Brands page (more than one brand needs the `multi_brand` feature) | ✅ | |
| Staff "works at" editor: outlets and warehouses | ✅ | franchise owners always see outlets they own |
| Scope enforcement on outlet and warehouse lists, detail pages and documents | ✅ | someone else's outlet returns 404 |
| Documents: photo/PDF upload, real type checked from bytes, 4 MB, images shrunk in the browser, served only after login and permission checks | ✅ | stored in Postgres; move to object storage when storage grows (see ARCHITECTURE) |
| Plan-locked module → `/upgrade` page | ✅ | online upgrade Phase 8 |
| Dashboard: real counts for outlets, warehouses, vendors, materials, menu items | ✅ | |
| **Demo mode**: one-click login for all 9 roles + in-app role switcher + SAMPLE previews | ✅ | see below |

### Demo mode
- Turned on by `DEMO_MODE=true`. It works only for businesses marked `tenants.is_demo` (the seed marks Iscon and Chai).
- Login page shows "Try the demo" with all 9 roles. Inside the app, a bar switches role in one tap.
- Super Admin demo login is refused while any non-demo business exists.
- Data for Phases 1–2 is real seeded data: 3 warehouses with bins, 5 outlets, 5 vendors, 20 materials, 10 menu items, vendor prices.
- Figures for Phases 3–7 (stock value, sales, dues, risk alerts and so on) are hand-written samples. They sit in a dashed box marked **SAMPLE DATA** and are never mixed with real figures. They live in `web/src/lib/demo.ts`.
- **Never set `DEMO_MODE=true` on a deployment with real customers.**

## Phase 3 — Inventory ledger ✅
| Item | Status | Notes |
|---|---|---|
| Append-only stock ledger; balances written only by `stock_post()` (SECURITY DEFINER) | ✅ | app role has no UPDATE/DELETE on any stock table |
| Stock never negative (CHECK + function check, clear "Not enough X at Y" message) | ✅ | |
| Weighted average cost; batches picked first-expiry-first-out | ✅ | FIFO costing not offered; average cost is simpler and fits a food business |
| Stock in, opening stock, used/issued, wastage (with reasons), transfer, adjustment, blind stock count | ✅ | |
| Reversal instead of edit/delete; each entry reversed at most once | ✅ | |
| Idempotency: one key per form, double tap or retry never posts twice | ✅ | |
| Stock unit locked once a product has stock history | ✅ | |
| Outlet staff act only on their own outlet, never on a warehouse | ✅ | |
| Stock page: per place or totals across places, low stock, expiring, history, product stock card | ✅ | |
| Offline: count draft saved on the phone, clearly marked "Not submitted", never auto-sent | ✅ | |
| Offline queue for other stock entries | ⏳ | deliberately not done: a queued entry could fail later (stock gone); entries are blocked offline with a message |
| Transfer with dispatch → receive steps | ✅ Phase 5 | outlet orders: pack & send, then the outlet confirms what arrived |
| Outlet reorder levels | ✅ | migration 0019, `/outlets/[id]/reorder`, permission `inventory.reorder` (area manager) |

### UI redesign (with Phase 3)
- Iscon brand from the website: forest green `#0e3b2c`, saffron `#f2951b`, ivory background, Bricolage Grotesque + Figtree fonts, Iscon logo. This is the app-wide theme; per-business logos come later.
- Every route has a skeleton while loading, an error screen with Retry (knows when you are offline) and a branded "not found".
- Toast messages, in-app confirm popups (no browser `confirm()`), buttons show a spinner while saving and "No internet" when offline, first wrong field is scrolled to and focused.
- Phones: compact one-line list rows, bottom sheet item picker, sticky save button above the bottom bar, safe-area padding for iPhone.
- Tables: one line per cell, scroll sideways when wide; thin saffron scrollbars everywhere.
- The row you tap stays highlighted, also when you come back to the list.
- Pagination (25 per page, "Showing 1–25 of 132") on every list; the audit trail uses fast "Older entries" paging.

### Bugs found and fixed during Phase 3
- Stock count failed for real users ("permission denied for table stock_balances"): it locked balance rows, which the app role may not do. The seed ran as owner, so it was hidden. Now the count checks the balance after posting and asks to resubmit if stock changed meanwhile.
- Logo did not load on the login page (the login redirect caught `/brand/*`).
- Low stock counted every product at warehouses with no stock at all (43 instead of 3).

## Phase 4 — Purchasing & payables ✅
| Item | Status | Notes |
|---|---|---|
| Purchase request → approval (maker ≠ checker) → purchase order | ✅ | an order from an approved request starts approved (level 1) |
| Two-level approval above a limit (default ₹50,000), by two different people, neither the buyer | ✅ | `approvals` is unique per level and per person |
| Send order on WhatsApp, vendor confirmation no., print / PDF, cancel open quantity | ✅ | |
| Goods receipt with quality check: received = accepted + rejected (reason required); only accepted stock is posted | ✅ | over-delivery beyond the open qty (+ allowed %) is refused; reject the extra as "Extra quantity" |
| Vendor bill with CGST/SGST or IGST from GSTIN/state, freight, round off, photo/PDF | ✅ | totals always recomputed on the server |
| Duplicate bill refused: same vendor + bill no. (spaces/case/symbols ignored) + financial year | ✅ | unique index, cancelled bills excluded |
| Three-way check on the bill page: ordered vs received vs billed | ✅ | shown, not blocking |
| Payments: UPI/NEFT/RTGS/IMPS/cheque/cash, settle bills oldest first, advance payments | ✅ | settlements only through `allocate_to_invoice()` with row locks: never over-settled |
| Duplicate payment warning (same vendor + amount + date) and duplicate reference refused | ✅ | |
| Payment approval above a limit (default ₹25,000) for staff without "Approve payments" | ✅ | |
| Cheque bounced / payment reversed: settlements undone automatically, bill due again | ✅ | insert-only: negative rows reverse earlier ones |
| Debit notes (with goods returned to vendor → stock out) and credit notes | ✅ | |
| Vendor ledger with running balance; vendor page shows amount owed, overdue, bills this year, quality % | ✅ | ledger is a database view, never stored |
| Reminders: due in N days, due today, overdue (repeat every N days) | ✅ | in-app notifications with bell + unread count; daily cron `/api/cron/reminders` (Bearer `CRON_SECRET`), safe to run many times |
| Business settings page (approval limits, over-receipt %, reminder days) | ✅ | |
| Dashboard: we owe vendors, overdue, due in 7 days, waiting for approval, orders to receive | ✅ | Phase 4 SAMPLE tiles removed |
| Email / WhatsApp / SMS delivery of reminders | ⏳ | needs a provider account; notifications are stored so an adapter can send them later |
| Reorder suggestions (auto purchase request from low stock) | ✅ | pre-filled forms: `/purchases/requests/new?suggest=<warehouse>`; see Phase 7 for limits |

### Bugs found and fixed during Phase 4
- New purchase order without a request: the warehouse box showed a warehouse, but saving said "Choose a warehouse" (empty default kept by `??`).
- Vendor page crashed: compared the bill's financial year (stored as the start year, 2026) with the label "2026-27".
- Notification label for "Due soon" used the wrong kind name.

## Phase 5 — Franchise ordering & outlet dues ✅
| Item | Status | Notes |
|---|---|---|
| Franchisee places an order for their outlet from the Head Office price list | ✅ | price = product's franchise price, or cost + markup % (Settings); GST type from warehouse/outlet |
| Approval with credit check: overdue dues or dues + order above the outlet's credit limit | ✅ | approver must tick "Approve anyway" and write a note; maker ≠ checker; quantities can be lowered; auto-approve below a set amount (default off) |
| Warehouse packs & sends: stock leaves the warehouse, earliest expiry first (`dispatch`, DSP-) | ✅ | can send less than approved when stock is short |
| Outlet confirms what arrived: received, damaged, reason for short/damaged | ✅ | good qty enters outlet stock with the same batches and cost (`order_receipt`, RCV-); Head Office is notified of short/damaged |
| Outlet invoice (FI-) made automatically for the good quantity, due after the outlet's credit days | ✅ | printable tax invoice; existing advance payments settle it at once |
| Outlet payments (FP-): franchisee reports (with screenshot) → accounts checks the bank → received / not found; bounced undoes settlements | ✅ | payments recorded by accounts post straight away; settle the oldest invoices first; duplicate reference refused |
| Outlet dues page (by outlet, invoices, payments), outlet ledger with running balance | ✅ | franchisees see only their own outlets |
| Dashboards: orders to approve / pack / on the way, outlets owe, overdue; franchisee: due to Head Office | ✅ | Phase 5 SAMPLE figures removed |
| Product franchise price; outlet credit limit and credit days | ✅ | product and outlet forms |
| Franchise owners no longer see vendor payables (`payments.view` removed from the role) | ✅ | privacy fix (migration 0008) |
| Notifications for one outlet only reach people with that outlet in scope | ✅ | `notifications.outlet_id` |
| Header bar with profile menu (name, role, email, business, notifications, my account, log out); ☰ side panel on phones | ✅ | |
| Leftover "Coming in Phase 2–4" placeholders replaced with real figures (outlet, warehouse, platform pages) | ✅ | |
| Dues reminders to franchisees by WhatsApp/SMS | ⏳ | needs a provider (same as vendor reminders) |

### Bugs found and fixed during Phase 5
- Several pages still showed "Coming in Phase 2–4" although those modules were built (outlet stock, warehouse stock value, platform counts).
- Franchise owners could open vendor bills and vendor reminders through `payments.view`.

## Phase 6 — Recipes, sales & consumption ✅
| Item | Status | Notes |
|---|---|---|
| Recipes (BOM) per menu item: materials, qty, unit, allowed loss %, yield; live cost per plate and margin | ✅ | plan feature `recipes` |
| Recipe versions: a change saves a new version; old sales keep the version they used | ✅ | one active version per item (DB index) |
| Daily sales entry per outlet: −/+ per item at menu price, discount, cash/UPI/card/other must match | ✅ | warns when the day is already entered; "Rest ₹X in Cash/UPI/Card" buttons |
| Sales file import (CSV): all-or-nothing, the same file twice adds nothing | ✅ | dates as 2026-12-06 or 06/12/2026 |
| POS API `POST /api/v1/sales` with per-business keys (hashed, revocable, outlet allow-list) | ✅ | Enterprise (`api_access`); safe retries by bill number |
| Theoretical use stored for each sale; Used vs recipe page compares it with actual outlet use | ✅ | sales never take stock out, so an outlet can always record sales |
| Reverse a wrong sales entry with a note (nothing deleted) | ✅ | same-day own entry, or `inventory.adjust` |
| Dashboards: sales today / this month, outlets that have not entered today, material cost %, items without a recipe | ✅ | Phase 6 SAMPLE figures removed |
| Mobile text check: no word may break letter by letter (320–1920 px, list and detail pages) | ✅ | found and fixed: sales entry rows and list rows with number + name + amount + status |
| Rate limit on the POS API | ✅ | Phase 9: 120/min per key, 600/min per IP |
| Variance alerts when actual use is far above recipe use | ✅ | Phase 7 risk rule |

### Bugs found and fixed during Phase 6
- Sales entry on a phone showed item names one letter per line: the quantity box took full width. The row now wraps.
- Phone list rows (orders, purchase orders, outlet invoices, requests) squeezed the "FO-00003 · Manek Chowk Cart" title to a few letters per line when the status badge was long. The amount and status now drop below the title. The responsive test now fails on any text with fewer than 4 letters per line.
- A test that lent POS access picked the cancelled trial plan; it now picks the live subscription.

## Phase 7 — Expenses, risk & fraud, reports ✅
| Item | Status | Notes |
|---|---|---|
| Expenses (EXP-): outlet / warehouse / head office, category, GST, bill photo with preview, approve or reject, reverse with a note | ✅ | migration 0011; auto-approve under a set amount |
| Monthly recurring expenses (made by the daily reminders job) and monthly budgets with over-budget warning | ✅ | |
| Profit & loss (`/reports/pnl`): sales − material cost − expenses, by month and outlet | ✅ | `reports.pnl`; head office only |
| Risk rules (11): over-recipe use, wastage, no sales 2 days, sales drop 30%, count differences, late entries, many reversals, short deliveries, bounced payments, high cash share, expenses over budget | ✅ | migration 0012; each rule has a limit, severity and on/off |
| Risk alerts with evidence links, outlet risk score 0–100, investigations with notes and files | ✅ | daily cron + "Run checks now"; one alert per problem per week |
| Risk is head office / area manager only (DB-level `app_user_can`) | ✅ | |
| Reports (13): daily sales, by outlet, by item, payment modes, item margin, stock on hand, movements, expiry, wastage, purchase register, vendor ageing, outlet dues ageing, GST summary | ✅ | CSV and real Excel (.xlsx), max 50,000 rows; `reports.export` (migration 0015) |
| Printable bills and receipts as PDF (browser "Save as PDF"): tax invoice, payment receipt, vendor payment, debit/credit note, PO, vendor bill, outlet order, sale | ✅ | branch logo, business details, PAID / CANCELLED stamp; preview in a popup |
| One GST price setting (Settings): standard / prices include GST / prices exclude GST; each document keeps the mode it was made with | ✅ | migration 0010 |
| Custom expense categories (add, rename, turn off; never deleted); attach a bill after saving (once); maker notified on approve/reject | ✅ | migration 0017; Categories tab for head office with `expenses.approve` or `settings.manage`. Notification kinds `expense_approved/rejected` still lack an icon |
| Reports "Download PDF" (browser print) | ✅ | logo, filters, generated time, page numbers, landscape above 6 columns; the PDF opens `/reports/<name>?print=1` in a new tab with every row (same 50,000 cap as CSV/Excel), needs `reports.export` and shares the export rate limit (30 a minute); without `reports.export` it prints the rows on screen |
| Lock date (`tenants.lock_date`, Settings) | ✅ | DB triggers on sales, expenses, bills, vendor and outlet payments/invoices, stock entries; "This date is locked; ask head office."; POS API `422 date_locked`. Risk rule `backdated_entry` uses the lock date, else 3 days |
| Outlet reorder levels and suggestions from low stock | ✅ | migration 0019. suggestions subtract stock already on order (warehouse: submitted/approved requests + purchase orders not fully received; outlet: submitted/approved/dispatched outlet orders); fully covered items drop out; Low stock tab has an "On order" column; index migration 0021. Limits: no search on the levels screen; no seed levels |

## Phase 8 — SaaS billing ✅
| Item | Status | Notes |
|---|---|---|
| Subscription invoices (SUB-), payments and billing events | ✅ | migration 0013 |
| Razorpay checkout + signed webhook (`/api/v1/billing/webhooks/razorpay`); manual mode with bank instructions when keys are missing | ✅ | env `RAZORPAY_*` |
| Trial expiry, grace days, then read-only (lists still browse, saves blocked), then suspension | ✅ | daily `/api/cron/billing` |
| Upgrade (prorated) / downgrade at period end, usage limits per plan | ✅ | |
| Data export: zip of CSVs (`/settings/export`) | ✅ | |
| Super Admin billing: invoices, mark paid, event log | ✅ | |
| Tenant-side "cancel plan" at period end, with undo (`billing.manage`) | ✅ | migration 0018; suspended after the end, data kept; billing cron applies it. With Razorpay, undo means renewals go by invoice |
| Manual mode: an upgrade applies when its invoice is marked paid | ✅ | shows "Upgrade to X waiting for payment" |

## Phase 9 — Security & ops ✅ (deployment pending)
| Item | Status | Notes |
|---|---|---|
| TOTP MFA with 10 single-use recovery codes; required for Super Admin and Brand Admin of real businesses | ✅ | migration 0014; secrets AES-GCM encrypted (`MFA_ENCRYPTION_KEY`) |
| Rate limits in Postgres (login 60/min per IP, POS API, documents, report export) | ✅ | 429 + Retry-After |
| Nonce CSP, X-Frame-Options SAMEORIGIN, COOP, Permissions-Policy, `x-request-id` | ✅ | |
| JSON logs with request id, optional Sentry errors, health check with DB latency | ✅ | |
| Backup + restore drill scripts (`scripts/backup.mts`, `restore-check.mts`), load-test script | ✅ | drill run: 73 tables, 7,311 rows, restored in 4.7 s |
| Security audit (`SECURITY_AUDIT.md`) | ✅ | all rows fixed (H1, M1, M2, M3, M4, L2–L8, R1) |
| Remaining audit items: M2 (outlet cost), M4 (`roles.outlet_only`, migration 0016), L2, L3, L5–L8 | ✅ | all fixed. Outlet-only staff no longer get head-office purchase prices on stock screens (`screenCatalog` in `lib/inventory.ts`); reports `isHeadOffice` uses `roles.outlet_only` |
| QR code on the MFA set-up screen (own encoder `lib/qr.ts`); in-app MFA reset by Super Admin (`/platform/users`, audited) | ✅ | migration-free for QR; reset needs reason + confirm. QR output decoded with jsQR (versions 1, 4, 8, 10, all masks) |
| Error log: `error_logs` (0018), `instrumentation.ts`, `/platform/errors` (last 20), platform System health (DB latency, errors 24h/30d) | ✅ | emails and 6+ digit numbers masked; the daily cron deletes rows older than 90 days via `prune_error_logs()` (migration 0020) |
| Production deployment | ⏳ | needs the owner's Vercel / Supabase accounts |

## Across all pages (7 Dec 2026)
- Lists show 10 rows and load the next 10 when you scroll to about 80% ("Showing 20 of 134 orders"); Retry when offline. `/stock` (one place, low, expiring) and platform customers now also scroll this way (cursor helpers `encodeCursor` / `cursorOf` in `lib/paging.ts`).
- Branded 404 inside and outside the app; strict id checks (a bad link gives 404, not an error); session ending mid-save sends you to log in with "not saved".
- Back button is a round icon beside the title; pages use the full width (max 1800 px) with small side spacing.
- Save buttons sit at the end of the form under a divider (full width on phones, right side on laptops); they never float.
- Every table scrolls inside its own box; the sidebar and the page scroll separately.
- Preview button for attached photos/PDFs and for every generated bill.

### Bugs found and fixed during Phase 7–9 integration (7 Dec 2026)
- Expense, vendor payment, outlet payment and vendor bill detail pages crashed when a photo/PDF was attached: a server page called a helper exported from a client-only file. Moved to `lib/preview-kind.ts`.
- Two forms on one page with the same field name (e.g. "reason" on Super Admin billing) shared one HTML id, so a label pointed at the wrong box. Form field ids are now unique (`useId`).
- After "Mark paid" / "Cancel invoice" the invoice left the list and took its success message with it; now a toast confirms.
- Turning on two-step login at first login jumped to the dashboard before the recovery codes were shown (cookie swap re-rendered the page). The codes now stay on screen.
- Purchase pages and the PO print page were open to any member (franchise owners could see vendor bills); now need a purchase/payments permission. One approved purchase request could auto-approve any number of POs; now only what it asked for. A manager could widen other staff's places beyond their own; now blocked.
- `npm run db:seed` hung forever in the expenses step (nested query on a one-connection pool).
- Filter bars with many dropdowns (Risk) overflowed at 768 px; dashboard tiles with a long word overflowed at 320 px.
- Area Manager dashboard still had hand-written sample figures; removed (live risk scores and wastage report cover them).

## Test results (7 Dec 2026, Phases 7–9 and follow-ups)
- `npm test` (vitest): **193 passed across 21 files**. New in this round: `qr.test.ts` 6, `billing.test.ts` 14, `lock-date.test.ts` 6, `security-audit.test.ts` 13, `i18n.test.ts` (keys and placeholders of en/hi/gu).

## Test results (6 Dec 2026, Phase 6)
- `npm test`: **72 passed**. New (`tests/sales.test.ts`): totals at menu price with GST inside; theoretical use from the active recipe; a new recipe version is used from then on; only one active version; payment split must match; POS without split goes to "Other"; the same POS bill / key never posts twice; future dates, items not on the menu and negative amounts refused; app cannot edit or delete sales or recipe lines; reversal needs a note; another business sees nothing.
- `npx playwright test`: **50 passed** (3 failed in the first full run and were fixed: the recipe and POS tests assumed a clean database on re-runs, and the "Items used over 5%" tile label was squeezed at 320 px. It is now "Used too much".) New (`e2e/phase6.spec.ts`): outlet manager enters sales (mismatch refused, then "Rest in Cash"); recipe change makes a new version; CSV import once / again / bad row; POS key → bill posted once → wrong and revoked keys refused; pages render for owner, cart operator and franchisee. Responsive check now covers Phase 5–6 pages and 15 detail pages at 11 widths, with the squeezed-text check.

## Test results (6 Dec 2026, Phase 5)
- `npm test`: **65 passed**. New (`tests/receivables.test.ts`): a reported payment settles nothing until confirmed, then the oldest invoice first; advance settles the next invoice; bounce undoes settlements; rejected cannot be posted later; no over-settling or settling from an unconfirmed payment; duplicate reference refused; app cannot delete/edit outlet money rows or write settlements; another business sees nothing; franchise owner role has no `payments.view`.
- `npx playwright test`: **45 passed** (2 failed in the full run: the Warehouse Manager has no SAMPLE figures any more, so the test was updated; the 768px layout run timed out under load and passed when run again). New (`e2e/phase5.spec.ts`): franchisee orders → owner approves (franchisee cannot) → warehouse packs & sends → outlet receives 3 of 4, 1 damaged → invoice for 2, Head Office notified → franchisee reports payment, dues unchanged → accounts confirms → invoice settled; franchisee cannot open vendor payments; Phase 5 pages render for owner, franchisee and warehouse. Phase 5 pages added to the 11-width overflow check.
- `tsc --noEmit`, `eslint`, `next build`: clean.

## Test results (6 Dec 2026, Phase 4)
- `npm test`: **57 passed**. New (`tests/payables.test.ts`): duplicate bill per financial year (case/symbols ignored, next year allowed), no over-settling of a bill or a payment, bounced cheque undoes settlements and the bill is due again, duplicate payment reference refused (allowed again after a bounce), app cannot delete or edit money rows or write settlements directly, another business sees nothing, ledger maths, reminders created once per bill/stage/day.
- `npx playwright test`: **43 passed** (41 in the full run; the 2 that failed were test issues, fixed and re-run: Purchase Manager has no SAMPLE figures any more, and a repeat run hit the duplicate-payment warning as designed). New (`e2e/phase4.spec.ts`): request → approve (buyer cannot approve own) → order → receive 6, reject 1 → bill → same bill no. refused → double-tap payment posts once → bill settled; big order needs two different approvers; every Phase 4 page renders for owner, accounts and warehouse; cron secret required and a repeat run creates nothing. All Phase 4 pages added to the 11-width overflow check.
- `tsc --noEmit`, `eslint`, `next build`: clean.

## Test results (6 Dec 2026, Phase 3)
- `npm test`: **44 passed**. New: stock cannot go negative, weighted average cost, first-expiry-first-out, idempotency key, reversal once, ledger/balances not writable by the app, lines only during creation, RLS on stock tables, stock unit lock, pagination helpers.
- `npx playwright test`: **40 passed**. New: stock in with a double tap posts once, then reverse; wastage over stock refused; outlet staff never see warehouses; outlet stock count; pagination and the highlighted row. All stock pages added to the 11-width overflow check.
- Note: pages with a loading skeleton are streamed, so a record you may not see shows "Page not found" with HTTP 200 (not 404). Nothing of the record is sent.
- `tsc --noEmit`, `eslint`, `next build`: clean.

### Bugs found and fixed during Phase 2
- Optional number fields hidden by a condition (selling price, shelf life, unit conversion) made every save fail with no visible message. Hidden fields now count as empty. Errors for any field that is off screen are shown at the top.
- After a failed save, dropdowns went back to their first value (React does not re-apply a select's default). Dropdowns now keep what the user chose.

## Test results (6 Dec 2026, Phase 2)
- `npm test`: **33 passed**. The 25 Phase 1 tests plus 8 new ones: seed has the required test data, RLS on all 13 new tables, cross-tenant outlet owner and supply warehouse blocked, app cannot delete products or vendors, gap-free numbering, price history trigger, GSTIN checksum.
- `npx playwright test`: **33 passed**. Phase 1 flows; demo login for all 9 roles with phone and desktop screenshots; Super Admin demo refused while a real business exists; one-tap role switch; franchise owner sees only their outlets and gets a 404 on another owner's outlet; add product (failed save keeps values), vendor (bad GSTIN rejected) and outlet; no horizontal overflow on all Phase 1–2 pages at all 11 widths.
- `tsc --noEmit`, `eslint`, `next build`: clean.

## Test results (6 Dec 2026, Phase 1)
- `npm test`: **25 passed**: tenant isolation (reads, writes, updates, cross-tenant FKs, no-context), no-delete,
  audit immutability and attribution, column-level privilege limits, password-reset tenant guard, RLS on every table,
  password hashing and policy, permission catalogue, plan limits.
- `npx playwright test`: **20 passed**: wrong-password error, live dashboard, invite → forced password change →
  limited access → admin reset → disable ends session, cross-tenant URL returns 404, Super Admin MRR, suspend/
  restore, tenant user blocked from Super Admin, registration, form errors keep typed values, and no horizontal
  overflow on every page at 320/360/375/390/414/768/820/1024/1280/1440/1920px.
- `tsc --noEmit`, `eslint`, `next build`: clean.

## Bugs found and fixed during Phase 1
- "Latest subscription" was ambiguous when a plan change cancelled and inserted in one transaction (same
  `created_at`), which showed MRR as ₹0. Now ordered by current-status first.
- The Plan tile overflowed by 5px at 1024px. Text values now use a smaller size and wrap.

## Upcoming phases
| Phase | Scope | Status |
|---|---|---|
| 2 | Products, categories, units and conversions, vendors, warehouses and bins, outlets, franchise owners, documents (camera upload) | ✅ |
| 3 | Inventory ledger, balances, batches/expiry, inward/outward, transfers, adjustments, counts, weighted-average costing, idempotency, offline count draft; UI redesign | ✅ |
| 4 | Purchase request → PO → GRN → bill → payment, vendor ledger, allocations, debit/credit notes, reminders, in-app notifications | ✅ |
| 5 | Franchise ordering portal, approval, dispatch, receipt, franchise invoices and payments | ✅ |
| 6 | Recipes/BOM with versions, sales entry and import, POS API, theoretical vs actual consumption | ✅ |
| 7 | Variance and fraud rules, risk dashboard and investigations, expenses, P&L, reports (Excel/CSV), printable bills, GST mode | ✅ |
| 8 | Razorpay billing, trial expiry, upgrades/downgrades, grace and suspension automation, usage limits, data export | ✅ |
| 9 | Security audit, MFA, monitoring, load tests, backups and restore drill, production deployment | ✅ built · deployment ⏳ |
