# eSociety — Housing Society Finance Portal

A complete, responsive, installable (PWA) web application for housing society finances:

- **Maintenance collection** — monthly dues per family, partial payments, flat late fine, receipts, reminders.
- **Maker–checker controls** — outward payments against vendor invoices and cost/non-cost activities require a checker's approval.
- **Reporting** — inward payments by date range, frequent delayed payers, yearly spending, year-on-year spending (up to six financial years), monthly payables and a live dashboard.
- **Security & operations** — hardened sessions, encrypted PII at rest, complete audit trail, structured logs, Prometheus metrics, health probes and container-ready packaging.

It is a single deployable Node.js service: an Express API (TypeScript) plus a React single-page app served from the same origin, backed by SQLite in WAL mode.

---

## Quick start

Requirements: **Node.js 20+** (developed on Node 24) and npm.

```bash
npm install
npm run dev
```

Open **http://localhost:5173**. The API runs on `http://localhost:4000` and Vite proxies `/api`, `/health` and `/ready` to it.

In development the database (`data/esociety.db`) is seeded with deterministic demo data anchored to **18 December 2026**. Demo accounts:

| Username | Password     | Role      |
| -------- | ------------ | --------- |
| `admin`  | `Admin@123`  | `ADMIN`   |
| `maker`  | `Maker@123`  | `MAKER`   |
| `checker`| `Checker@123`| `CHECKER` |

> Demo credentials are for local evaluation only. Production never seeds demo data by default.

Reset the demo database at any time:

```bash
rm -f data/esociety.db data/esociety.db-wal data/esociety.db-shm
npm run seed
```

---

## Features

### Pages (React + React Router)

| Page | What it covers |
| ---- | -------------- |
| **Dashboard** | Current-month collection snapshot, financial-year income vs spending and plan utilisation, spending by category, six-month trend, recent receipts, top defaulters, upcoming payables, pending approvals. |
| **Families** | Onboard, edit and activate/deactivate families. PII (email, phone) is encrypted at rest and decrypted only for authorised users. |
| **Maintenance** | Monthly billing register with paid / partial / pending / overdue status, paid amounts and days overdue, fine breakdown, record-payment flow with receipt numbers, reminder log and manual reminder run (days 5–10 only). |
| **Payment Requests** | Outward payments: makers submit vendor invoices, checkers approve or reject with a reason, makers/admins mark approved requests as paid. CSV/print views where applicable. |
| **Activities** | Cost and non-cost society activities with checker approval, progress updates, actual cost on completion and optional linkage to payment requests with a committed-budget cap. |
| **Reports** | Tabs for Inward Payments, Frequent Delayed Payers, Yearly Spending, Year-on-Year Spending and Monthly Payables, each with filters, reconciliation totals, CSV export and print layout. |
| **Audit** | Filterable, paginated audit trail (admin and checker). |
| **Settings** | Society profile, maintenance rate change (re-rates unpaid current-month dues), and the budget calculator with suggested monthly maintenance. |
| **Users** | Admin-only user management: create, change role, reset password, activate/deactivate. |
| **Login** | Username/password sign-in with rate limiting and safe error messages. |

### Business rules implemented

- **Billing start.** A family onboarded (or reactivated) on or before the due day is billed from the current month; after the due day, from the next month. Inactive months are never back-billed.
- **Due date and fine.** Dues are due by the 10th. A flat ₹100 fine is applied once when the base amount remains unpaid after the due date. "Today" is computed in `Asia/Kolkata`.
- **Payment allocation.** Payments settle the base maintenance first, then the fine. Overpayments, zero/negative amounts, future dates and unknown dues are rejected. Each payment receives a sequential receipt number (`RCPT-YYYYMM-NNNN`).
- **Reminders.** Daily reminder generation runs only from the 5th to the 10th (inclusive), one reminder per unpaid family per day. Re-runs are idempotent and retry failed deliveries. Recipients are stored masked. A scheduled job runs in `Asia/Kolkata` and catches up on startup.
- **Maintenance rate change.** Updating the monthly rate re-rates only current-month dues that have **no payments recorded**; already-paid or partially paid dues and past months keep their original rate. Future months are billed at the new rate.
- **Budget calculator.** `funding gap = max(0, planned annual expenses − (corpus + cash in hand))`; `raw per family = gap / 12 / active families`; `suggested monthly = raw per family rounded up to the nearest ₹100`.
- **Maker–checker.** Makers and admins can onboard families, record maintenance payments, submit activities and submit payment requests. Only checkers (`CHECKER`) can approve or reject payment requests and activities. A rejected payment request requires a reason and frees any committed activity budget.
- **Segregation of duties.** The user who approved a payment request cannot mark it paid (`MAKER_CHECKER_VIOLATION`), even if their role would otherwise allow it. Payment requests marked paid must be dated on/after the invoice date, approval date and not in the future.
- **Duplicate invoice protection.** A vendor invoice (case-insensitive vendor + invoice number) can only have one active payment request; after rejection it can be resubmitted.
- **Activity budget.** A payment request linked to an activity must target an approved `COST` activity, and the sum of active (pending/approved/paid) requests cannot exceed the approved estimated cost.
- **YoY spending.** Completed financial years are compared with the full previous year. The current financial year is compared like-for-like against the same dates one year earlier. At most six financial years are returned.
- **Monthly payables** are grouped by `COALESCE(due_date, invoice_date)` and include pending-approval, approved-unpaid and paid requests. Yearly spending recognises `PAID` requests by `paid_at`.

### Roles at a glance

| Capability | ADMIN | MAKER | CHECKER |
| ---------- | :---: | :---: | :---: |
| View dashboard, families, maintenance, activities, payment requests, reports, public settings | ✓ | ✓ | ✓ |
| View audit trail | ✓ | — | ✓ |
| Onboard / edit families, record maintenance payments | ✓ | ✓ | — |
| Submit activities, progress updates, submit payment requests | ✓ | ✓ | — |
| Approve / reject payment requests and activities | — | — | ✓ |
| Mark approved payment requests as paid | ✓ | ✓ | — |
| Manage users, change rate, edit general settings, view/edit budget inputs | ✓ | — | — |
| Run reminders manually | ✓ | ✓ | — |

---

## Production build & run

```bash
npm run build          # compiles server → dist-server/, builds PWA → dist/
cp .env.example .env   # edit secrets
npm start              # NODE_ENV=production node dist-server/index.js
```

Production requirements enforced by `server/config.ts`:

- `JWT_SECRET` — at least 32 characters.
- `PII_ENCRYPTION_KEY` — base64-encoded 32-byte key (`openssl rand -base64 32`).
- On first boot the database must either receive an `ADMIN_PASSWORD` (with a strong password) to bootstrap one administrator, or explicitly opt in to demo data with `SEED_DEMO_DATA=true`.
- Mark cookies `Secure` (default in production — serve behind HTTPS).

The same process serves the API and the built SPA on `PORT` (default `4000`). See [docs/CLOUD-DEPLOYMENT.md](docs/CLOUD-DEPLOYMENT.md) for Docker, reverse proxy and cloud guidance.

### Docker

```bash
export JWT_SECRET="$(openssl rand -base64 48)"
export PII_ENCRYPTION_KEY="$(openssl rand -base64 32)"
export ADMIN_PASSWORD='<strong first-admin password>'
docker compose up -d --build
```

Data and logs are stored on named volumes (`esociety-data`, `esociety-logs`). The published port binds to `127.0.0.1` by default; place a TLS-terminating proxy in front.

---

## Environment variables

| Variable | Default | Purpose |
| -------- | ------- | ------- |
| `NODE_ENV` | `development` | `production` enables strict secret checks, HSTS, `upgrade-insecure-requests`, static serving and secure cookies. |
| `PORT` | `4000` | HTTP port. |
| `DATABASE_PATH` | `./data/esociety.db` | SQLite database file. Mount a persistent volume in containers. |
| `JWT_SECRET` | dev-only fallback | JWT signing secret, **≥ 32 chars** in production. |
| `PII_ENCRYPTION_KEY` | dev-only fallback | Base64 32-byte AES-256-GCM key for PII at rest. |
| `JWT_EXPIRES_IN` | `8h` | Session lifetime. |
| `COOKIE_SECURE` | `true` in production | `Secure` cookie flag. |
| `API_RATE_LIMIT_MAX` | `1500` (prod) | Requests per 15 min per IP across `/api`. |
| `LOGIN_RATE_LIMIT_MAX` | `10` (prod) | Failed sign-in attempts per 15 min per IP. |
| `MAIL_TRANSPORT` | `console` | `console` (outbox view), `smtp` or `silent`. |
| `MAIL_FROM` | `eSociety <no-reply@esociety.local>` | Sender address. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS` | — | SMTP settings when `MAIL_TRANSPORT=smtp`. |
| `REMINDER_CRON` | `0 8 * * *` | Reminder schedule in `Asia/Kolkata`. |
| `SCHEDULER_ENABLED` | `true` | Enables the in-process reminder scheduler. |
| `METRICS_TOKEN` | empty | When set, `/metrics` requires `Authorization: Bearer <token>`. |
| `SEED_DEMO_DATA` | `true` in dev, `false` in prod | Seed deterministic demo data when the database has no users. |
| `ADMIN_USERNAME`, `ADMIN_PASSWORD`, `ADMIN_FULL_NAME`, `ADMIN_EMAIL` | `admin`, —, … | First-boot administrator when `SEED_DEMO_DATA=false`. |
| `LOG_DIR`, `LOG_TO_FILE` | `./logs`, `true` (non-test) | JSON application log file (`logs/app.log`); logs also go to stdout/stderr. |
| `SERVE_STATIC`, `STATIC_DIR` | `true` in prod, `./dist` | Serve the built SPA from Express. |

---

## Scripts

| Script | Description |
| ------ | ----------- |
| `npm run dev` | Runs API (`tsx watch`) and Vite dev server together. |
| `npm run dev:server` | API only with hot reload. |
| `npm run dev:web` | Vite dev server only. |
| `npm run build` | Type-check server and web, emit `dist-server/`, build PWA into `dist/`. |
| `npm start` | Production server (`dist-server/index.js`). |
| `npm run typecheck` | TypeScript checks for server and web. |
| `npm test` | Vitest integration suite (46 tests across 5 files) against an in-memory database. |
| `npm run test:watch` | Watch mode tests. |
| `npm run seed` | Regenerate the deterministic demo database. |
| `npm run icons` | Regenerate PWA/favicon PNGs (`scripts/generate-icons.mjs`, uses `sharp`). |

---

## Project structure

```
server/
  index.ts               Production entry: bootstrap, scheduler, graceful shutdown
  app.ts                 Express app: Helmet/CSP, tracing, rate limits, routes, SPA, errors
  config.ts              Environment loading & validation
  db.ts                  SQLite schema, indexes and pragmas (WAL, foreign keys)
  security.ts            AES-256-GCM PII cipher, bcrypt helpers, password policy, JWT
  auth.ts                Cookie/Bearer authentication, CSRF, token revocation, RBAC
  context.ts             Injectable context (clock, mailer, logger, metrics, audit writer)
  maintenance-service.ts Dues, fines, payments, reminders, rate changes, budget calculator
  report-service.ts      Dashboard, inward, defaulters, yearly spending, YoY, monthly payables
  seed.ts / seed-cli.ts  Deterministic demo ledger and bootstrap admin
  routes/                auth, families, maintenance, activities, payment-requests,
                         settings, users, reports, dashboard, audit
  tests/                 Vitest + Supertest integration tests
src/
  pages/                 Login, Dashboard, Families, Maintenance, Payments, Activities,
                         Reports, Audit, Settings, Users (+ NotFound)
  components/            Layout, Modal, Toast, shared UI primitives
  state/AuthContext.tsx  Session state and role helpers
  lib/                   Typed API client (CSRF-aware) and formatters
  styles.css             Responsive design system (mobile-first, print styles)
public/                  legacy-check.js, generated PWA icons and favicon
scripts/generate-icons.mjs
docs/                    Architecture, security, operations, cloud, legacy browser notes
```

---

## API overview

All endpoints are under `/api`. Cookie-authenticated unsafe methods (`POST`, `PUT`, `PATCH`, `DELETE`) require the `X-CSRF-Token` header matching the `esociety_csrf` cookie. Bearer tokens (`Authorization: Bearer <jwt>`) are supported for API clients and do not need CSRF.

| Area | Endpoints |
| ---- | --------- |
| Auth | `POST /auth/login`, `POST /auth/logout`, `GET /auth/me`, `POST /auth/change-password` |
| Dashboard | `GET /dashboard?period=YYYY-MM` |
| Families | `GET /families`, `POST /families`, `PUT /families/:id`, `PATCH /families/:id/status` |
| Maintenance | `GET /maintenance?period=YYYY-MM`, `POST /maintenance/payments`, `GET /maintenance/reminders`, `POST /maintenance/reminders/run` |
| Activities | `GET /activities`, `POST /activities`, `POST /activities/:id/decision`, `PATCH /activities/:id/status` |
| Payment requests | `GET /payment-requests`, `POST /payment-requests`, `POST /payment-requests/:id/decision`, `POST /payment-requests/:id/mark-paid` |
| Settings | `GET /settings`, `GET|PUT /settings/budget`, `PUT /settings/general`, `POST /settings/maintenance-rate` |
| Users | `GET /users`, `POST /users`, `PATCH /users/:id` |
| Reports | `GET /reports/inward`, `/reports/defaulters`, `/reports/yearly-spending`, `/reports/yoy`, `/reports/monthly-payables` |
| Audit | `GET /audit` (admin/checker) |

Operational endpoints (outside `/api`): `GET /health`, `GET /ready`, `GET /metrics`.

Errors use a consistent JSON shape: `{ "error": "Human readable message", "code": "MACHINE_CODE", "details"?: … }`.

---

## Testing

```bash
npm test
```

The suite runs against a fresh in-memory SQLite database with an injected clock, low bcrypt cost, a silent mailer and lowered rate limits where needed:

- `server/tests/auth-security.test.ts` — PII encryption, login cookies/CSRF/RBAC, token revocation on password change/deactivation, admin self-protection, headers, rate limits.
- `server/tests/maintenance.test.ts` — billing start rules, reactivation, payment allocation, fines, receipts, rate-change re-rating, reminder window/idempotency/retries.
- `server/tests/payment-requests.test.ts` — maker–checker workflow, validations, duplicate invoices, segregation-of-duties, activities and activity budget caps.
- `server/tests/reports.test.ts` — seeded dashboard/report reconciliation, YoY like-for-like logic, monthly payables grouping, deterministic delayed-payer scenarios.
- `server/tests/ops.test.ts` — budget calculator, settings, health/readiness/metrics, audit API access and filtering.

---

## Browser support & PWA

Current Chrome, Edge, Firefox and Safari (desktop and mobile) are supported. The app is a PWA with an offline-cached application shell; API calls are always network-only.

The original requirements list **IE 7+, Firefox 15 and Chrome 20**. Those browsers cannot run the modern stack (React 19, ES modules, `fetch`, Web Crypto-driven TLS expectations, etc.). Rather than fail with a blank page, `public/legacy-check.js` detects IE 7–10 and shows a clear upgrade notice. Details and rationale are in [docs/LEGACY-BROWSER.md](docs/LEGACY-BROWSER.md).

---

## Documentation

- [Architecture](docs/ARCHITECTURE.md) — components, data model, request lifecycle, design decisions.
- [Security](docs/SECURITY.md) — authentication, CSRF, encryption, RBAC, audit, headers, secrets, threat notes.
- [Operations & NFRs](docs/OPERATIONS.md) — monitoring, logging, backups, performance, availability, scalability, failover.
- [Cloud deployment](docs/CLOUD-DEPLOYMENT.md) — Docker, reverse proxy, managed services, migration path and multi-instance considerations.
- [Legacy browser support](docs/LEGACY-BROWSER.md) — compatibility matrix and trade-offs.
