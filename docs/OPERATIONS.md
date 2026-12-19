# Operations, Monitoring & Non-Functional Requirements

This document explains how to run eSociety in production, what is observable, and how the non-functional requirements — performance, scalability, availability, maintainability, usability and failover — are addressed by the current architecture and by the recommended deployment topology.

## 1. Health endpoints and probes

| Endpoint | Purpose | Auth | Typical use |
| -------- | ------- | ---- | ----------- |
| `GET /health` | Liveness: process is up. Returns `status`, `service`, `timestamp`, `uptime_seconds`. | None | Docker `HEALTHCHECK`, Kubernetes liveness probe, load-balancer target check. |
| `GET /ready` | Readiness: executes a trivial database query. Returns `200 {status:"ready",database:"ok"}` or `503 {status:"not_ready"}`. | None | Kubernetes readiness probe, load-balancer registration. |
| `GET /metrics` | Prometheus text exposition. | None unless `METRICS_TOKEN` is set, in which case `Authorization: Bearer <token>` is required. | Prometheus scrape. |

The Docker image and `docker-compose.yml` include a `node -e "fetch(...)"` healthcheck so no extra packages are needed. Liveness should not be tied to the database; readiness should be, so a temporarily unavailable database removes the instance from rotation without triggering restart loops.

## 2. Metrics

`server/metrics.ts` renders Prometheus-compatible text (no external dependency):

| Metric | Type | Labels | Meaning |
| ------ | ---- | ------ | ------- |
| `esociety_uptime_seconds` | gauge | — | Process uptime. |
| `esociety_process_resident_memory_bytes` | gauge | — | RSS memory. |
| `esociety_process_heap_used_bytes` | gauge | — | Heap in use. |
| `esociety_http_requests_total` | counter | `method`, `route`, `status` | Requests by normalised route (`/api/families/:id`), method and status. |
| `esociety_http_request_duration_seconds_sum` / `_count` | counter | `method`, `route`, `status` | Cumulative latency and count, for average latency and (with Prometheus) rate/quantile calculations. |
| `esociety_pending_payment_approvals` | gauge | — | Payment requests awaiting checker approval. |
| `esociety_pending_activity_approvals` | gauge | — | Activities awaiting checker approval. |

Route labels replace numeric path segments with `:id`, keeping cardinality bounded.

**Suggested alerts**

- `up{job="esociety"} == 0` for 1 minute — instance down.
- Readiness check failing for 2 minutes.
- 5xx rate `> 1%` of requests over 5 minutes.
- `429` rate rising sharply (possible credential stuffing or abusive client).
- `esociety_pending_payment_approvals` or `esociety_pending_activity_approvals` above the society's expected threshold for more than a day (approval backlog).
- p95 latency above the targets below.
- Process RSS approaching the container limit (memory leak / large export).
- Disk usage on the data and log volumes above 80%.

## 3. Logging

- Application logs are single-line JSON objects written to stdout/stderr and, when `LOG_TO_FILE=true` (default in production), appended to `LOG_DIR/app.log` (`logs/app.log`).
- Every HTTP request produces one `http_request` line with `request_id`, `method`, `path` (query string stripped), `status`, `duration_ms`, `user_id`, `ip`, plus the process `time`.
- The client may supply `X-Request-ID` (validated: 8–64 characters of `[A-Za-z0-9._-]`) or the server generates a UUID; the ID is echoed in the response header and can be correlated with logs and error responses.
- Scheduled reminder runs, startup, shutdown, static-serving warnings and mail failures are logged with structured metadata. Mail failures log masked recipients only.
- `logs/app.log` is **not rotated by the application**. Use logrotate (copytruncate) on a VM, Docker's `json-file` rotation (configured in `docker-compose.yml`: 10 MB × 5 files), or ship stdout directly to the platform's log service.
- Request bodies, cookies, `Authorization` headers, passwords and raw PII are never written to logs.

## 4. Backup and restore

The database is a single SQLite file plus WAL sidecar files (`-wal`, `-shm`). For a consistent backup of a running server, use SQLite's online backup API (better-sqlite3 exposes `db.backup()`), or checkpoint and copy when the service is stopped.

**Online backup (recommended, no downtime):**

```bash
node --input-type=module -e "
import Database from 'better-sqlite3';
const src = new Database('data/esociety.db', { readonly: true });
await src.backup('backups/esociety-' + new Date().toISOString().replace(/[:.]/g,'-') + '.db');
src.close();
"
```

Or with the `sqlite3` CLI: `sqlite3 data/esociety.db ".backup 'backups/esociety-$(date +%F).db'"`.

**Restore:**

1. Stop the service (`docker compose stop` or systemd stop).
2. Keep a copy of the current `esociety.db*` files for investigation.
3. Replace `esociety.db` with the backup and remove stale `esociety.db-wal` / `esociety.db-shm` files.
4. Start the service and verify `GET /ready`, sign-in and the latest receipt numbers.

**Policy suggestions:** nightly full backup, retained 30 days off-host, plus a weekly restore drill. Backups contain encrypted PII ciphertexts and operational data; encrypt the backup storage and restrict access. Keep `PII_ENCRYPTION_KEY` and `JWT_SECRET` in the secrets manager so a restored backup can be decrypted. Back up `.env`/secrets separately (never inside the same bucket as unencrypted logs).

## 5. Performance

### Targets from the requirements

| Workload | Target | How it is addressed |
| -------- | ------ | ------------------- |
| Customer-facing / eCommerce pages | < 3 s at peak | Not the primary workload, but the PWA shell is cached by a service worker after first visit; static assets are served with immutable one-year caching; JS is ~130 KB gzip; fonts are bundled locally (no third-party requests). |
| Administrative / non-peak pages | < 2 s | Same-origin API with indexed SQLite queries, synchronous compiled statements and small JSON payloads; typical API calls complete in single-digit milliseconds locally. |

### Implemented optimisations

- **SQLite indexes** on periods, due dates, family IDs, payment dates, statuses, activity links and audit timestamps.
- **WAL mode + `synchronous=NORMAL`** gives fast committed writes without blocking readers.
- **Due materialisation is incremental**: dues are created only for the current month on demand (never bulk-generated for future months), and fine application is a one-time UPDATE per due.
- **Report queries aggregate in SQL** (`SUM`, `GROUP BY`, `COALESCE`) rather than loading all rows and computing in JavaScript; the largest report (yearly spending) performs a handful of aggregate queries.
- **Single process, no network hop** between API and database (SQLite embedded).
- **Static asset strategy**: hashed Vite assets are `Cache-Control: public, max-age=31536000, immutable`; `index.html`, `sw.js`, `manifest.webmanifest` and `legacy-check.js` are `no-cache`.
- **Service worker**: precaches the app shell (25 entries, ~732 KiB) so repeat visits render instantly; `/api/` is `NetworkOnly` so financial data is always fresh and never served from cache.
- **Compression**: enable gzip/brotli at the reverse proxy (or add the `compression` middleware) — recommended in the proxy configuration since the app does not compress responses itself.
- **Request limits**: JSON bodies capped at 100 KB, audit page size capped at 250 rows, index.html fallback for SPA routes.

### Verification suggestions

- Run a smoke load test against a staging instance, e.g. `npx autocannon -c 20 -d 30 http://localhost:4000/api/dashboard -H "Authorization: Bearer …"` and scrape `/metrics` before/after to confirm p95 latency.
- The automated test suite runs 46 integration tests in well under a second against in-memory SQLite, showing the domain operations are lightweight.
- Use browser Lighthouse on the production build for PWA installability and first-load metrics; the bundle is a single ~130 KB gzip JS chunk.

## 6. Availability and failover

### Current single-node design

- The app is stateless apart from the SQLite file; a restart recovers automatically (WAL).
- The reminder scheduler catches up on startup inside the 5th–10th window, so missed cron ticks during downtime do not lose reminders (idempotent per due/day).
- Graceful shutdown on `SIGTERM`/`SIGINT` stops the scheduler, closes the HTTP server, checkpoints the WAL and closes the database (forced exit after 10 s).
- Container restart policy is `unless-stopped`; health probes allow the orchestrator to restart unhealthy instances.

### Achieving higher availability

A single process with a local SQLite file cannot by itself guarantee 99.99% availability (≈ 52 minutes of downtime per year); that target requires removing single points of failure:

1. **Reverse proxy / load balancer** with health-checked upstream(s) and TLS termination.
2. **Two app instances (active–passive)** sharing a replicated block volume (e.g. cloud block storage that can be detach/reattach, or a DRBD-style replicated volume), with only one writable instance at a time. `SCHEDULER_ENABLED=true` on the active instance only.
3. **Automated failover** via the platform's instance group / auto-healing (health check on `/ready`) with a floating private IP or DNS failover.
4. **Off-site backups** with tested restore (RPO: last backup; RTO: minutes on a warm standby).
5. **For active–active and zero-downtime deployments**: migrate the persistence layer to a managed client/server database (PostgreSQL/MySQL). SQLite WAL files must not live on NFS/SMB; use block storage only.

`docs/CLOUD-DEPLOYMENT.md` details the migration path and the small set of code changes required.

## 7. Scalability

- **Vertical:** the workload for a single housing society (tens to low hundreds of families, a few thousand dues and payments per year, hundreds to thousands of payment requests) is small. A 1 vCPU / 512 MB container is ample.
- **Read concurrency:** WAL mode lets readers proceed while a write is in progress; reporting queries do not block payment recording.
- **Horizontal (if needed):** run multiple app replicas behind a load balancer with a client/server database, externalize sessions (already stateless JWTs), and move the scheduler to a single dedicated instance or leader election. Redis/rate-limit store would be needed for globally consistent rate limits across replicas.
- **Data growth:** audit logs and reminders grow linearly; archive `audit_logs` older than the retention period (e.g. 3–7 years) to a cold store if needed. Each row is small; SQLite handles millions of rows comfortably with the existing indexes.
- **Reporting:** monthly/yearly queries use indexed date ranges; if the society grows to a federation of many societies, partition by society ID and move to PostgreSQL, where materialised views can pre-aggregate reports.

## 8. Maintainability

- **TypeScript everywhere** with separate server (`tsconfig.server.json`) and web (`tsconfig.web.json`) configs; `npm run typecheck` checks both.
- **Layered structure:** routes handle HTTP concerns, services (`maintenance-service.ts`, `report-service.ts`) hold domain logic, `db.ts` owns schema. Domain functions accept `AppContext` so the clock, mailer, metrics and logger are injectable.
- **Deterministic tests:** 46 Vitest + Supertest integration tests cover auth/CSRF/RBAC, encryption, billing and fine allocation, reminder idempotency/retry, maker–checker workflows, activity budgets, seeded report reconciliation and audit behaviour. Tests run against in-memory SQLite with a fixed clock.
- **Consistent API conventions:** `{ error, code, details? }` errors, shared Zod validation helpers, descriptive machine codes (`APPROVAL_REQUIRED`, `INVALID_TRANSITION`, `DUPLICATE_INVOICE`, …).
- **Docs-as-code:** this document and its siblings describe the current behaviour; `.env.example` documents every environment variable.
- **Migrations:** the schema is created idempotently with `CREATE TABLE IF NOT EXISTS`. For production schema evolution, adopt a migration tool (e.g. `node-pg-migrate`/`umzug` or a simple `schema_migrations` table) before changing columns; that is a known next step.

## 9. Usability and accessibility

- Mobile-first responsive layout: sidebar on desktop, drawer/bottom navigation on phones, touch-sized targets, tables become horizontally scrollable cards on small screens.
- Clear empty, loading and error states; toast notifications for mutations; confirmation modals for approvals, rejections and destructive actions.
- Reports offer CSV export and print stylesheets for committee meetings.
- The app shell is cached by the service worker (installable as a PWA on supported desktop and mobile browsers); API errors are human-readable with stable codes and API data is always fetched live rather than from cache.
- Semantics: labelled form controls, `role="tablist"` on report tabs, focus-visible styles, colour contrast in the neutral/forest palette.

## 10. Configuration checklist for production

- [ ] `NODE_ENV=production`
- [ ] Strong `JWT_SECRET` (≥ 32 chars) and `PII_ENCRYPTION_KEY` from a secret manager
- [ ] HTTPS termination in front; `COOKIE_SECURE=true` (default)
- [ ] `METRICS_TOKEN` set; `/metrics` not publicly exposed
- [ ] `ADMIN_PASSWORD` supplied for first boot (or manual bootstrap), then changed after login
- [ ] `SEED_DEMO_DATA=false` (default)
- [ ] `MAIL_TRANSPORT=smtp` with working credentials, or `console` in non-user-facing staging
- [ ] Persistent volume for `/app/data` on block storage, backed up
- [ ] Log rotation or platform log collection configured
- [ ] `SCHEDULER_ENABLED=true` on exactly one instance
- [ ] `API_RATE_LIMIT_MAX` / `LOGIN_RATE_LIMIT_MAX` tuned for expected traffic
- [ ] Reverse proxy sets/forwards `X-Forwarded-For` (the app trusts one proxy hop)
