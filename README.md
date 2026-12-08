# Franchise ERP SaaS

Multi-tenant inventory, purchase, franchise ordering and accounting platform for franchise businesses.
First implementation: Iscon Panipuri.

| Document | What it covers |
|---|---|
| [ARCHITECTURE.md](ARCHITECTURE.md) | product architecture, flows, ER diagram, roles, stack, costs |
| [DEVELOPMENT_STATUS.md](DEVELOPMENT_STATUS.md) | what works, what is pending, test results |
| [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md) | tables, roles, RLS, functions |
| [API_DOCUMENTATION.md](API_DOCUMENTATION.md) | REST endpoints and server actions |
| [ENVIRONMENT_SETUP.md](ENVIRONMENT_SETUP.md) | run it locally |
| [DEPLOYMENT_GUIDE.md](DEPLOYMENT_GUIDE.md) | Supabase + Vercel, production checklist |

Quick start: `docker compose up -d`, then in `web/`: `npm install && npm run db:migrate && npm run db:seed && npm run dev`.
Log in at http://localhost:3000 as `owner@iscon.local` / `Demo@12345`.
