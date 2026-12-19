# Security

This document describes the security controls implemented in eSociety, where they live in the code, and the operational tasks required to keep them effective.

## 1. Authentication and sessions

- **Credentials.** Usernames are case-insensitive unique identifiers. Passwords are hashed with bcrypt (`bcryptjs`; cost 11 in production, lowered only in tests). Plaintext passwords are never stored, logged or returned by any endpoint.
- **Password policy.** New passwords must satisfy `passwordViolations()` in `server/security.ts` (minimum length and character-class variety; enforced on user creation, admin reset and self-service change). Password changes require the current password and reject reuse of the same password. Invalid current passwords return `INVALID_CURRENT_PASSWORD`; weak ones return `WEAK_PASSWORD`.
- **Login responses.** Unknown usernames and wrong passwords return the same `401 INVALID_CREDENTIALS` message. A dummy bcrypt hash is verified for unknown usernames to reduce timing differences. Failed attempts are audited as `LOGIN_FAILED` (target account recorded in `entity_id` when it exists, no `user_id` because the actor is unauthenticated).
- **Session token.** A signed JWT (`JWT_EXPIRES_IN`, default 8h) is delivered in an `HttpOnly`, `SameSite=Strict`, `Path=/` cookie named `esociety_token`; `Secure` is on by default in production. Bearer tokens are accepted for API clients.
- **Immediate revocation.** Tokens carry a `pwd` claim equal to the account's `password_changed_at` at issue time. Every request reloads the user and rejects the token with `401 SESSION_REVOKED` if the claim no longer matches, or `401 ACCOUNT_INACTIVE` if the account was deactivated. Password changes (self-service or admin reset) and deactivation therefore invalidate already-issued tokens immediately, even within the same wall-clock second.
- **Logout** clears both cookies. Because sessions are stateless, a copied token remains valid until expiry unless the password is changed or the account is deactivated.
- **Brute-force protection.** Failed logins are rate-limited per IP (`LOGIN_RATE_LIMIT_MAX`, default 10 per 15 minutes; successful logins do not count). The broader API is limited by `API_RATE_LIMIT_MAX` (default 1500 per 15 minutes). Both return `429 RATE_LIMITED` with `RateLimit-*` headers.

## 2. CSRF protection

Cookie-authenticated unsafe methods (`POST`, `PUT`, `PATCH`, `DELETE`) must send `X-CSRF-Token` matching the `esociety_csrf` cookie:

- `esociety_csrf` is a random 48-hex-character token, readable by JavaScript (not `HttpOnly`), `SameSite=Strict`, `Secure` in production.
- The server compares header and cookie in constant time (`timingSafeEqualStrings`). Mismatch or absence returns `403 CSRF_FAILED`.
- Requests authenticated with `Authorization: Bearer` are not cookie-authenticated and do not require the CSRF header.
- The React client reads the cookie and attaches the header automatically on unsafe methods (`src/lib/api.ts`).

## 3. Authorisation (RBAC)

- Roles: `ADMIN`, `MAKER`, `CHECKER`. `requireRole(...)` guards privileged routes; all data routes require an authenticated session.
- **Admin-only:** user management, budget inputs (`GET/PUT /api/settings/budget`), general settings, maintenance rate changes.
- **Admin + Maker:** onboard/edit families, record maintenance payments, submit payment requests and activities, update activity status, mark approved payment requests paid, manually trigger reminders.
- **Checker-only:** approve/reject payment requests and activities. Checkers cannot submit payment requests or activities and cannot mark payments paid.
- **Audit access:** admins and checkers.
- **Segregation of duties:** a payment request's approver can never mark it paid (`403 MAKER_CHECKER_VIOLATION`), independent of role. Creators cannot approve their own submissions because approval is restricted to the `CHECKER` role and checkers cannot create.
- **Administrator self-protection:** admins cannot deactivate themselves (`SELF_DEACTIVATION`) or change their own role (`SELF_ROLE_CHANGE`); they may update their own profile and password through the normal flows.

## 4. Protection of sensitive data

### In transit

- Production is designed to run behind TLS (reverse proxy / load balancer / ingress). `helmet` sets HSTS (`max-age=31536000; includeSubDomains; preload`), `upgrade-insecure-requests`, and secure cookies by default.
- Security headers on every response: strict `Content-Security-Policy` (`default-src 'self'`, no inline or `eval` scripts; inline styles allowed for React style props), `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy: same-origin`, `Cross-Origin-Resource-Policy: same-origin`, `X-Powered-By` removed.
- API responses carry `Cache-Control: no-store` and `Pragma: no-cache`; the service worker never caches `/api/` (NetworkOnly).

### At rest

- **Categorised sensitive PII** — family email (`families.email_enc`), family phone (`families.phone_enc`) and user email (`users.email_enc`) — is encrypted in the application with AES-256-GCM (`server/security.ts`, key from `PII_ENCRYPTION_KEY`).
- Ciphertext format: `enc:v1:<iv-base64>:<auth-tag-base64>:<ciphertext-base64>`. A random 96-bit IV is generated per value, so equal plaintexts produce different ciphertexts; tampering or using the wrong key fails authentication and throws (fail-closed). Decryption of legacy non-prefixed values returns the value unchanged to ease migration.
- **Passwords** are stored only as bcrypt hashes. **Reset/change** updates `password_changed_at`, revoking tokens.
- **Audit logs** store structured metadata (IDs, field names, amounts, statuses) and deliberately avoid raw PII or credentials: family onboarding/updating logs do not contain `email`/`phone`, password reset logs contain no password, and user lists mask/decrypt PII only for authorised API responses.
- **Reminder records** store `recipient_masked` (e.g. `aa**********@example.test`) rather than the full email address. The email body is stored for review and contains family/unit/amount details but not the raw recipient address.
- **Logs** (stdout and `logs/app.log`) record request metadata and masked recipients; they never log request bodies, cookies, `Authorization` headers or passwords.
- **Database and backups** inherit encryption for PII columns. Non-PII operational data (names, units, amounts) remains readable in the database file; protect the volume and backups with OS/cloud disk encryption and access controls.

### Key management

- `PII_ENCRYPTION_KEY` must be a base64-encoded 32-byte key. Production start-up refuses weak or missing keys. Store it in a secrets manager / orchestrator secret, never in the image or repository.
- `JWT_SECRET` must be at least 32 characters in production.
- **Key rotation:** rotating `PII_ENCRYPTION_KEY` currently requires a decrypt-with-old / encrypt-with-new migration because ciphertexts do not record a key ID. Plan a short maintenance window or add a key-ID prefix in a future release; rotate `JWT_SECRET` to invalidate all sessions immediately.

## 5. Input validation and error handling

- Request bodies, query strings and path parameters are validated with Zod schemas (strict types, ranges, date-only formats, category allow-lists, length limits). Validation failures return `400 VALIDATION_ERROR` with field details.
- JSON bodies are capped at 100 KB; malformed JSON returns `400 INVALID_JSON`.
- SQL is parameterised throughout (`better-sqlite3` prepared statements); there is no dynamic SQL string concatenation with user input.
- The central error handler never exposes stack traces or database errors. Unexpected failures are logged server-side with the request ID and returned as `500 INTERNAL_ERROR`.
- Money is integer paise and validated positive; overpayments are rejected with the current balance (`OVERPAYMENT`).

## 6. Audit trail

`audit_logs` captures security and business events with actor, action, entity, summary, JSON details, IP and user agent:

- Authentication: `LOGIN`, `LOGIN_FAILED`, `LOGOUT`, `PASSWORD_CHANGED`, `PASSWORD_CHANGE_FAILED`.
- Users: `USER_CREATED`, `USER_UPDATED`, `USER_PASSWORD_RESET`.
- Families: `FAMILY_ONBOARDED`, `FAMILY_UPDATED`, `FAMILY_STATUS_CHANGED`.
- Maintenance: `PAYMENT_RECORDED`, `MAINTENANCE_RATE_APPLIED`, `REMINDERS_RUN`.
- Settings: `SETTINGS_UPDATED`, `BUDGET_UPDATED`.
- Activities: `ACTIVITY_SUBMITTED`, `ACTIVITY_APPROVED`, `ACTIVITY_REJECTED`, `ACTIVITY_UPDATED`.
- Payment requests: `PAYMENT_REQUEST_SUBMITTED`, `PAYMENT_REQUEST_APPROVED`, `PAYMENT_REQUEST_REJECTED`, `PAYMENT_MARKED_PAID`.

The audit API (`GET /api/audit`) is available to admins and checkers, supports filters (`action`, `entity_type`, `from`, `to`), pagination (`limit` clamped to 250, `offset`) and is read-only — there is no endpoint to modify or delete audit rows. Protect the database volume so the trail remains append-only in practice.

## 7. Remaining operational guidance

- Serve exclusively over HTTPS; terminate TLS at a trusted proxy and keep the app port private.
- Set `METRICS_TOKEN` so `/metrics` is not publicly readable; `/health` and `/ready` intentionally expose only liveness/readiness status.
- Restrict `data/` and `logs/` filesystem permissions to the service account (the container runs as the non-root `esociety` user).
- Use strong, unique `ADMIN_PASSWORD` at first boot; the bootstrap admin should change it after first login (which revokes the bootstrap session).
- Back up the database and test restores; store backups with the same confidentiality controls as the live volume.
- Review `audit_logs` for `LOGIN_FAILED` spikes and unexpected role/admin changes.
- Report security issues privately to the maintainers rather than opening public issues.
