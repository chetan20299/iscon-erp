# API Documentation

Two interfaces:

1. **Server Actions** for the web app's own forms (internal; called by the UI, not a public contract).
2. **REST `/api/v1`** for external clients (POS, integrations, monitoring). Planned endpoints are marked.

## Conventions (REST)

- JSON in and out. Times in ISO-8601 UTC. Money as decimal strings in INR (`"1499.00"`).
- Errors: `{ "error": "code" }` today. From Phase 3 it becomes `{ "error": { "code", "message", "fields"? } }`.
- Auth today: the session cookie `erp_session` (browser). **Planned (Phase 6):** tenant API keys,
  `Authorization: Bearer <key>`, stored hashed, with scopes and per-key rate limits.
- **Planned (Phase 3):** every stock/money mutation requires an `Idempotency-Key` header. Repeating a request with the same key
  returns the first result and never applies twice.
- Lists: cursor pagination `?cursor=&limit=` (planned).

## Endpoints available now

### `GET /api/v1/health`
Public. For uptime monitors.
```json
200 { "status": "ok", "db": "ok", "dbLatencyMs": 3, "time": "2026-12-06T07:21:22.301Z" }
200 { "status": "degraded", ... }   // database slower than 1 s
503 { "status": "error", "db": "unreachable" }   // or slower than 5 s
```
Every response carries an `x-request-id` header (also in the server logs).

### `GET /api/v1/me`
Session required.
```json
200 {
  "user": { "id": "…", "email": "owner@iscon.local", "fullName": "Rakesh Patel", "isPlatformAdmin": false },
  "tenant": { "id": "…", "name": "Iscon Foods Pvt Ltd", "status": "active" },
  "role": { "name": "Brand Admin", "code": "brand_admin" },
  "permissions": ["dashboard.view", "users.view", "…"],
  "subscription": { "plan": "professional", "status": "active" }
}
401 { "error": "unauthenticated" }
```

### `GET /api/v1/documents/{id}`
Session required. Returns the file inline with `Content-Type` set from the checked file type, `X-Content-Type-Options: nosniff` and `Cache-Control: private, no-store`.
Access rules:
- RLS restricts the file to the user's own business.
- The user needs view permission for the record the file belongs to: vendor `vendors.view`, product `products.view`, warehouse `inventory.move`, outlet `outlets.view`, business `settings.manage`.
- Outlet files also need that outlet to be in the user's scope.
- Outlet payment proof (`franchise_payment`): `orders.place` or `payments.record`, and the payment's outlet in scope.

Responses: `401` when not logged in, `403` when the account is inactive, the business is suspended or a password change is due, `429` above 120 a minute per user, and `404` for anything not found or not allowed (it does not reveal whether the file exists).

### `GET /api/v1/reports/{name}?format=csv|xlsx&…filters`
Logged-in export of a report (names in `src/lib/reports.ts`, e.g. `sales-daily`, `gst-summary`, `vendor-ageing`). Needs `reports.export` plus the report's own permission. Max 50,000 rows. `429` above 30 exports a minute per person.

### `POST /api/v1/billing/webhooks/razorpay`
Public; checks the `X-Razorpay-Signature` HMAC with `RAZORPAY_WEBHOOK_SECRET`. Each event is stored once, so retries are safe.

### `GET /api/cron/billing`, `GET /api/cron/risk`
Daily jobs, same `CRON_SECRET` rule as reminders: trial/grace/read-only/suspension, invoices and plan cancellations at period end; risk checks and outlet scores.

### Printable documents: `/print/{type}/{id}`
Pages (not JSON) for: `franchise-invoice`, `outlet-payment`, `vendor-payment`, `vendor-note`, `purchase-order`, `vendor-bill`, `outlet-order`, `sale`. Same permissions as the screen page. `?embed=1` is the preview popup. Save as PDF from the browser print.

Printed GST bills and invoices are always in English.

List pages also accept `?after=<id>` (the next 10 rows when JavaScript is off).

### `GET /api/cron/reminders`
For the scheduler (Vercel Cron, daily 08:00 IST). Header `Authorization: Bearer <CRON_SECRET>` (compared in constant time; refused when the secret is unset or shorter than 16 characters). Runs `generate_payment_reminders(<today in India>)` for all businesses.
Responses: `200 {"status":"ok","date":"2026-12-06","created":2}`, `401` wrong/missing secret, `500` on database error (logged). Safe to call again: `created` is then 0.

### `POST /api/v1/sales` (POS)
For a POS that sends each bill. Header `Authorization: Bearer isk_xxxxxxxx_…`. Make the key in **Settings → POS connections**; it is shown once. Needs the Enterprise plan (`api_access`). The key stops working when it is revoked, when the person who made it leaves the business, or when the business is suspended.
```json
{ "outlet": "OUT-001", "date": "2026-12-06", "bill": "B-1042",
  "items": [{ "sku": "FG-0001", "qty": 2, "rate": 40 }],
  "discount": 0, "payments": { "cash": 0, "upi": 80, "card": 0, "other": 0 }, "notes": "" }
```
- `outlet` is the outlet code. It must be in the key's allowed outlets. `sku` must be a sellable, active item. `rate` is optional; the menu price is used when it is missing.
- `payments` is optional. Without it, the whole amount is recorded as "Other / not split". With it, the amounts must add up to sales after discount.
- The same `bill` for the same outlet is posted once. Sending it again returns `200` with `"duplicate": true`, so retries are safe.

Responses:
- `201 {"id","number":"SAL-00071","duplicate":false,"noRecipe":[]}` when the bill is new.
- `200` with `duplicate: true` when the bill is already posted.
- `401` bad or revoked key.
- `403` when the plan has no POS access or the outlet is not allowed.
- `422 {"error": "…"}` for a validation problem (nothing saved).
- `500` on an unexpected error (logged).

Rate limit: 120 calls a minute per key and 600 a minute per IP (`429` with `Retry-After`). Past dates on or before the business lock date are refused with `422 date_locked`.

## Server Actions (internal)

All of them validate input with Zod and re-check the session and permission on the server. Each runs in one
transaction. They return `{ ok?, error?, fieldErrors?, values?, data? }` or redirect.

Stock actions take `key` (a UUID made when the form opens: the same key never posts twice), `location`
(`warehouse:<id>` or `outlet:<id>`, must be one of the user's places) and `lines` (JSON, max 200:
`productId`, `qty`, `unitId`, optional `unitCost`, `batchNo`, `expiry`). On success they redirect to
`/stock/movements/{id}?posted=1`.

Action messages are English. `runAction` translates them for Hindi/Gujarati users by exact match or `err.` / `ok.` template keys.

List pages accept `?page=N` (25 per page). The audit trail uses `?before=<id>`. `/stock` and platform customers load more on scroll with a cursor (`encodeCursor` / `cursorOf` in `lib/paging.ts`).

| Action | File | Permission | Effect |
|---|---|---|---|
| `loginAction` | actions/auth.ts | public | throttled login, creates session |
| `registerAction` | actions/auth.ts | public (5/IP/hour) | tenant + brand + 8 roles + admin + 14-day trial |
| `selectTenantAction` | actions/auth.ts | active membership | switch business |
| `changePasswordAction` | actions/auth.ts | signed in | verifies current password, revokes other sessions |
| `logoutAction`, `logoutAllDevicesAction` | actions/auth.ts | signed in | revoke session(s) |
| `inviteUserAction` | actions/team.ts | `users.manage` | plan user limit, no privilege escalation, one-time temp password |
| `updateMemberRoleAction` | actions/team.ts | `users.manage` | not self, keeps ≥1 Brand Admin |
| `setMemberStatusAction` | actions/team.ts | `users.manage` | disable ends that user's sessions for this tenant |
| `resetMemberPasswordAction` | actions/team.ts | `users.manage` | one-time temp password; refused for users shared with another business |
| `saveRoleAction` | actions/team.ts | `roles.manage` | create/edit; Brand Admin locked |
| `updateProfileAction` | actions/team.ts | signed in | name, phone, language (en/hi/gu; also set from the login page picker via the `lang` cookie) |
| `setTenantStatusAction` | actions/platform.ts | Super Admin | suspend (reason required, sessions end) / activate |
| `changeTenantPlanAction` | actions/platform.ts | Super Admin | close current subscription, open new one atomically |
| `savePlanAction` | actions/platform.ts | Super Admin | create/edit plan, limits, features |
| `saveBrandAction` | actions/master.ts | `settings.manage` | 2nd brand needs `multi_brand` feature + `max_brands` |
| `saveCategoryAction`, `saveUnitAction` | actions/master.ts | `products.manage` | |
| `saveProductAction` | actions/master.ts | `products.manage` | auto SKU (`RM-0001`…), unit conversions |
| `saveVendorAction` | actions/master.ts | `vendors.manage` + plan `vendors` | GSTIN checksum, PAN↔GSTIN, auto code `VEN-0001` |
| `saveVendorProductAction` | actions/master.ts | `vendors.manage` | price per unit; one preferred vendor per product; history kept |
| `saveWarehouseAction`, `saveBinAction` | actions/master.ts | `warehouses.manage` | `max_warehouses` |
| `saveOutletAction` | actions/master.ts | `outlets.manage` | `max_outlets`; owner must be a member of this business |
| `saveMemberScopeAction` | actions/master.ts | `users.manage` | outlets/warehouses a staff member works at; not self |
| `uploadDocumentAction` | actions/master.ts | manage permission of the record | photo/PDF ≤ 4 MB, type checked from bytes |
| `stockInAction` | actions/inventory.ts | `inventory.move` | stock in or (with `opening=on`) opening stock; cost per entered unit; batch + expiry for tracked items |
| `stockOutAction` | actions/inventory.ts | `inventory.move` (used) / `inventory.wastage` or `inventory.adjust` (wastage) | reason required, "Other" needs a note; refused when stock is short |
| `transferAction` | actions/inventory.ts | `inventory.move` | out of one place (earliest expiry first), same batch and cost into the other, one step |
| `adjustAction` | actions/inventory.ts | `inventory.adjust` | add or remove with reason + note |
| `countAction` | actions/inventory.ts | `inventory.count` | blind count; posts the difference; refused if stock changed during the post |
| `reverseMovementAction` | actions/inventory.ts | `inventory.adjust` | posts the opposite of every line; once per entry; not for reversals |
| `createRequestAction` | actions/purchasing.ts | `purchase.request` | PR for one of the user's warehouses |
| `decideRequestAction` | actions/purchasing.ts | `purchase.approve` (approve/reject, not own) / requester (cancel) | reject needs a note |
| `createOrderAction` | actions/purchasing.ts | `purchase.request` or `purchase.approve` | active vendor; totals and GST type from the server; 2 approvals above the limit; from an approved request = level 1 done |
| `decideOrderAction` | actions/purchasing.ts | `purchase.approve` | not the creator, not twice by one person |
| `orderStatusAction` | actions/purchasing.ts | `purchase.request` / `purchase.approve` | `op`: send, confirm (vendor ref), cancel (closes the open qty; received stock stays) |
| `receiveAction` | actions/purchasing.ts | `purchase.receive` | GRN + `grn` stock entry for accepted qty; over-delivery refused; order becomes partly_received / received |
| `createBillAction` | actions/purchasing.ts | `payments.record` or `purchase.approve` | duplicate bill refused; optional photo/PDF |
| `billStatusAction` | actions/purchasing.ts | `payments.record` or `purchase.approve` | dispute / resolve / cancel (note required; cancel only when nothing is settled) |
| `savePurchaseSettingsAction` | actions/purchasing.ts | `settings.manage` | limits and reminder days |
| `recordPaymentAction` | actions/payments.ts | `payments.record` | `allocations` JSON; same vendor+amount+date returns `data.duplicate` until `confirmDuplicate=on`; above the limit waits for approval unless the user has `payments.approve`; proof upload |
| `decidePaymentAction` | actions/payments.ts | `payments.approve` | not the recorder; approving posts the planned settlements |
| `paymentStatusAction` | actions/payments.ts | `payments.approve` or `payments.record` | bounced / reversed with a note |
| `allocateAction`, `reverseAllocationAction` | actions/payments.ts | `payments.record` | settle a payment/note against bills; undo one settlement |
| `createNoteAction` | actions/payments.ts | `payments.record` or `purchase.approve` | debit/credit note; return lines post a `purchase_return` stock entry; optional bill settles automatically |
| `placeOrderAction` | actions/franchise.ts | `orders.place` | one of the user's outlets; prices from the price list on the server; auto-approved below the setting if no credit problem |
| `decideOrderAction` | actions/franchise.ts | `orders.approve` (not the creator) | `lines` [{lineId, qty}] may lower quantities; credit problem needs `override=on` + note; reject needs a note |
| `cancelOrderAction` | actions/franchise.ts | creator or `orders.approve` | before dispatch only |
| `dispatchOrderAction` | actions/franchise.ts | `orders.dispatch` at the supplying warehouse | `key`, `lines` [{lineId, qty}], `vehicleNo`; posts DSP- stock out (FEFO) |
| `receiveOrderAction` | actions/franchise.ts | `orders.receive` at the outlet, or `orders.approve` | `key`, `lines` [{lineId, received, damaged, remark}]; posts RCV- stock in, makes the FI- invoice, applies advances, notifies on short/damaged |
| `recordDuesPaymentAction` | actions/franchise.ts | `orders.place` (pending) or `payments.record` (posted) | `key`, outlet, amount, method, reference (required unless cash), date, proof |
| `decideDuesPaymentAction` | actions/franchise.ts | `payments.record`; bounced also needs `payments.approve` | posted / rejected / bounced; note required unless posted |
| `saveRecipeAction` | actions/sales.ts | `recipes.manage` + plan `recipes` | yield, lines [{productId, qty, unitId, wastage}]; retires the active version and saves version + 1 |
| `recordSalesAction` | actions/sales.ts | `sales.record` at the outlet | `key`, outlet, date (≤ today, ≤ 90 days back), qty per item at menu price, discount, cash/UPI/card/other must equal sales after discount |
| `reverseSalesAction` | actions/sales.ts | own entry on the same day, otherwise `inventory.adjust` | note required; nothing is deleted |
| `importSalesAction` | actions/sales.ts | `sales.import` | CSV `date,outlet,item,qty[,rate][,bill]`, max 2 MB / 5000 rows; any bad row → nothing imported; a file imported again adds nothing |
| `createApiKeyAction`, `revokeApiKeyAction` | actions/sales.ts | `settings.manage` + plan `api_access` | key returned once in `data.key`; only its hash is kept |
| `cancelPlanAction`, `undoCancelAction` | actions/billing.ts | `billing.manage` | cancel the plan at period end, or undo before then; after the end the business is suspended and data kept; written to `billing_events` and the audit log |
| `resetUserMfaAction` | actions/platform.ts | Super Admin | reason + confirmation; MFA off, recovery codes revoked, sessions ended; not for yourself; audited `auth.mfa_reset_by_admin` |
| `saveCategoryAction` | actions/expenses.ts | head office with `expenses.approve` or `settings.manage` | add, rename or turn off an expense category (Categories tab); never deleted |
| `attachExpenseBillAction` | actions/expenses.ts | maker with `expenses.record`, or an approver | attach a bill after saving; once only |
| `saveLockDateAction` | actions/business.ts | `settings.manage` | lock date, not in the future; money and stock entries on or before it fail with "This date is locked; ask head office." |
| `saveOutletReorderAction` | actions/reorder.ts | `inventory.reorder` | reorder level and quantity per product for one outlet (`/outlets/[id]/reorder`) |
| `markNotificationsReadAction` | actions/payments.ts | signed in | marks the user's visible notifications read |
| `demoLoginAction` | actions/demo.ts | public, only when `DEMO_MODE=true` | listed demo accounts only; refused if the account touches a non-demo business |

## Planned REST resources

| Phase | Endpoints |
|---|---|
| 2 | `GET/POST /products`, `/vendors`, `/outlets`, `/warehouses`, `/units` |
| 3 | `GET /stock`, `POST /stock/movements`, `POST /stock/transfers`, `POST /stock/counts` |
| 4 | `/purchase-requests`, `/purchase-orders`, `/grns`, `/purchase-invoices`, `/vendor-payments` |
| 5 | `/franchise-orders` (+ `/approve`, `/dispatch`, `/receive`), `/franchisee-payments` |
| 6 | `POST /sales` (batch, deduped by `external_ref`), `POST /sales/import`, `/recipes` |
| 7 | `GET /reports/{name}?from&to&outlet_id&warehouse_id&vendor_id&product_id&format=csv\|xlsx\|pdf`, `/risk-alerts` |
| 8 | `POST /billing/webhooks/razorpay` (signature-verified) |
