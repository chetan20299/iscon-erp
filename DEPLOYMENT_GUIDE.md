# Deployment Guide

Target: **Supabase** (managed Postgres, Mumbai) + **Vercel** (Next.js, Mumbai functions).
Costs and free-tier limits: [ARCHITECTURE.md §11](ARCHITECTURE.md#11-hosting-free-tiers-and-costs).
Free tiers are fine for a demo, **not for production**: no backups, Supabase pauses when idle, and Vercel Hobby
is non-commercial only.

## 1. Database (Supabase)

1. Create a project in region **ap-south-1 (Mumbai)**. Save the database password.
2. **Disable the Data API** (Project Settings → Data API). The app never uses it. Migration `0003` also revokes
   `anon`/`authenticated` access as a second layer.
3. Copy two connection strings from *Connect*:
   - **Session pooler** (port 5432, works over IPv4) for migrations, as `postgres.<project-ref>`.
   - **Transaction pooler** (port 6543) for the app.
4. Pick strong random passwords for the two app roles (for example `openssl rand -base64 24`, URL-encoded).
5. Run migrations from your machine or CI:
   ```bash
   cd web
   DATABASE_URL_OWNER='postgres://postgres.<ref>:<db-pw>@aws-0-ap-south-1.pooler.supabase.com:5432/postgres' \
   DATABASE_URL_APP='postgres://erp_app:<app-pw>@x/x' \
   DATABASE_URL_PLATFORM='postgres://erp_platform:<platform-pw>@x/x' \
   node scripts/migrate.mts
   ```
   This applies all migrations up to `0019` (0016 outlet-only roles, 0017 lock date and expense categories, 0018 plan cancellation and `error_logs`, 0019 outlet reorder levels).
   (Only the passwords in the APP/PLATFORM URLs are used here; they become the roles' login passwords.)
6. Create your Super Admin: `DATABASE_URL_OWNER=… node scripts/create-platform-admin.mts you@company.com "Your Name"`.
   **Never run `db:seed` against production.**

## 2. App (Vercel)

1. Import the repository. Root directory: `web`. Framework: Next.js.
2. Region is pinned to **Mumbai (bom1)** in `vercel.json`. Every push to `main` deploys to production; other branches get preview URLs.
3. Environment variables (Production):
   ```
   DATABASE_URL_APP      = postgres://erp_app.<ref>:<app-pw>@aws-0-ap-south-1.pooler.supabase.com:6543/postgres
   DATABASE_URL_PLATFORM = postgres://erp_platform.<ref>:<platform-pw>@aws-0-ap-south-1.pooler.supabase.com:6543/postgres
   DB_PREPARE            = false
   DB_POOL_MAX           = 2
   MFA_ENCRYPTION_KEY    = <openssl rand -hex 32>   # keep in a secret store; losing it means everyone sets up MFA again
   CRON_SECRET           = <16+ random characters>
   RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET / RAZORPAY_WEBHOOK_SECRET   # optional: without them billing runs in manual (bank transfer) mode
   BILLING_GRACE_DAYS    = 7          # optional
   BILLING_PAYMENT_INSTRUCTIONS = ... # optional, shown in manual mode
   SENTRY_DSN            = ...        # optional, error events only
   ```
   Supabase's pooler needs the `<role>.<project-ref>` username form. **Do not** put `DATABASE_URL_OWNER` in Vercel.
4. `instrumentation.ts` is active in production and stores unhandled server errors in `error_logs`. Deploy, then open `/api/v1/health`. It should return `"db":"ok"`.
5. Add your domain. HTTPS is automatic, which the PWA install requires.

## 3. Every release

1. `npm run typecheck && npm run lint && npm test` (CI against a throwaway Postgres).
2. Apply new migrations **before** deploying code that needs them. Migrations must be backward compatible with
   the running version: add columns before using them, and remove them in a later release.
3. Deploy. Smoke-test login and `/api/v1/health`.

## Production checklist

- [ ] Supabase **Pro** (daily backups, no pausing). **PITR** once real transactions are recorded.
- [ ] Vercel **Pro** (commercial use, per-minute cron for reminders).
- [ ] Data API disabled. Migration 0003 applied. Only `erp_app`/`erp_platform` credentials in Vercel.
- [ ] Strong unique role passwords; rotate by changing the URL and re-running `migrate.mts`.
- [ ] Super Admin accounts created by script, first-login password change done.
- [ ] Run migrations 0020 (error-log retention) and 0021 (order-line indexes) before deploying: the cron route calls `prune_error_logs()`. The daily `/api/cron/reminders` job then removes `error_logs` rows older than 90 days and reports `errorLogsPruned`.
- [ ] Uptime monitor on `/api/v1/health`. Error monitoring (e.g. Sentry) connected (Phase 9).
- [ ] Restore drill: restore a backup into a new project and log in. **An untested backup does not count.**
  `node --env-file=.env.local scripts/backup.mts --out backups` (direct connection in `BACKUP_DATABASE_URL`, not the pooler; `PG_DOCKER=<container>` if pg_dump is not installed), then `node --env-file=.env.local scripts/restore-check.mts backups/erp-….dump`. It restores into a scratch database, compares every table's row count and the latest migration, and exits 1 on any difference. Monthly and after big migrations.
- [ ] Load test against a staging `next start`, never production: `node scripts/loadtest.mts --url http://localhost:3000 --duration 30 --concurrency 10`.
- [ ] Razorpay webhook URL set to `https://<domain>/api/v1/billing/webhooks/razorpay`. `vercel.json` also schedules `/api/cron/billing` and `/api/cron/risk` daily. The billing cron also applies plan cancellations at period end.
- [x] MFA for Super Admin and Brand Admin accounts (Phase 9). Set `MFA_ENCRYPTION_KEY` first. A lost phone + lost recovery codes is reset by a Super Admin in Platform → Users (MFA reset).
- [ ] Self-service password reset by email/SMS. **Pending.** Today a Brand Admin resets a staff member's password from Staff → person → Reset password. That covers users who belong only to that business. Super Admin passwords are reset by a database operator.
- [ ] `CRON_SECRET` set in Vercel (≥ 16 random characters). `vercel.json` schedules `/api/cron/reminders` daily at 02:30 UTC (08:00 IST). Check one run in the Vercel cron log.
- [ ] `DEMO_MODE` is **not** set (or `false`) on the production deployment. Never run `db:seed` against production.
- [ ] Privacy policy and terms (DPDP Act 2023: personal data of staff and franchisees).

## Moving off Supabase/Vercel later

The app is plain Node + plain PostgreSQL. Any Postgres 15+ (RDS, Neon, a VPS) works: run the migrations, point the
three URLs at it. Any Node host runs `next build && next start`. No code changes are needed.
