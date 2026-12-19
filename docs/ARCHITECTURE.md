# Architecture

## Goals

eSociety is designed to be a **single deployable unit** that delivers a secure, auditable finance workflow for a housing society while remaining straightforward to operate and migrate to managed cloud services later:

- One Node.js process serves both the JSON API and the built React PWA from the same origin (simpler CSP, no CORS, no cross-site cookie issues).
- The domain is modelled as a small, explicit ledger rather than in-place mutable totals, so receipts, fines and reports can always be reconciled.
- Expensive or environment-dependent concerns (clock, mailer, logger, database path) are injected via a request context so they can be tested deterministically and replaced for production.

## High-level components

```
┌──────────────────────────── Browser (mobile / desktop / installed PWA) ───────────────────────────┐
│  React 19 + React Router 7 + Vite 8 + TypeScript                                                   │
│  • pages/ (Dashboard, Families, Maintenance, Payments, Activities, Reports, Audit, Settings, Users)│
│  • state/AuthContext.tsx  • lib/api.ts (same-origin fetch + X-CSRF-Token)  • Service Worker (shell) │
└───────────────────────────────────────────────┬───────────────────────────────────────────────────┘
                                                │ HTTPS, same origin, cookies / Bearer
┌───────────────────────────────────────────────▼───────────────────────────────────────────────────┐
│ Express 4 application (server/app.ts)                                                              │
│  Helmet + CSP → request ID & access log → /health /ready /metrics → JSON parser → cookie parser    │
│  → API rate limiter → login rate limiter → auth + CSRF → route modules → SPA static + fallback     │
│  → central error handler (no stack traces leaked)                                                  │
├────────────────────────────────────────────────────────────────────────────────────────────────────┤
│ Route modules            Services (pure domain logic)            Infrastructure                     │
│  routes/auth.ts           maintenance-service.ts                  db.ts (better-sqlite3, WAL)       │
│  routes/families.ts       report-service.ts                       security.ts (AES-GCM, bcrypt, JWT)│
│  routes/maintenance.ts    seed.ts                                 auth.ts (cookies, CSRF, RBAC)      │
│  routes/activities.ts                                             context.ts (clock, mailer, audit)  │
│  routes/payment-requests.ts                                       mailer.ts (console / SMTP)         │
│  routes/settings.ts                                               logger.ts (JSON lines)             │
│  routes/users.ts                                                  metrics.ts (Prometheus text)       │
│  routes/reports.ts                                                                                  │
│  routes/dashboard.ts / audit.ts                                                                     │
└───────────────────────────────────────────────┬───────────────────────────────────────────────────┘
                                                │
                                    ┌───────────▼───────────┐        ┌──────────────────────┐
                                    │ SQLite (WAL mode)     │        │ Scheduler (node-cron,│
                                    │ data/esociety.db      │        │ Asia/Kolkata,        │
                                    │ + -wal / -shm files   │        │ noOverlap)           │
                                    └───────────────────────┘        └──────────────────────┘
```

### Server modules

| Module | Responsibility |
| ------ | -------------- |
| `server/index.ts` | Production entry point: loads config, opens DB, bootstraps first admin or demo data, starts the HTTP server and reminder scheduler, handles `SIGTERM`/`SIGINT` with a 10-second forced-shutdown guard and WAL checkpoint. |
| `server/app.ts` | Builds the Express app: security middleware, request tracing/access logs, metrics, rate limiters, route mounting, static SPA serving (production) and the central error handler. |
| `server/config.ts` | Resolves environment variables into a typed `AppConfig`; validates production secrets and provides safe development defaults. |
| `server/db.ts` | Opens SQLite (`WAL`, `foreign_keys=ON`, `busy_timeout=5000`, `synchronous=NORMAL`) and creates the schema and indexes idempotently. |
| `server/security.ts` | AES-256-GCM PII cipher (`enc:v1:iv:tag:ciphertext`), bcrypt hash/verify, password policy, JWT sign/verify including the `pwd` token-revocation claim. |
| `server/auth.ts` | `createAuthenticate` (cookie or Bearer), CSRF checks, live user status/password-version checks, `requireRole`. |
| `server/context.ts` | `AppContext` factory with injectable clock (`now`), mailer, logger, metrics, cipher and `writeAudit` helper. |
| `server/maintenance-service.ts` | Due generation, billing start rules, fine application, payment allocation, receipts, reminders, rate changes, budget calculator. |
| `server/report-service.ts` | Dashboard aggregation, inward payments, delayed payers, yearly spending, YoY spending, monthly payables. |
| `server/logger.ts` | Structured JSON log lines to stdout/stderr and optional `logs/app.log`. |
| `server/metrics.ts` | Dependency-free Prometheus text renderer. |
| `server/seed.ts` | Deterministic demo ledger (fixed IDs, receipt/request numbers, dates relative to an anchor) and `createBootstrapAdmin`. |

### Frontend modules

- `src/lib/api.ts` — a small typed `api()` wrapper around `fetch` that always sends same-origin cookies, adds `X-CSRF-Token` read from the `esociety_csrf` cookie for unsafe methods, normalises errors into `ApiError` with `code`/`status`/`details`.
- `src/state/AuthContext.tsx` — session bootstrap via `GET /api/auth/me`, role helpers, sign-in/out, idle-expiry handling.
- `src/components/Layout.tsx` — responsive shell: desktop sidebar, mobile navigation / drawer, top bar.
- Pages fetch their own data and render loading, empty and error states; charts are hand-built with SVG/CSS (no charting dependency).
- Styling is a single design system in `src/styles.css` (CSS custom properties, fluid layout, print styles for reports).

## Data model

```
settings(key PK, value, updated_at)

users(id PK, username UNIQUE NOCASE, password_hash, password_changed_at, full_name,
      email_enc, role ∈ {ADMIN, MAKER, CHECKER}, is_active, last_login_at, created_at, updated_at)

families(id PK, unit_no UNIQUE NOCASE, family_name, primary_contact, email_enc, phone_enc,
         members_count, occupancy ∈ {OWNER, TENANT}, move_in_date, billing_start_period,
         is_active, created_at, updated_at)

maintenance_dues(id PK, family_id → families, period 'YYYY-MM', base_amount_paise, due_date,
                 fine_paise, fine_applied_at, created_at, UNIQUE (family_id, period))

maintenance_payments(id PK, receipt_no UNIQUE, due_id → maintenance_dues, family_id → families,
                     amount_paise, base_component_paise, fine_component_paise, paid_on, mode,
                     reference, notes, created_by → users, created_at)

reminders(id PK, due_id → maintenance_dues, family_id → families, period, reminder_date,
          recipient_masked, channel, status ∈ {SENT, LOGGED, FAILED}, subject, body, error,
          created_at, UNIQUE (due_id, reminder_date))

activities(id PK, title, description, category, type ∈ {COST, NON_COST}, estimated_cost_paise,
           actual_cost_paise, vendor, planned_start, planned_end, status, progress_note,
           created_by, approved_by, approved_at, rejection_reason, created_at, updated_at)

payment_requests(id PK, request_no UNIQUE, activity_id → activities, vendor_name, invoice_no,
                 invoice_date, invoice_amount_paise, request_amount_paise, category, description,
                 due_date, status, created_by, approved_by, approved_at, rejection_reason,
                 paid_by, paid_at, payment_reference, payment_mode, created_at, updated_at)

audit_logs(id PK, user_id, username, action, entity_type, entity_id, summary, details,
           ip_address, user_agent, created_at)
```

Key conventions:

- **Money** is stored as integer paise (₹1 = 100 paise) — no floating point. Formatting happens only in the UI/CSV.
- **Calendar dates** (`paid_on`, `paid_at`, `due_date`, `invoice_date`, `period`) are stored as date-only strings (`YYYY-MM-DD` / `YYYY-MM`); timestamps are ISO-8601 UTC strings. "Today" is derived from the injected clock in `Asia/Kolkata`.
- **Uniqueness** of `unit_no`, vendor invoice pairs and active request numbers is enforced case-insensitively.

### Ledger semantics

- A **due** is created for each active family for the current period when that period is first read (`GET /api/maintenance`, dashboard, reminders) — never for future months, and never for months before a family's `billing_start_period`.
- A due's **balance** is `base_amount + fine − sum(payments)`, where each payment is split into `base_component_paise` and `fine_component_paise`. Payments always fill the base first, then the fine.
- **Fines** are materialised once on the due row (`fine_paise = flat fine`, `fine_applied_at` set) when the base is not fully paid and today is after `due_date`.
- **Payments** are immutable rows; a due is `PAID` when its balance reaches zero, `PARTIAL` when something is paid but balance remains and not overdue, `OVERDUE` when the due date has passed with a non-zero balance, otherwise `PENDING`.
- **Reminders** are keyed `(due_id, reminder_date)` so repeated runs never duplicate rows; failed deliveries are retried on the next run for the same day.

## Request lifecycle

1. `helmet` sets security headers and the strict CSP.
2. A tracing middleware accepts a valid `X-Request-ID` or generates a UUID, records timing, logs one structured `http_request` line on finish and updates Prometheus counters.
3. Operational endpoints (`/health`, `/ready`, `/metrics`) are answered without touching auth.
4. `/api` responses are marked `Cache-Control: no-store`; JSON bodies are limited to 100 KB; cookies are parsed.
5. Rate limiters apply to all `/api` traffic and, separately, to failed logins.
6. Authentication resolves the session from the `esociety_token` cookie or `Authorization: Bearer`; it verifies the JWT signature/expiry, checks the user is still active and compares the token's `pwd` claim with the account's current `password_changed_at`. Cookie-authenticated unsafe methods must present a matching `X-CSRF-Token` header.
7. Route handlers validate inputs with Zod, enforce roles with `requireRole`, execute domain logic and call `writeAudit`.
8. Errors are converted to `{ error, code, details? }`; unexpected errors are logged with the request ID and returned as a generic 500 without leaking stack traces.

Every successful mutation and security-relevant event writes an `audit_logs` row with the actor, action, entity reference, human summary, structured details (no secrets or raw PII), IP and user agent.

## Asynchronous work & scheduler

- **Reminder scheduler** (`node-cron`) runs in the server process on `REMINDER_CRON` (default 08:00 daily) in `Asia/Kolkata`, with `noOverlap: true`.
- On startup, if the scheduler is enabled, a catch-up run executes immediately so a restart between the 5th and 10th does not miss the day's reminders. Runs are idempotent thanks to the `(due_id, reminder_date)` uniqueness constraint and "skip existing SENT/LOGGED" logic.
- The reminder service is also exposed as `POST /api/maintenance/reminders/run` for admins and makers; outside the 5th–10th window it returns `409 REMINDER_WINDOW_CLOSED`.
- Email delivery uses an injectable `Mailer`: `console` (captured in the reminder log, status `LOGGED`), `smtp` (Nodemailer with timeouts; failure is recorded without retrying in-request) or `silent` (tests).

## Key design decisions and trade-offs

| Decision | Rationale | Trade-off |
| -------- | --------- | --------- |
| React 19 + Vite + modern TypeScript | Fast development, strong typing, small native-dependency footprint, PWA plugin | Excludes IE ≤ 10, Firefox 15, Chrome 20; mitigated with an upgrade notice (see `LEGACY-BROWSER.md`). |
| Express + better-sqlite3 (synchronous) | One process, zero external services, transactional integrity and simple deployment for a single society | Writes serialise on one database; scale-out requires moving to a client/server database (the route/service boundary keeps that contained). |
| SQLite in WAL mode | Readers do not block the writer; durable and backup-friendly (`sqlite3 .backup` / file snapshot after checkpoint) | Network filesystems are unsuitable for WAL; the DB volume must be local/block-backed. |
| In-process scheduler | No extra worker or queue for a single-node app | With multiple replicas, each replica would run the scheduler; the DB uniqueness constraint prevents duplicate reminders, or run one replica with `SCHEDULER_ENABLED=true` and others `false`. |
| Server-side SPA + API on one origin | Strict `'self'` CSP, no CORS, cookies are first-party, simpler TLS setup | Static assets and API share the same scaling unit. |
| JWT in `HttpOnly` cookie + CSRF double-submit cookie | Stateless session that resists XSS token theft and cross-site request forgery | Logout relies on clearing cookies; true revocation uses the `pwd` version check (password change/reset) and active-user check. |
| PII encrypted in application (AES-256-GCM) | Database file, backups and log copies do not expose emails/phones | Ciphertext cannot be searched/sorted in SQL; lookups rely on unit number/username or decrypting in application memory. Rotating the key requires an application-level re-encryption job (future work). |
| Deterministic seed | Demos, screenshots and reporting tests are reproducible | Seed is anchored to FY 2026-27 and is not meant for real data. |
| No charting/state library | Smaller bundle, fewer dependencies, predictable CSP | Custom SVG/CSS charts cover the current reporting needs only. |
