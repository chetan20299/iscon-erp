# Security audit (Phase 9)

Date: 2026-12-07. Scope: every server action (`src/app/actions/*.ts`), every route handler (`src/app/api/**`, `src/app/(tenant)/settings/export`, `src/app/icons`), id-taking pages under `(tenant)`, `platform/**`, `profile/**`, and the `src/lib` helpers they call.

Checked for: missing permission, scope and tenant checks, IDOR, open redirects, input validation, unsafe SQL, header injection, secret leaks, privilege escalation, and idempotency of money posting.

Several modules were still being built by other agents during the audit (purchasing, franchise, sales, expenses, risk, reports, billing). Phase 9 fixed only what lies outside those files. Everything else is listed for the owning agent or the lead.

## Fixed in Phase 9

| # | Severity | Where | Issue | Fix |
|---|---|---|---|---|
| F1 | High | `actions/team.ts` (`resetMemberPasswordAction`, `updateMemberRoleAction`, `setMemberStatusAction`) | Account takeover. Anyone with `users.manage` could reset the password of any colleague who was not a Brand Admin, including someone holding more permissions, and was then shown the temporary password. They could also disable or re-role such people. | New `assertCanManageMember`: unless the actor is the Brand Admin, the target's role permissions must be a subset of the actor's. Password resets are limited to 10 per hour per admin. |
| F2 | Low | `actions/payments.ts:165,179` | The `back` redirect regex `^\/[a-z0-9/-]+$` accepted `//host`, an open redirect. | Changed to `^\/(?!\/)[a-z0-9/-]*$`. |
| F3 | Low | `api/v1/documents/[id]` | Used `getTenantContext` only, so it skipped the inactive-membership, suspended-business and must-change-password checks. | Those checks were added (403). Also a rate limit of 120 downloads per minute per user (429). |
| F4 | Medium | Login | No second factor. Login rate limits covered failures per email and IP only. | TOTP MFA with recovery codes; see below. Added 60 attempts per minute per IP on login, and 5 tries per 15 minutes on change-password, so a stolen session cannot be used to guess the current password. |
| F5 | Medium | POS API `POST /api/v1/sales` | No rate limit. | 600 calls per minute per IP before the key lookup, which stops key guessing. 120 calls per minute per key. Both return 429 with `Retry-After`. |
| F6 | Medium | Headers | CSP allowed `'unsafe-inline'` scripts. | Per-request nonce plus `'strict-dynamic'` CSP in `proxy.ts`; see the headers section below. |

## Open: for the owning agent or the lead

| # | Severity | Where | Issue | Suggested fix |
|---|---|---|---|---|
| H1 | **High** | `(tenant)/purchases/page.tsx:138`, `purchases/orders/[id]`, `purchases/receipts/[id]`, `purchases/requests/[id]` | `requireTenant(undefined, 'purchases')` checks the plan feature but no permission. Any member, including a franchise owner or cart operator, can open `/purchases?tab=bills` and see total payables, overdue amounts and every vendor bill. PO pages show rates. This breaks the rule that head-office data stays with head office. I confirmed this in the code. | Require any one of `purchase.request`, `purchase.approve`, `purchase.receive` or `payments.view`. Show the bills tab and the payable/overdue tiles only with `payments.view`. Add a warehouse-scope filter on detail pages. |
| M1 | Medium | `actions/purchasing.ts` `createOrderAction` | One approved request can be reused for any number of POs: the lookup accepts `status IN ('approved','ordered')`. Lines, vendor and warehouse are not compared with the request. POs at or under `po_second_approval_above` are created already approved. | Accept only `status='approved'` and claim the request atomically (`UPDATE … WHERE status='approved' RETURNING`). If the PO lines differ from the request, set the PO to `pending_approval`. |
| M2 | Medium | `stock/movements/[id]/page.tsx`, `products/[id]/page.tsx`, `actions/franchise.ts` `receiveOrderAction` | Head-office purchase cost can be seen from outlet roles in three places: the warehouse-side `unit_cost` on dispatch movement lines, `purchase_price` on the read-only product form, and outlet receipts valued at warehouse cost. | Filter movement lines to the user's locations. Hide purchase price from outlet-only roles. Value outlet receipts at the franchise invoice rate. **Fixed (date 7 Dec 2026).** Movement lines filtered to the user's locations; purchase price hidden from outlet-only roles (product form and list); outlet receipts valued at the franchise rate (ex-GST, per stock unit). |
| M3 | Medium | `actions/master.ts` `saveMemberScopeAction` (~424) | Anyone with `users.manage` can set any member's outlet and warehouse lists, and an empty list means "all". A scoped manager can therefore widen someone's access beyond their own, or add another franchisee's outlet to a franchise owner. I confirmed this in the code. | For non-admins: every id must be inside the actor's own scope; an empty list is allowed only if the actor is unscoped; and the target must pass the same subset rule as F1 (`assertCanManageMember`). |
| M4 | Medium | `lib/inventory.ts` `myLocations`, `lib/scope.ts` | Outlet-only behaviour is keyed on the system role codes. A custom role with empty scope lists gets every warehouse, so a custom "franchise staff" role with `inventory.move` can post at any warehouse. | Add an outlet-only flag to roles, or treat empty lists as "none" for non-head-office roles. **Fixed (date 7 Dec 2026).** Migration 0016 adds `roles.outlet_only` (set for the three franchise/outlet system roles, backfilled for custom roles without head-office permissions, editable on custom roles). `warehouseScope` returns FALSE for outlet-only roles; outlet-only people cannot create or assign non-outlet-only roles. |
| L2 | Low | `actions/sales.ts` `createApiKeyAction` | An empty outlet list makes a key valid for every outlet, even when its creator is scoped. | A scoped creator must pick a non-empty subset of their own outlets. **Fixed (date 7 Dec 2026).** Scoped creators must pick a non-empty subset of their outlets. |
| L3 | Low | `actions/franchise.ts` `gate()` | Calls `requireTenant()` without `'franchise_ordering'`, so a lower plan can call the actions directly. | Pass the feature. **Fixed (date 7 Dec 2026).** `gate()` passes `franchise_ordering`. |
| L5 | Low | `actions/master.ts` `uploadDocumentAction` | The bound `entityType` and `entityId` are not validated. An unknown type skips the permission check; today it fails later only by luck. | Validate with `z.enum(Object.keys(ENTITY_TABLE))` and `z.uuid()`. **Fixed (date 7 Dec 2026).** `entityType` (enum of ENTITY_TABLE keys) and `entityId` (uuid) validated before the permission check. |
| L6 | Low | Purchasing `decideRequestAction`, `decideOrderAction`, `orderStatusAction`; `saveOutletAction`, `saveWarehouseAction`, `saveBinAction`; expenses `stopRecurringAction`; documents for `goods_receipt`/`warehouse` | No warehouse or outlet scope check. Any `purchase.request` holder can cancel any PO. | Add scope checks like the franchise actions have. **Fixed (date 7 Dec 2026).** Scope checks added (new `warehouseVisible` in `lib/scope.ts`); bin update also bound to its warehouse; uploads check warehouse, GRN and outlet scope. |
| L7 | Low | Idempotency lookups in franchise, purchasing and `postSale` | The lookup by key runs before the scope check, so reusing someone else's key reveals their record id. The detail pages re-check scope. | Do the scope check first, or include `created_by` in the lookup. **Fixed (date 7 Dec 2026).** Lookups include `created_by` / `requested_by` (franchise, purchasing, `postSale`, `createMovement`). |
| L8 | Low | `orders/[id]/page.tsx:23` | No permission check, only outlet scope. A cart operator sees order rates. | Require `orders.place`, `orders.approve` or `orders.dispatch`. **Fixed (date 7 Dec 2026).** Page requires `orders.place`, `orders.approve`, `orders.dispatch` or `orders.receive` (receive happens on this page). |
| R1 | Low | `api/v1/reports/[name]` (reports agent) | Export has no rate limit. | `const slow = await limited(\`export:${ctx.userId}\`, 30, 60); if (slow) return slow;` using `@/lib/ratelimit`. |
| ? | Check | `actions/inventory.ts` `reverseMovementAction` | It may reverse dispatch, GRN and order-receipt movements, which would leave orders, invoices and POs inconsistent with stock. I did not confirm whether a database guard stops this. | Restrict reversal to manual movement types. **Fixed (date 7 Dec 2026).** Only manual movement types (`MANUAL_MOVEMENTS`) can be reversed; the page hides the form for the rest. |

## Looked clean

- `actions/auth.ts`: constant-time unknown-email handling; fixed redirect targets; `select-tenant` re-checks membership.
- `actions/demo.ts`: off unless `DEMO_MODE`; email allowlist; demo businesses only.
- `actions/platform.ts`: `requirePlatformAdmin` before every `withPlatform`; Zod validation.
- `actions/team.ts` invite and role editing: you cannot grant permissions you lack, edit your own role, or edit a Brand Admin.
- `actions/franchise.ts`, `actions/sales.ts`, `actions/inventory.ts`, `actions/payments.ts`: permission, scope and idempotency keys present (apart from the items above).
- `api/cron/*`: constant-time secret comparison; fails closed when the secret is not set.
- `api/v1/health` and `api/v1/me`: nothing sensitive.
- `api/v1/sales`: key-hash lookup, tenant-filtered platform queries, Zod, idempotent on bill number.
- `icons/[size]`: size allowlist.
- `settings/export`: Brand Admin only, once per 10 minutes, audited; skips secret columns and tables.
- `platform/**` and `profile/**`: no gaps found.
- SQL: no `tx.unsafe` with input. Identifier helpers receive only server constants.
- Uploads: bytes are sniffed (JPG, PNG, WebP, PDF only), size-limited and name-sanitised. Served with `nosniff` and `no-store`.

## What Phase 9 added

**MFA (TOTP, RFC 6238).**
- Uses `node:crypto` only. The secret is encrypted at rest with AES-256-GCM under `MFA_ENCRYPTION_KEY`.
- ±1 step of clock drift is accepted. `last_step` blocks replay of a code.
- 10 recovery codes (80-bit, stored as SHA-256), each usable once.
- Login step 2: the session row carries `mfa_pending`, and `getSession()` returns null until the code is verified. The pending session expires after 10 minutes. On success the session token is rotated.
- Lockout: 10 code attempts per 15 minutes and 30 per day per user, plus 50 per 15 minutes per IP.
- Required for the Super Admin once any real (non-demo) business exists, and for Brand Admins of real businesses unless a Brand Admin switches it off in Settings → Login security.
- Turning MFA off, or making new recovery codes, requires a current code. A user who must use MFA cannot turn it off.

**Rate limits.** Postgres fixed-window counters (`rate_limits`, one row per key). Used on:
- login and MFA codes
- change password and admin password reset
- the POS API
- document downloads

Routes answer 429 with `Retry-After`; forms show a plain message with the wait time.

**Headers.**
- Pages get a CSP with `script-src 'self' 'nonce-…' 'strict-dynamic'`. `style-src` keeps `'unsafe-inline'` because React `style=""` attributes cannot carry a nonce.
- `frame-ancestors 'self'`, `frame-src 'self'` and `object-src 'self'` allow the same-origin document and print previews.
- `worker-src 'self'` keeps the PWA service worker working.
- `form-action 'self'` plus Razorpay, for the checkout redirect.
- The root layout calls `connection()` so every page renders per request with the nonce.
- `next.config.ts` sets X-Frame-Options SAMEORIGIN, nosniff, HSTS (2 years), Referrer-Policy, Permissions-Policy and COOP.

**Monitoring.**
- `lib/log.ts` writes JSON lines carrying the request id from `proxy.ts`, which also comes back to the client as the `x-request-id` header.
- `logError` also posts to Sentry's envelope endpoint when `SENTRY_DSN` is set.
- Unhandled server errors are stored in `error_logs` (migration 0018) by `instrumentation.ts`. The table has no tenant id. `erp_app` can only INSERT and `erp_platform` can only SELECT. Emails and numbers of 6 or more digits are masked before saving. Super Admin sees the last 20 at `/platform/errors`. The daily cron removes rows older than 90 days through `prune_error_logs()` (migration 0020), which can touch only this table.
- `/api/v1/health` reports `dbLatencyMs`. It returns `degraded` above 1 s and 503 when the database does not answer within 5 s.

## Closed since Phase 9

- Outlet-only staff no longer receive head-office purchase prices on stock screens (`screenCatalog` in `lib/inventory.ts`). This closes the open point about stock entry forms prefilling unit cost from the purchase price. The reports `isHeadOffice` check now uses `roles.outlet_only`.

## Known limits (accepted for now)

- Turning on "Brand Admins must use two-step login" (or adding a Brand Admin) takes effect at each person's next login. Existing sessions are not cut, and sessions last at most 7 days.
- A user who loses both the phone and the recovery codes is reset in the app: a Super Admin opens Platform → Users and uses MFA reset (reason and confirmation required, not for your own account). MFA is turned off, recovery codes are revoked, the user's sessions end, and the action is audited as `auth.mfa_reset_by_admin`. Check identity out of band first.
- The CSP still allows inline styles.
- Rate-limit rows are never deleted (the app has no DELETE); there is one row per IP, user or key. If the table ever grows large, prune it with the owner role.
