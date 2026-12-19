import { afterEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import {
  USER_PASSWORD,
  createHarness,
  createStaff,
  login,
  onboardFamily,
  withCsrf,
  type TestHarness,
} from './helpers.js';

const harnesses: TestHarness[] = [];

function harness(options: Parameters<typeof createHarness>[0] = {}): TestHarness {
  const h = createHarness({ now: '2026-12-18T06:00:00.000Z', ...options });
  harnesses.push(h);
  return h;
}

afterEach(() => {
  while (harnesses.length > 0) harnesses.pop()!.close();
});

describe('budget calculator and settings', () => {
  it('suggests monthly maintenance from the funding gap and keeps budget inputs private', async () => {
    const h = harness();
    createStaff(h);
    const admin = await login(h.app, 'admin');
    const maker = await login(h.app, 'maker');

    // 24 active families, matching the seeded size.
    for (let i = 1; i <= 24; i += 1) {
      await onboardFamily(admin, {
        unit_no: `T-${String(i).padStart(3, '0')}`,
        email: `resident${i}@example.test`,
        phone: `+91 90000 ${String(10_000 + i)}`,
      });
    }

    const budget = await admin.agent.get('/api/settings/budget');
    expect(budget.status).toBe(200);
    expect(budget.body.settings).toMatchObject({
      society_name: 'Green Meadows Residency',
      monthly_maintenance_paise: 1_130_000,
      fine_paise: 10_000,
      due_day: 10,
      reminder_start_day: 5,
      reminder_end_day: 10,
      currency: 'INR',
    });
    expect(budget.body.budget).toMatchObject({
      active_families: 24,
      corpus_funds_paise: 120_000_000,
      cash_in_hand_paise: 35_000_000,
      planned_annual_expenses_paise: 480_000_000,
      available_funds_paise: 155_000_000,
      funding_gap_paise: 325_000_000,
      monthly_requirement_paise: 27_083_333,
      raw_per_family_paise: 1_128_472,
      suggested_monthly_paise: 1_130_000,
      current_monthly_paise: 1_130_000,
    });
    expect(budget.body.budget.formula_note).toContain('Funding gap');
    expect(budget.body.budget.formula_note).toContain('rounded up to the nearest ₹100');

    // Public settings intentionally omit the sensitive corpus/cash/expense inputs.
    const publicSettings = await maker.agent.get('/api/settings');
    expect(publicSettings.status).toBe(200);
    expect(publicSettings.body.settings).not.toHaveProperty('corpus_funds_paise');
    expect(publicSettings.body.settings).not.toHaveProperty('cash_in_hand_paise');
    expect(publicSettings.body.settings).not.toHaveProperty('planned_annual_expenses_paise');

    // Makers and checkers cannot change budget assumptions.
    const forbidden = await withCsrf(maker.agent.put('/api/settings/budget'), maker.csrf).send({
      corpus_funds_paise: 10_000_000,
      cash_in_hand_paise: 5_000_000,
      planned_annual_expenses_paise: 60_000_000,
    });
    expect(forbidden.status).toBe(403);

    // New assumptions: gap ₹45,000 → ₹3,75,000/month → ₹15,625/family → rounded up to ₹16,000.
    const updated = await withCsrf(admin.agent.put('/api/settings/budget'), admin.csrf).send({
      corpus_funds_paise: 10_000_000,
      cash_in_hand_paise: 5_000_000,
      planned_annual_expenses_paise: 60_000_000,
    });
    expect(updated.status).toBe(200);
    expect(updated.body.budget).toMatchObject({
      available_funds_paise: 15_000_000,
      funding_gap_paise: 45_000_000,
      monthly_requirement_paise: 3_750_000,
      raw_per_family_paise: 156_250,
      suggested_monthly_paise: 160_000,
      current_monthly_paise: 1_130_000,
    });
    expect(updated.body.message).toContain('Budget assumptions saved');

    // When reserves already cover the plan, the gap and suggestion floor at zero.
    const covered = await withCsrf(admin.agent.put('/api/settings/budget'), admin.csrf).send({
      corpus_funds_paise: 100_000_000,
      cash_in_hand_paise: 100_000_000,
      planned_annual_expenses_paise: 50_000_000,
    });
    expect(covered.status).toBe(200);
    expect(covered.body.budget).toMatchObject({
      available_funds_paise: 200_000_000,
      funding_gap_paise: 0,
      monthly_requirement_paise: 0,
      raw_per_family_paise: 0,
      suggested_monthly_paise: 0,
    });

    for (const bad of [
      { corpus_funds_paise: -1, cash_in_hand_paise: 0, planned_annual_expenses_paise: 0 },
      { corpus_funds_paise: 1.5, cash_in_hand_paise: 0, planned_annual_expenses_paise: 0 },
      { corpus_funds_paise: 0, cash_in_hand_paise: '0', planned_annual_expenses_paise: 0 },
    ]) {
      const res = await withCsrf(admin.agent.put('/api/settings/budget'), admin.csrf).send(bad);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('VALIDATION_ERROR');
    }

    const actions = h.db
      .prepare(`SELECT details FROM audit_logs WHERE action = 'BUDGET_UPDATED' ORDER BY id`)
      .all() as Array<{ details: string }>;
    expect(actions).toHaveLength(2);
    expect(JSON.parse(actions[0]!.details)).toMatchObject({ suggested_monthly_paise: 160_000 });
  });

  it('updates the society profile with validation and auditing', async () => {
    const h = harness();
    createStaff(h);
    const admin = await login(h.app, 'admin');
    const maker = await login(h.app, 'maker');

    const updated = await withCsrf(admin.agent.put('/api/settings/general'), admin.csrf).send({
      society_name: 'Lakeview Residency',
    });
    expect(updated.status).toBe(200);
    expect(updated.body.settings.society_name).toBe('Lakeview Residency');
    expect(updated.body.message).toBe('Society profile updated.');

    const blank = await withCsrf(admin.agent.put('/api/settings/general'), admin.csrf).send({ society_name: ' ' });
    expect(blank.status).toBe(400);
    expect(blank.body.code).toBe('VALIDATION_ERROR');

    const forbidden = await withCsrf(maker.agent.put('/api/settings/general'), maker.csrf).send({
      society_name: 'Maker Society',
    });
    expect(forbidden.status).toBe(403);

    const persisted = h.db.prepare('SELECT value FROM settings WHERE key = ?').get('society_name') as { value: string };
    expect(persisted.value).toBe('Lakeview Residency');
    const audit = h.db.prepare(`SELECT summary FROM audit_logs WHERE action = 'SETTINGS_UPDATED'`).get() as {
      summary: string;
    };
    expect(audit.summary).toContain('Lakeview Residency');
  });
});

describe('health, readiness and Prometheus metrics', () => {
  it('exposes liveness, readiness and unauthenticated metrics when no token is configured', async () => {
    const h = harness();
    const health = await request(h.app).get('/health');
    expect(health.status).toBe(200);
    expect(health.body).toMatchObject({ status: 'ok', service: 'esociety-api' });
    expect(typeof health.body.uptime_seconds).toBe('number');
    expect(new Date(health.body.timestamp).toString()).not.toBe('Invalid Date');

    const ready = await request(h.app).get('/ready');
    expect(ready.status).toBe(200);
    expect(ready.body).toMatchObject({ status: 'ready', database: 'ok' });

    const metrics = await request(h.app).get('/metrics');
    expect(metrics.status).toBe(200);
    expect(metrics.headers['content-type']).toContain('text/plain');
    expect(metrics.text).toContain('esociety_uptime_seconds');
    expect(metrics.text).toContain('esociety_process_resident_memory_bytes');
    expect(metrics.text).toContain('esociety_http_requests_total{method="GET",route="/health",status="200"} 1');
    expect(metrics.text).toContain('esociety_pending_payment_approvals 0');
    expect(metrics.text).toContain('esociety_pending_activity_approvals 0');
    // Numbered path segments are normalised to keep metric cardinality bounded.
    await request(h.app).get('/api/families/12345');
    const after = await request(h.app).get('/metrics');
    expect(after.text).toContain('route="/api/families/:id"');
    expect(after.text).not.toContain('12345');
  });

  it('requires a matching bearer token for metrics when METRICS_TOKEN is configured', async () => {
    const h = harness({ config: { metricsToken: 'metrics-secret-token-0123456789' } });
    expect((await request(h.app).get('/health')).status).toBe(200);
    expect((await request(h.app).get('/metrics')).status).toBe(401);
    const wrong = await request(h.app).get('/metrics').set('Authorization', 'Bearer wrong-token');
    expect(wrong.status).toBe(401);
    expect(wrong.body.code).toBe('UNAUTHENTICATED');

    const ok = await request(h.app).get('/metrics').set('Authorization', 'Bearer metrics-secret-token-0123456789');
    expect(ok.status).toBe(200);
    expect(ok.text).toContain('esociety_uptime_seconds');
  });
});

describe('audit trail API', () => {
  it('lets admins and checkers read the audit trail with filters and pagination, but not makers', async () => {
    const h = harness();
    createStaff(h);
    const admin = await login(h.app, 'admin');
    const checker = await login(h.app, 'checker');
    const maker = await login(h.app, 'maker');

    const forbidden = await maker.agent.get('/api/audit');
    expect(forbidden.status).toBe(403);
    expect(forbidden.body.code).toBe('FORBIDDEN');

    for (let i = 1; i <= 3; i += 1) {
      await onboardFamily(admin, {
        unit_no: `L-${100 + i}`,
        email: `audit.family${i}@example.test`,
      });
    }

    const all = await checker.agent.get('/api/audit');
    expect(all.status).toBe(200);
    expect(all.body.limit).toBe(100);
    expect(all.body.offset).toBe(0);
    expect(all.body.total).toBeGreaterThanOrEqual(6); // 3 logins + 3 onboardings
    expect(all.body.logs.length).toBe(Math.min(100, all.body.total));
    expect(all.body.actions).toContain('LOGIN');
    expect(all.body.actions).toContain('FAMILY_ONBOARDED');
    // Newest first.
    for (let i = 1; i < all.body.logs.length; i += 1) {
      expect(all.body.logs[i - 1].id).toBeGreaterThan(all.body.logs[i].id);
    }
    // Audit rows never include credentials, tokens or raw family PII.
    const dump = JSON.stringify(all.body);
    for (const secret of ['audit.family1@example.test', 'password_hash', USER_PASSWORD]) {
      expect(dump).not.toContain(secret);
    }

    const logins = await admin.agent.get('/api/audit?action=LOGIN');
    expect(logins.status).toBe(200);
    expect(logins.body.total).toBe(3);
    expect(logins.body.logs.every((l: { action: string; entity_type: string }) => l.action === 'LOGIN' && l.entity_type === 'user')).toBe(true);
    expect(logins.body.actions).toContain('FAMILY_ONBOARDED'); // actions list is global for filter menus

    const onboarded = await admin.agent.get('/api/audit?action=FAMILY_ONBOARDED');
    expect(onboarded.body.total).toBe(3);
    expect(onboarded.body.logs[0]).toMatchObject({
      username: 'admin',
      full_name: 'Admin Tester',
      entity_type: 'family',
      action: 'FAMILY_ONBOARDED',
      ip_address: expect.any(String),
    });
    expect(onboarded.body.logs[0].summary).toMatch(/^Onboarded unit L-10[123]$/);

    const byEntity = await admin.agent.get('/api/audit?entity_type=user&action=LOGIN');
    expect(byEntity.body.logs.every((l: { entity_type: string }) => l.entity_type === 'user')).toBe(true);

    // Date filters operate in UTC over the fixed clock (2026-12-18T06:00:00Z).
    const sameDay = await admin.agent.get('/api/audit?from=2026-12-18&to=2026-12-18');
    expect(sameDay.body.total).toBe(all.body.total);
    expect((await admin.agent.get('/api/audit?from=2026-12-19')).body.total).toBe(0);
    expect((await admin.agent.get('/api/audit?to=2026-12-17')).body.total).toBe(0);
    expect((await admin.agent.get('/api/audit?from=2026-12-18&to=2026-12-18&action=LOGIN')).body.total).toBe(3);
    for (const bad of ['from=18-12-2026', 'to=2026-02-30']) {
      const res = await admin.agent.get(`/api/audit?${bad}`);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('VALIDATION_ERROR');
    }

    // Pagination and limit clamping.
    const page1 = await admin.agent.get('/api/audit?limit=2&offset=0');
    expect(page1.body.logs).toHaveLength(2);
    expect(page1.body.limit).toBe(2);
    const page2 = await admin.agent.get('/api/audit?limit=2&offset=2');
    expect(page2.body.logs).toHaveLength(2);
    expect(page2.body.logs[0].id).toBeLessThan(page1.body.logs[1].id);
    expect(page2.body.total).toBe(page1.body.total);
    expect((await admin.agent.get('/api/audit?limit=1000')).body.limit).toBe(250);
    expect((await admin.agent.get('/api/audit?limit=0')).body.limit).toBe(1);
    expect((await admin.agent.get('/api/audit?offset=-5&limit=1')).body.offset).toBe(0);
  });

  it('records user administration events with the acting administrator', async () => {
    const h = harness();
    createStaff(h);
    const admin = await login(h.app, 'admin');

    const created = await withCsrf(admin.agent.post('/api/users'), admin.csrf).send({
      username: 'newchecker',
      full_name: 'New Checker',
      email: 'new.checker@example.test',
      role: 'CHECKER',
      password: 'Str0ng!Passw0rd',
    });
    expect(created.status).toBe(201);
    const updated = await withCsrf(admin.agent.patch(`/api/users/${created.body.user.id}`), admin.csrf).send({
      role: 'MAKER',
      full_name: 'Promoted Maker',
    });
    expect(updated.status).toBe(200);
    expect(updated.body.user).toMatchObject({ role: 'MAKER', full_name: 'Promoted Maker' });

    const logs = await admin.agent.get('/api/audit?entity_type=user&action=USER_UPDATED');
    expect(logs.status).toBe(200);
    expect(logs.body.total).toBe(1);
    expect(logs.body.logs[0]).toMatchObject({ username: 'admin', full_name: 'Admin Tester', action: 'USER_UPDATED' });
    const details = JSON.parse(logs.body.logs[0].details) as { username: string; changed_fields: string[] };
    expect(details.username).toBe('newchecker');
    expect(details.changed_fields).toEqual(['full_name', 'role']);
    // Passwords are never written to audit details.
    expect(logs.body.logs[0].details).not.toContain('Str0ng!Passw0rd');
  });
});
