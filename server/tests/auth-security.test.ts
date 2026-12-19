import { afterEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createPiiCipher } from '../security.js';
import {
  TEST_PII_KEY,
  USER_PASSWORD,
  bearerFor,
  createHarness,
  createStaff,
  familyInput,
  login,
  withCsrf,
  type TestHarness,
} from './helpers.js';

const harnesses: TestHarness[] = [];

function harness(options: Parameters<typeof createHarness>[0] = {}): TestHarness {
  const h = createHarness(options);
  harnesses.push(h);
  return h;
}

afterEach(() => {
  while (harnesses.length > 0) harnesses.pop()!.close();
});

function cookieLines(res: request.Response): string[] {
  const raw = res.headers['set-cookie'];
  if (!raw) return [];
  return Array.isArray(raw) ? raw : [String(raw)];
}

describe('PII encryption', () => {
  it('round-trips AES-256-GCM ciphertexts with random IVs and detects tampering', () => {
    const cipher = createPiiCipher(TEST_PII_KEY);
    const a = cipher.encrypt('aarav.sharma@example.test');
    const b = cipher.encrypt('aarav.sharma@example.test');
    expect(a).toMatch(/^enc:v1:/);
    expect(a).not.toBe(b);
    expect(a).not.toContain('aarav');
    expect(cipher.decrypt(a)).toBe('aarav.sharma@example.test');
    expect(cipher.decrypt(b)).toBe('aarav.sharma@example.test');

    // Any bit flip in the authenticated ciphertext, IV or tag must fail closed.
    const parts = a.split(':');
    const data = parts[4]!;
    const tampered = `${parts.slice(0, 4).join(':')}:${(data[0] === 'A' ? 'B' : 'A') + data.slice(1)}`;
    expect(() => cipher.decrypt(tampered)).toThrow();

    const wrongKey = createPiiCipher(Buffer.alloc(32, 9).toString('base64'));
    expect(() => wrongKey.decrypt(a)).toThrow();

    // Non-prefixed legacy values are returned unchanged.
    expect(cipher.decrypt('plain-value')).toBe('plain-value');
  });

  it('handles non-base64 secrets by deriving a key and still decrypts its own output', () => {
    const cipher = createPiiCipher('a-development-secret');
    const token = cipher.encrypt('+91 98765 43210');
    expect(token.startsWith('enc:v1:')).toBe(true);
    expect(cipher.decrypt(token)).toBe('+91 98765 43210');
  });
});

describe('authentication and sessions', () => {
  it('signs in, sets hardened cookies, exposes /me and logs out', async () => {
    const h = harness();
    const staff = createStaff(h);
    const { agent, csrf, res } = await login(h.app, 'admin');

    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({ id: staff.admin.id, username: 'admin', role: 'ADMIN' });
    expect(res.body.csrfToken).toMatch(/^[a-f0-9]{48}$/);
    expect(res.body).not.toHaveProperty('password_hash');

    const cookies = cookieLines(res);
    const tokenCookie = cookies.find((c) => c.startsWith('esociety_token='));
    const csrfCookie = cookies.find((c) => c.startsWith('esociety_csrf='));
    expect(tokenCookie).toBeDefined();
    expect(tokenCookie).toMatch(/HttpOnly/i);
    expect(tokenCookie).toMatch(/SameSite=Strict/i);
    expect(tokenCookie).toMatch(/Path=\//i);
    expect(csrfCookie).toBeDefined();
    expect(csrfCookie).not.toMatch(/HttpOnly/i);
    expect(csrfCookie).toMatch(/SameSite=Strict/i);

    const me = await agent.get('/api/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.user.username).toBe('admin');
    expect(me.body.today).toBe('2026-12-18');
    expect(me.body.csrfToken).toBe(csrf);

    const logout = await withCsrf(agent.post('/api/auth/logout'), csrf);
    expect(logout.status).toBe(200);
    const actions = (h.db.prepare('SELECT action FROM audit_logs ORDER BY id').all() as Array<{ action: string }>).map(
      (r) => r.action,
    );
    expect(actions).toContain('LOGIN');
    expect(actions).toContain('LOGOUT');
    expect((await agent.get('/api/auth/me')).status).toBe(401);
  });

  it('gives identical errors for unknown users and wrong passwords and audits failures', async () => {
    const h = harness();
    createStaff(h);
    const badPass = await request(h.app).post('/api/auth/login').send({ username: 'admin', password: 'wrong-password' });
    const badUser = await request(h.app).post('/api/auth/login').send({ username: 'nobody', password: 'wrong-password' });

    expect(badPass.status).toBe(401);
    expect(badUser.status).toBe(401);
    expect(badPass.body).toMatchObject({ error: 'Invalid username or password.', code: 'INVALID_CREDENTIALS' });
    expect(badUser.body).toMatchObject({ error: 'Invalid username or password.', code: 'INVALID_CREDENTIALS' });
    expect(cookieLines(badPass).some((c) => c.startsWith('esociety_token='))).toBe(false);

    const failed = h.db
      .prepare(`SELECT username, user_id, entity_id FROM audit_logs WHERE action = 'LOGIN_FAILED'`)
      .all() as Array<{
      username: string;
      user_id: number | null;
      entity_id: string | null;
    }>;
    expect(failed).toHaveLength(2);
    expect(failed.map((f) => f.username).sort()).toEqual(['admin', 'nobody']);
    // Failed logins are unauthenticated events (no actor), but they record which
    // existing account was targeted so administrators can spot credential stuffing.
    const adminRow = h.db.prepare(`SELECT id FROM users WHERE username = 'admin'`).get() as { id: number };
    const targeted = failed.find((f) => f.username === 'admin')!;
    expect(targeted.user_id).toBeNull();
    expect(targeted.entity_id).toBe(String(adminRow.id));
    const unknown = failed.find((f) => f.username === 'nobody')!;
    expect(unknown.user_id).toBeNull();
    expect(unknown.entity_id).toBeNull();
  });

  it('rejects logins for inactive accounts and invalid payloads', async () => {
    const h = harness();
    createStaff(h);
    const disabled = await request(h.app)
      .post('/api/auth/login')
      .send({ username: 'admin', password: 'not-the-password' });
    expect(disabled.status).toBe(401);

    const missing = await request(h.app).post('/api/auth/login').send({ username: 'admin' });
    expect(missing.status).toBe(400);
    expect(missing.body.code).toBe('VALIDATION_ERROR');

    h.db.prepare(`UPDATE users SET is_active = 0 WHERE username = 'admin'`).run();
    const inactive = await request(h.app).post('/api/auth/login').send({ username: 'admin', password: USER_PASSWORD });
    expect(inactive.status).toBe(401);
  });

  it('requires a matching CSRF header only for cookie-authenticated writes', async () => {
    const h = harness();
    const staff = createStaff(h);
    const { agent, csrf } = await login(h.app, 'admin');

    const noHeader = await agent.post('/api/families').send(familyInput());
    expect(noHeader.status).toBe(403);
    expect(noHeader.body.code).toBe('CSRF_FAILED');

    const wrongHeader = await agent.post('/api/families').set('X-CSRF-Token', 'not-the-token').send(familyInput());
    expect(wrongHeader.status).toBe(403);
    expect(wrongHeader.body.code).toBe('CSRF_FAILED');

    // Safe methods do not need a CSRF token.
    expect((await agent.get('/api/families')).status).toBe(200);

    const ok = await withCsrf(agent.post('/api/families'), csrf).send(familyInput());
    expect(ok.status).toBe(201);

    // Bearer-token API clients are not vulnerable to CSRF and do not need the header.
    const bearer = bearerFor(h, staff.admin);
    const viaBearer = await request(h.app)
      .post('/api/families')
      .set('Authorization', bearer)
      .send(familyInput({ unit_no: 'A-102', email: 'second@example.test' }));
    expect(viaBearer.status).toBe(201);
  });

  it('rejects missing, malformed, expired and tampered tokens with 401', async () => {
    const h = harness();
    const staff = createStaff(h);
    const noAuth = await request(h.app).get('/api/families');
    expect(noAuth.status).toBe(401);

    const garbage = await request(h.app).get('/api/families').set('Authorization', 'Bearer not.a.jwt');
    expect(garbage.status).toBe(401);

    const expired = bearerFor(h, staff.admin, '-1s');
    const expiredRes = await request(h.app).get('/api/families').set('Authorization', expired);
    expect(expiredRes.status).toBe(401);
    expect(expiredRes.body.code).toBe('UNAUTHENTICATED');

    // A token signed with another secret must be rejected.
    const foreign = await request(h.app)
      .get('/api/families')
      .set('Authorization', bearerFor({ ...h, config: { ...h.config, jwtSecret: 'another-secret-'.repeat(4) } }, staff.admin));
    expect(foreign.status).toBe(401);
  });
});

describe('session revocation and account management', () => {
  it('revokes existing sessions on self-service password change and enforces policy', async () => {
    const h = harness();
    createStaff(h);
    const first = await login(h.app, 'maker');
    expect(first.res.status).toBe(200);
    const oldBearer = bearerFor(h, { id: first.res.body.user.id });

    const wrongCurrent = await withCsrf(first.agent.post('/api/auth/change-password'), first.csrf).send({
      current_password: 'wrong',
      new_password: 'BrandNew!2026',
    });
    expect(wrongCurrent.status).toBe(400);
    expect(wrongCurrent.body.code).toBe('INVALID_CURRENT_PASSWORD');

    const weak = await withCsrf(first.agent.post('/api/auth/change-password'), first.csrf).send({
      current_password: USER_PASSWORD,
      new_password: 'weak',
    });
    expect(weak.status).toBe(400);
    expect(weak.body.code).toBe('WEAK_PASSWORD');

    const reused = await withCsrf(first.agent.post('/api/auth/change-password'), first.csrf).send({
      current_password: USER_PASSWORD,
      new_password: USER_PASSWORD,
    });
    expect(reused.status).toBe(400);
    expect(reused.body.code).toBe('PASSWORD_REUSED');

    const changed = await withCsrf(first.agent.post('/api/auth/change-password'), first.csrf).send({
      current_password: USER_PASSWORD,
      new_password: 'BrandNew!2026',
    });
    expect(changed.status).toBe(200);
    expect(changed.body).toMatchObject({ ok: true, reauthenticate: true });

    // The cookie session is cleared and the previously issued token is revoked,
    // even when the change happens within the same wall-clock second.
    expect((await first.agent.get('/api/auth/me')).status).toBe(401);
    const oldTokenTry = await request(h.app).get('/api/auth/me').set('Authorization', oldBearer);
    expect(oldTokenTry.status).toBe(401);
    expect(oldTokenTry.body.code).toBe('SESSION_REVOKED');

    expect((await login(h.app, 'maker', USER_PASSWORD)).res.status).toBe(401);
    const fresh = await login(h.app, 'maker', 'BrandNew!2026');
    expect(fresh.res.status).toBe(200);
    expect((await fresh.agent.get('/api/auth/me')).status).toBe(200);

    const auditActions = (h.db.prepare('SELECT action FROM audit_logs').all() as Array<{ action: string }>).map(
      (r) => r.action,
    );
    expect(auditActions).toContain('PASSWORD_CHANGE_FAILED');
    expect(auditActions).toContain('PASSWORD_CHANGED');
  });

  it('blocks deactivated accounts immediately, including already-issued tokens', async () => {
    const h = harness();
    const staff = createStaff(h);
    const session = await login(h.app, 'maker');
    expect(session.res.status).toBe(200);
    const token = bearerFor(h, staff.maker);

    const admin = await login(h.app, 'admin');
    const deactivated = await withCsrf(admin.agent.patch(`/api/users/${staff.maker.id}`), admin.csrf).send({
      is_active: false,
    });
    expect(deactivated.status).toBe(200);
    expect(deactivated.body.user.is_active).toBe(false);

    const byCookie = await session.agent.get('/api/auth/me');
    expect(byCookie.status).toBe(401);
    expect(byCookie.body.code).toBe('ACCOUNT_INACTIVE');
    const byBearer = await request(h.app).get('/api/auth/me').set('Authorization', token);
    expect(byBearer.status).toBe(401);
    const retryLogin = await login(h.app, 'maker');
    expect(retryLogin.res.status).toBe(401);
  });

  it('revokes a target user’s sessions when an administrator resets their password', async () => {
    const h = harness();
    const staff = createStaff(h);
    const makerSession = await login(h.app, 'maker');
    expect(makerSession.res.status).toBe(200);
    const admin = await login(h.app, 'admin');

    const reset = await withCsrf(admin.agent.patch(`/api/users/${staff.maker.id}`), admin.csrf).send({
      password: 'ResetPass!2026',
    });
    expect(reset.status).toBe(200);
    expect(reset.body.user).not.toHaveProperty('password_hash');

    const stale = await makerSession.agent.get('/api/auth/me');
    expect(stale.status).toBe(401);
    expect(stale.body.code).toBe('SESSION_REVOKED');
    expect((await login(h.app, 'maker')).res.status).toBe(401);
    expect((await login(h.app, 'maker', 'ResetPass!2026')).res.status).toBe(200);

    const actions = (h.db.prepare('SELECT action FROM audit_logs').all() as Array<{ action: string }>).map(
      (r) => r.action,
    );
    expect(actions).toContain('USER_PASSWORD_RESET');
    expect(actions).toContain('USER_UPDATED');
  });

  it('prevents administrators from locking themselves out or changing their own role', async () => {
    const h = harness();
    const staff = createStaff(h);
    const admin = await login(h.app, 'admin');

    const selfDeactivate = await withCsrf(admin.agent.patch(`/api/users/${staff.admin.id}`), admin.csrf).send({
      is_active: false,
    });
    expect(selfDeactivate.status).toBe(400);
    expect(selfDeactivate.body.code).toBe('SELF_DEACTIVATION');

    const selfRole = await withCsrf(admin.agent.patch(`/api/users/${staff.admin.id}`), admin.csrf).send({
      role: 'MAKER',
    });
    expect(selfRole.status).toBe(400);
    expect(selfRole.body.code).toBe('SELF_ROLE_CHANGE');

    const selfProfile = await withCsrf(admin.agent.patch(`/api/users/${staff.admin.id}`), admin.csrf).send({
      full_name: 'Renamed Administrator',
    });
    expect(selfProfile.status).toBe(200);
    expect(selfProfile.body.user.full_name).toBe('Renamed Administrator');
  });
});

describe('authorisation, PII at rest and user administration', () => {
  it('restricts user administration to admins and validates new accounts', async () => {
    const h = harness();
    const staff = createStaff(h);
    for (const username of ['maker', 'checker'] as const) {
      const session = await login(h.app, username);
      const forbidden = await session.agent.get('/api/users');
      expect(forbidden.status).toBe(403);
      expect(forbidden.body.code).toBe('FORBIDDEN');
    }

    const admin = await login(h.app, 'admin');
    const list = await admin.agent.get('/api/users');
    expect(list.status).toBe(200);
    expect(list.body.users).toHaveLength(3);
    expect(list.body.users.map((u: { username: string }) => u.username).sort()).toEqual(['admin', 'checker', 'maker']);
    // Emails are stored encrypted but returned decrypted to administrators.
    expect(list.body.users.find((u: { username: string }) => u.username === 'maker').email).toBe('maker@example.test');

    const weak = await withCsrf(admin.agent.post('/api/users'), admin.csrf).send({
      username: 'newmaker',
      full_name: 'New Maker',
      email: 'new.maker@example.test',
      role: 'MAKER',
      password: 'password',
    });
    expect(weak.status).toBe(400);
    expect(weak.body.code).toBe('WEAK_PASSWORD');

    const duplicate = await withCsrf(admin.agent.post('/api/users'), admin.csrf).send({
      username: 'maker',
      full_name: 'Clone',
      email: 'clone@example.test',
      role: 'MAKER',
      password: 'Str0ng!Passw0rd',
    });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.code).toBe('USERNAME_EXISTS');

    const created = await withCsrf(admin.agent.post('/api/users'), admin.csrf).send({
      username: 'auditor',
      full_name: 'External Auditor',
      email: 'auditor@example.test',
      role: 'CHECKER',
      password: 'Str0ng!Passw0rd',
    });
    expect(created.status).toBe(201);
    expect(created.body.user).toMatchObject({ username: 'auditor', role: 'CHECKER', is_active: true });

    // New accounts are created with a modern hash and encrypted email.
    const raw = h.db.prepare(`SELECT password_hash, email_enc FROM users WHERE username = 'auditor'`).get() as {
      password_hash: string;
      email_enc: string;
    };
    expect(raw.password_hash).toMatch(/^\$2[aby]\$/);
    expect(raw.password_hash).not.toContain('Str0ng!Passw0rd');
    expect(raw.email_enc.startsWith('enc:v1:')).toBe(true);
    expect(raw.email_enc).not.toContain('auditor@example.test');

    // The new account can sign in.
    expect((await login(h.app, 'auditor', 'Str0ng!Passw0rd')).res.status).toBe(200);
    void staff;
  });

  it('encrypts family email and phone at rest, returns them to authorised users and keeps them out of audit logs', async () => {
    const h = harness();
    createStaff(h);
    const admin = await login(h.app, 'admin');
    const input = familyInput({ email: 'sensitive.family@example.test', phone: '+91 90000 12345' });
    const created = await withCsrf(admin.agent.post('/api/families'), admin.csrf).send(input);
    expect(created.status).toBe(201);
    expect(created.body.family).toMatchObject({ email: input.email, phone: input.phone, unit_no: 'A-101' });

    const another = familyInput({
      unit_no: 'A-102',
      email: input.email,
      phone: '+91 90000 99999',
      family_name: 'Second Family',
      primary_contact: 'Second Contact',
    });
    expect((await withCsrf(admin.agent.post('/api/families'), admin.csrf).send(another)).status).toBe(201);

    const raw = h.db.prepare('SELECT email_enc, phone_enc FROM families ORDER BY id').all() as Array<{
      email_enc: string;
      phone_enc: string;
    }>;
    expect(raw).toHaveLength(2);
    for (const row of raw) {
      expect(row.email_enc).toMatch(/^enc:v1:/);
      expect(row.phone_enc).toMatch(/^enc:v1:/);
      expect(row.email_enc).not.toContain('sensitive.family@example.test');
      expect(row.phone_enc).not.toContain('90000');
    }
    // Same plaintext encrypts to different ciphertexts (unique IVs).
    expect(raw[0]!.email_enc).not.toBe(raw[1]!.email_enc);

    const listed = await admin.agent.get('/api/families');
    const shown = listed.body.families.find((f: { unit_no: string }) => f.unit_no === 'A-101');
    expect(shown.email).toBe(input.email);
    expect(shown.phone).toBe(input.phone);

    // Audit log rows must never contain the raw email or phone values.
    const auditDump = JSON.stringify(h.db.prepare('SELECT * FROM audit_logs').all());
    expect(auditDump).not.toContain('sensitive.family@example.test');
    expect(auditDump).not.toContain('90000 12345');
    expect(auditDump).toContain('FAMILY_ONBOARDED');
    // Logs written to the database also avoid raw request payloads.
    const onboardAudit = h.db
      .prepare(`SELECT details FROM audit_logs WHERE action = 'FAMILY_ONBOARDED' ORDER BY id LIMIT 1`)
      .get() as { details: string };
    expect(JSON.parse(onboardAudit.details)).not.toHaveProperty('email');
    expect(JSON.parse(onboardAudit.details)).not.toHaveProperty('phone');
  });

  it('allows makers and checkers to read shared data but not admin-only settings', async () => {
    const h = harness();
    createStaff(h);
    const maker = await login(h.app, 'maker');
    const checker = await login(h.app, 'checker');

    for (const session of [maker, checker]) {
      expect((await session.agent.get('/api/families')).status).toBe(200);
      expect((await session.agent.get('/api/settings')).status).toBe(200);
      // Sensitive budget inputs are restricted to administrators.
      expect((await session.agent.get('/api/settings/budget')).status).toBe(403);
    }
    const forbiddenRate = await withCsrf(maker.agent.post('/api/settings/maintenance-rate'), maker.csrf).send({
      monthly_maintenance_paise: 1_000_000,
    });
    expect(forbiddenRate.status).toBe(403);
    expect(forbiddenRate.body.code).toBe('FORBIDDEN');
  });
});

describe('HTTP hardening, request tracing and rate limits', () => {
  it('sets security headers, no-store caching on APIs and echoes validated request ids', async () => {
    const h = harness();
    const supplied = await request(h.app).get('/health').set('X-Request-ID', 'trace-abc-12345');
    expect(supplied.status).toBe(200);
    expect(supplied.headers['x-request-id']).toBe('trace-abc-12345');
    expect(supplied.headers['x-powered-by']).toBeUndefined();
    expect(supplied.headers['content-security-policy']).toContain("default-src 'self'");
    expect(supplied.headers['content-security-policy']).toContain("script-src 'self'");
    expect(supplied.headers['content-security-policy']).not.toContain("'unsafe-eval'");
    expect(supplied.headers['x-content-type-options']).toBe('nosniff');
    expect(supplied.headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(supplied.headers['referrer-policy']).toBe('same-origin');

    // Untrusted request ids (too short / containing spaces) are replaced with a UUID.
    const rejected = await request(h.app).get('/health').set('X-Request-ID', 'bad id');
    expect(rejected.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);

    const api = await request(h.app).get('/api/families');
    expect(api.status).toBe(401);
    expect(api.headers['cache-control']).toBe('no-store');
    expect(api.headers['pragma']).toBe('no-cache');
    expect(api.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    // Errors are normalised and never leak internals.
    expect(api.body).toEqual({ error: 'Please sign in to continue.', code: 'UNAUTHENTICATED' });
  });

  it('rate limits repeated failed logins and returns 429 with a stable code', async () => {
    const h = harness({ config: { loginRateLimitMax: 3 } });
    createStaff(h);
    for (let i = 0; i < 3; i += 1) {
      const attempt = await request(h.app).post('/api/auth/login').send({ username: 'admin', password: 'wrong' });
      expect(attempt.status).toBe(401);
    }
    const blocked = await request(h.app).post('/api/auth/login').send({ username: 'admin', password: 'wrong' });
    expect(blocked.status).toBe(429);
    expect(blocked.body.code).toBe('RATE_LIMITED');
    expect(blocked.headers['ratelimit-limit']).toBe('3');
  });

  it('rate limits the broader API independently of login', async () => {
    const h = harness({ config: { apiRateLimitMax: 4 } });
    createStaff(h);
    for (let i = 0; i < 4; i += 1) {
      expect((await request(h.app).get('/api/families')).status).toBe(401);
    }
    const blocked = await request(h.app).get('/api/families');
    expect(blocked.status).toBe(429);
    expect(blocked.body.code).toBe('RATE_LIMITED');
  });
});
