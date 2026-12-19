# Cloud Deployment & Migration Guide

eSociety is packaged as a single container that can run on any container platform or VM. This guide covers deployment topology, configuration, secrets, observability integration and the path to a fully managed, highly available cloud architecture with minimal migration impact.

## 1. What ships

| Artifact | Notes |
| -------- | ----- |
| `Dockerfile` | Multi-stage build: compiles TypeScript server and Vite PWA, then produces a slim runtime image running as the non-root `esociety` user with a healthcheck. |
| `docker-compose.yml` | Single-service reference deployment with named volumes for `/app/data` and `/app/logs`, log rotation, resource limits, `no-new-privileges` and env-driven secrets. Binds to `127.0.0.1` by default. |
| `.dockerignore` | Keeps `node_modules`, build output, local databases, logs, docs and `.env*` out of the build context. |
| `.env.example` | Documents every runtime setting. |

Build and run locally:

```bash
docker build -t esociety-finance:1.0.0 .
docker run --rm -p 127.0.0.1:4000:4000 \
  -e NODE_ENV=production \
  -e JWT_SECRET="$(openssl rand -base64 48)" \
  -e PII_ENCRYPTION_KEY="$(openssl rand -base64 32)" \
  -e ADMIN_PASSWORD='<strong password>' \
  -v esociety-data:/app/data -v esociety-logs:/app/logs \
  esociety-finance:1.0.0
```

## 2. Runtime topology

### Reference topology (single region, resilient single node)

```
            Internet / society users (HTTPS)
                          │
                 ┌────────▼────────┐
                 │  DNS + TLS      │
                 │  Load balancer  │  managed certificate, HTTP→HTTPS redirect,
                 │  / Reverse proxy│  gzip/brotli, request limits, WAF optional
                 └────────┬────────┘
                          │ private network, :4000
                 ┌────────▼────────┐
                 │  eSociety       │  container, non-root, 1 vCPU / 512 MB
                 │  app instance   │  serves API + SPA, runs scheduler, writes logs
                 └──┬───────────┬──┘
                    │           │
        block volume│           │ stdout/stderr + logs volume
                    ▼           ▼
          /app/data/esociety.db   Cloud log service (JSON lines)
                    │
       snapshots / backups ──► object storage (encrypted, off-host)
```

Because the database is SQLite in WAL mode, the data volume **must be block storage attached to a single writer** (cloud disk, Fly.io volume, Railway/Render disk, Kubernetes PVC backed by SSD block storage). Do **not** put the SQLite file on NFS/SMB/object storage or on a multi-writer shared filesystem.

### Mapping to common platforms

| Platform | Suggested setup |
| -------- | --------------- |
| **AWS** | ECS Fargate service (desired count 1) or EC2/Elastic Beanstalk behind an ALB; EBS volume or EFS is not suitable for WAL multi-writer (use EBS with single task, or move to RDS PostgreSQL for HA). Secrets in AWS Secrets Manager / SSM Parameter Store. Logs to CloudWatch Logs. Snapshots via DLM. |
| **Azure** | Azure Container Apps or App Service for Containers behind Front Door/Application Gateway; Azure Files is not suitable for SQLite WAL multi-writer — use a single instance with local/attached disk or migrate to Azure Database for PostgreSQL. Secrets in Key Vault. Logs to Log Analytics. |
| **Google Cloud** | Cloud Run (min/max instances = 1) with a persistent disk is not supported; prefer GCE container VM with a persistent disk behind a global external HTTPS load balancer, or move to Cloud SQL for PostgreSQL. Secrets in Secret Manager. Logs to Cloud Logging. |
| **Fly.io / Railway / Render** | Deploy the Dockerfile with a persistent volume mounted at `/app/data`, one instance, secrets via the platform's secret store, health check on `/health`. |
| **Kubernetes** | `Deployment` with `replicas: 1` and `strategy: Recreate` (a RWO volume cannot be mounted by two pods simultaneously), PVC for `/app/data`, `readinessProbe` on `/ready`, `livenessProbe` on `/health`, `securityContext` `runAsNonRoot`, `readOnlyRootFilesystem: true` with writable mounts for `/app/data` and `/app/logs` (and `/tmp` if needed), secrets as `Secret` env vars. |

## 3. Cloud-readiness characteristics already built in

- **Configuration via environment** — no config files baked into the image; every setting is an environment variable (`server/config.ts`).
- **Stateless application tier** — all state lives in the database volume; sessions are signed JWTs, so any instance can serve any request (when backed by a shared database).
- **Structured logs to stdout/stderr** — JSON lines, ready for CloudWatch/Cloud Logging/Log Analytics/Fluent Bit; optional file log for VMs.
- **Health, readiness and metrics endpoints** — integrate directly with load balancers, orchestrators and Prometheus-compatible scrapers (AMP, Azure Monitor managed Prometheus, GCP Managed Service for Prometheus, Grafana Cloud, self-hosted).
- **Graceful shutdown** — handles `SIGTERM`/`SIGINT`, closes the server, checkpoints WAL and exits within 10 seconds; compatible with container stop grace periods.
- **Non-root container, `no-new-privileges`, slim base image, two-stage build** — small attack surface; no compilers or dev dependencies in the runtime image.
- **Secret validation at startup** — fails fast if production secrets are missing or weak.
- **Self-healing background work** — reminder scheduler is idempotent and performs startup catch-up; restarts inside the 5th–10th window do not lose reminders.
- **No external CDN or third-party runtime calls** — fonts and all assets are bundled; the app works in restricted egress networks (only outbound SMTP, if configured).
- **Portability** — standard OCI image, Node.js 20+, amd64/arm64.

## 4. Secrets and key management

Set these via the platform secret manager, not plain compose files:

| Secret | Notes |
| ------ | ----- |
| `JWT_SECRET` | ≥ 32 random characters (`openssl rand -base64 48`). Rotating it invalidates all sessions. |
| `PII_ENCRYPTION_KEY` | Base64 32-byte key (`openssl rand -base64 32`). Losing it makes encrypted emails/phones unrecoverable. Rotating it requires re-encrypting existing `enc:v1:` values (no key-ID support yet). |
| `ADMIN_PASSWORD` | Only needed on the very first boot of an empty database. Remove it from the environment after the administrator exists (changing the admin password later revokes sessions). |
| `SMTP_PASS` | Mail provider credential. |
| `METRICS_TOKEN` | Random token shared with the Prometheus scraper. |

Store the encryption key and database backups separately with least-privilege access, and keep an offline copy of `PII_ENCRYPTION_KEY` in case of region loss.

## 5. Reverse proxy behaviour

The app trusts one proxy hop (`app.set('trust proxy', 1)`) for client IPs used in audit logs and rate limiting. A minimal nginx front:

```nginx
server {
  listen 443 ssl http2;
  server_name esociety.example.org;

  ssl_certificate     /etc/ssl/certs/esociety.crt;
  ssl_certificate_key /etc/ssl/private/esociety.key;

  gzip on;
  gzip_types text/css application/javascript application/json image/svg+xml;
  gzip_min_length 1024;

  location / {
    proxy_pass http://esociety:4000;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Request-ID $request_id;
    proxy_read_timeout 30s;
  }

  # Never expose metrics publicly unless your monitoring requires it.
  location = /metrics {
    deny all;
  }
}

server {
  listen 80;
  server_name esociety.example.org;
  return 301 https://$host$request_uri;
}
```

Caddy alternative: `esociety.example.org { reverse_proxy esociety:4000 { header_up X-Forwarded-Proto {scheme} } encode zstd gzip }` — automatic HTTPS.

Common mistake to avoid: proxy paths that rewrite `/api` prefixes or strip `/health`; the SPA and API rely on unchanged `/api/*` paths and same-origin cookies.

## 6. Observability integration in the cloud

- **Metrics:** scrape `https://<internal-host>/metrics` with header `Authorization: Bearer <METRICS_TOKEN>`. Keep `/metrics` and `/health` on a private listener/VPC where possible; at minimum block `/metrics` at the proxy edge.
- **Logs:** collect stdout JSON; search by `request_id`. The same request ID is returned to clients in `X-Request-ID`.
- **Traces (optional):** each request already receives a request ID; an OpenTelemetry tracer can be added in the existing tracing middleware without touching route handlers.
- **Alerts:** instance up, readiness, 5xx ratio, 429 spikes, approval backlog gauges, p95 latency, memory, volume usage, backup freshness.
- **Dashboards:** request rate and latency by route, error rate, pending approvals, process memory, uptime.

## 7. Backup and DR in the cloud

- Snapshot the block volume on a schedule (e.g. AWS DLM, GCP disk snapshots) **or** run the online `db.backup()` job to upload a consistent copy to encrypted object storage (S3/GCS/Azure Blob). Snapshots of a live WAL volume are crash-consistent; the online backup is the safest logical copy.
- Test restores quarterly into a staging environment.
- Define RPO (e.g. 24 h with daily backups, better with WAL shipping or more frequent backups) and RTO (minutes with a pre-built image and automated volume restore).
- Keep the infrastructure reproducible: same image digest, same env/secrets, same proxy config.

## 8. Scaling out and the migration path to a managed database

### When to move beyond SQLite

- You need multiple active replicas for zero-downtime rolling deployments or HA beyond a single instance.
- You need storage replicated synchronously across availability zones by the provider.
- You want managed point-in-time recovery and automated failover.

### Migration impact

The domain logic is isolated in `server/maintenance-service.ts`, `server/report-service.ts` and the route modules; SQL is parameterised and uses a small set of statements. The main SQLite dependencies are:

| SQLite-ism | Used in | PostgreSQL equivalent |
| ---------- | ------- | --------------------- |
| `?` positional placeholders | All queries | `$1, $2, …` placeholders |
| `INSERT OR IGNORE` | context, maintenance-service, seed | `INSERT … ON CONFLICT DO NOTHING` |
| `ON CONFLICT … DO UPDATE` | context, maintenance-service | Supported natively |
| `lastInsertRowid`, `changes` on result | route handlers, services | `RETURNING id` / `rowCount` |
| `COALESCE`, `SUM`, `GROUP BY`, `BETWEEN`, `CASE` | Reports | Supported natively |
| `INTEGER PRIMARY KEY AUTOINCREMENT` | Schema | `GENERATED BY DEFAULT AS IDENTITY` (or `BIGSERIAL`) |
| `COLLATE NOCASE` | Unique columns | `citext` or `LOWER()` unique indexes |
| `db.pragma(...)` (WAL, FK) | `db.ts`, shutdown | Not applicable |
| Synchronous better-sqlite3 API | Everywhere | Async `pg` Pool — requires `async/await` through route handlers and services (most handlers are already `async`) |

Recommended approach:

1. **Introduce a thin data-access interface** (or adopt an ORM/query builder such as Drizzle/Kysely) and port the schema to a migration folder. Keep `tests/` green against both drivers; the existing integration tests are the safety net.
2. **Externalize the rate-limit store** (Redis) and scheduler (single dedicated worker or leader election) for multi-replica deployments.
3. **Move to managed PostgreSQL** (RDS/Aurora, Azure Database for PostgreSQL, Cloud SQL) with multi-AZ and automated backups; store its connection string in the secret manager.
4. **Roll out with zero downtime**: run both databases in parallel behind a feature flag or perform a short maintenance window with a read-only lock during final data copy (tables are small).
5. **Containers and CI/CD remain unchanged** — environment variables, health endpoints, metrics and logs stay the same.

Other cloud-native enhancements with low migration impact: moving email to a provider API (SES/SendGrid) behind the existing `Mailer` interface, encrypted managed object storage for report archives, SSO/OIDC added as an alternative sign-in flow alongside password auth, and a WAF/CDN in front of static assets.

## 9. Deployment checklist

- [ ] Image built from a tagged commit and pushed to a registry (pin by digest)
- [ ] `NODE_ENV=production`, secrets injected from a secret manager
- [ ] Block-storage volume mounted at `/app/data`; `/app/logs` writable
- [ ] HTTPS terminated at the proxy/LB; port 4000 not publicly reachable
- [ ] `/health` and `/ready` wired to probes; `/metrics` reachable only by monitoring
- [ ] `SCHEDULER_ENABLED=true` on exactly one instance
- [ ] First-boot admin bootstrapped; `ADMIN_PASSWORD` removed afterwards
- [ ] Backups scheduled and a restore tested
- [ ] Logs shipped and alerts configured
- [ ] Rollback plan (previous image digest + volume snapshot) documented
