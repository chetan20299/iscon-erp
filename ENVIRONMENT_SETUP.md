# Environment Setup (local development)

## Prerequisites
- Node.js 22.18+ (scripts run TypeScript directly via Node's type stripping)
- Docker Desktop (for local PostgreSQL 17)
- Microsoft Edge or Google Chrome (browser tests use the installed browser)

## First run

```bash
# 1. Database (from the project root)
docker compose up -d                 # Postgres on localhost:54329

# 2. App
cd web
npm install
cp .env.example .env.local           # local values already work with docker-compose
npm run db:migrate                   # creates roles, tables, policies, default plans
npm run db:seed                      # demo data (dev only)
npm run dev                          # http://localhost:3000
```

## Demo accounts (password for all: `Demo@12345`)

| Email | What you see |
|---|---|
| admin@platform.local | Super Admin: all businesses, plans, MRR |
| owner@iscon.local | Brand Admin of Iscon Panipuri (Professional plan, 10 staff) |
| area@, warehouse@, purchase@, accounts@iscon.local | managers |
| franchise1@, franchise2@, outlet1@iscon.local | franchise owner / outlet manager (simple home) |
| cart1@, cart2@iscon.local | cart operators |
| owner@chai.local | a second, separate business (for isolation checks) |

**Demo mode:** with `DEMO_MODE=true` in `.env.local`, the login page has a "Try the demo" panel. Tap any of the 10 roles to log in with no password, and switch roles from the bar at the top of every screen. Figures for modules not built yet appear only in a box marked SAMPLE DATA.

Seeded Iscon data: 3 warehouses (WH-01 to WH-03, with bins), 5 outlets (franchise1 owns 3, franchise2 owns 2), 5 Gujarat vendors with valid GSTINs, 20 raw materials and packaging items, 10 menu items, and vendor prices. Seeded stock: opening stock at WH-01 (3× reorder level; Onion, Tissue napkins and Jaggery deliberately low; Curd and Mint leaves expire in 2 days) and at every outlet, one transfer WH-01 → CG Road Cart, wastage at Manek Chowk Cart and a stock count at CG Road Cart. Scopes: the area manager covers outlets 1–3, the warehouse manager WH-01, outlet1 and cart1 the CG Road Cart, and cart2 the Satellite Cart.

## Environment variables (`web/.env.local`)

| Name | Purpose |
|---|---|
| `DATABASE_URL_OWNER` | owner connection, used **only** by migrations and scripts |
| `DATABASE_URL_APP` | `erp_app` role, used by the app for all tenant work |
| `DATABASE_URL_PLATFORM` | `erp_platform` role, used by Super Admin code |
| `DB_PREPARE` | `false` when going through a transaction-mode pooler (Supabase port 6543) |
| `DB_POOL_MAX` | connections per server instance (default 5; use 1–3 on serverless) |
| `MFA_ENCRYPTION_KEY` | 64 hex characters (`openssl rand -hex 32`); encrypts MFA secrets. Required. |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | optional; without them billing runs in manual mode |
| `BILLING_GRACE_DAYS`, `BILLING_PAYMENT_INSTRUCTIONS`, `SENTRY_DSN` | optional |
| `DEMO_MODE` | `true` = one-click demo logins and SAMPLE previews for demo businesses. **Leave `false` in production.** |
| `CRON_SECRET` | random string (≥ 16 chars) the scheduler sends as `Authorization: Bearer …` to `/api/cron/reminders`. Unset = the job is refused. Run it locally: `curl -H "Authorization: Bearer $CRON_SECRET" http://localhost:3100/api/cron/reminders` |

Language: no setting needed. Hindi and Gujarati use the user's language preference or the `lang` cookie (picker on the login page and My Account). Fonts are self-hosted. Migrations run up to `0019`.

## Commands

| Command | Does |
|---|---|
| `npm run dev` | dev server |
| `npm run build && npx next start -p 3100` | production build locally |
| `npm run db:migrate` | apply new migrations, sync role passwords |
| `npm run db:seed` | demo data (refuses when `NODE_ENV=production`) |
| `npm run create-platform-admin -- you@x.com "Your Name"` | create a Super Admin with a one-time password |
| `npm test` | unit + database security tests (196 tests in 21 files; needs seeded DB). On Windows run it from PowerShell in `D:\…\web` (upper-case drive): under Git Bash vitest fails with "failed to find the runner" |
| `npx playwright test` | browser flows + 11 viewport widths (needs the server on :3100) |
| `npm run typecheck`, `npm run lint` | static checks |

Reset the local database completely: `docker compose down -v && docker compose up -d`, then migrate and seed.
