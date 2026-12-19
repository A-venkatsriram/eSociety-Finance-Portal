import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  createHarness,
  createStaff,
  login,
  onboardFamily,
  withCsrf,
  type LoggedIn,
  type TestHarness,
} from './helpers.js';

const BASE = 1_130_000;
const FINE = 10_000;

function sum(rows: Array<{ total: number }>): number {
  return rows.reduce((acc, row) => acc + row.total, 0);
}

async function pay(session: LoggedIn, body: Record<string, unknown>) {
  return withCsrf(session.agent.post('/api/maintenance/payments'), session.csrf).send({
    mode: 'UPI',
    reference: 'UTR-REPORT-1',
    ...body,
  });
}

describe('reports over the seeded demo database (as of 18 Dec 2026)', () => {
  let h: TestHarness;
  let adminSession: LoggedIn;
  let makerSession: LoggedIn;

  beforeAll(async () => {
    h = createHarness({ seed: true, now: '2026-12-18T06:00:00.000Z' });
    adminSession = await login(h.app, 'admin', 'Admin@123');
    makerSession = await login(h.app, 'maker', 'Maker@123');
    expect(adminSession.res.status).toBe(200);
    expect(makerSession.res.status).toBe(200);
  });

  afterAll(() => {
    h.close();
  });

  it('serves a consistent dashboard with trend, budget utilisation and pending approvals', async () => {
    const res = await makerSession.agent.get('/api/dashboard');
    expect(res.status).toBe(200);
    const d = res.body;
    expect(d).toMatchObject({
      as_of: '2026-12-18',
      period: '2026-12',
      period_label: 'Dec 2026',
      society_name: 'Green Meadows Residency',
    });

    // Maintenance summary arithmetic for December.
    const m = d.maintenance;
    expect(m.families).toBe(24);
    expect(m.paid_families + m.defaulter_families + m.pending_families + m.partial_families).toBe(24);
    expect(m.base_billed_paise).toBe(24 * BASE);
    expect(m.total_billed_paise).toBe(m.base_billed_paise + m.fines_paise);
    expect(m.collected_paise).toBe(m.base_collected_paise + m.fine_collected_paise);
    expect(m.collected_paise + m.outstanding_paise).toBe(m.total_billed_paise);
    expect(m.collection_rate_pct).toBe(Math.round((m.collected_paise / m.total_billed_paise) * 1000) / 10);
    // 3 families are still unpaid (defaulter), while 3 others paid late and
    // settled the fine: 6 fines were levied in December and 3 were collected.
    expect(m.paid_families).toBe(21);
    expect(m.defaulter_families).toBe(3);
    expect(m.fines_paise).toBe(6 * FINE);
    expect(m.fine_collected_paise).toBe(3 * FINE);
    expect(d.details).toEqual({
      paid_paise: m.collected_paise,
      pending_paise: m.outstanding_paise,
      fine_collected_paise: m.fine_collected_paise,
    });

    // Financial year figures reconcile with the ledger tables.
    const fyIncome = (
      h.db
        .prepare(`SELECT COALESCE(SUM(amount_paise), 0) AS total FROM maintenance_payments WHERE paid_on BETWEEN ? AND ?`)
        .get('2026-04-01', '2026-12-18') as { total: number }
    ).total;
    const fySpending = (
      h.db
        .prepare(
          `SELECT COALESCE(SUM(request_amount_paise), 0) AS total FROM payment_requests
           WHERE status = 'PAID' AND paid_at BETWEEN ? AND ?`,
        )
        .get('2026-04-01', '2026-12-18') as { total: number }
    ).total;
    expect(d.financial).toMatchObject({
      fy: '2026-27',
      fy_start_date: '2026-04-01',
      fy_end_date: '2027-03-31',
      fy_income_paise: fyIncome,
      fy_spending_paise: fySpending,
      fy_net_paise: fyIncome - fySpending,
    });
    expect(d.financial.plan_utilization_pct).toBe(Math.round((fySpending / 480_000_000) * 1000) / 10);

    // Spending by category reconciles with FY spending.
    expect(d.spending_by_category.length).toBeGreaterThan(3);
    expect(d.spending_by_category.reduce((acc: number, c: { total_paise: number }) => acc + c.total_paise, 0)).toBe(
      fySpending,
    );
    for (const category of d.spending_by_category) {
      expect(category.share_pct).toBe(Math.round((category.total_paise / fySpending) * 1000) / 10);
    }

    // Six-month trend ending in the selected period.
    expect(d.trend.map((t: { period: string }) => t.period)).toEqual([
      '2026-07',
      '2026-08',
      '2026-09',
      '2026-10',
      '2026-11',
      '2026-12',
    ]);
    expect(d.trend[5].label).toBe('Dec 2026');
    expect(d.trend[5].collected_paise).toBe(m.collected_paise);

    // Recent payments, defaulters and upcoming payables.
    expect(d.recent_payments.length).toBe(5);
    for (let i = 1; i < d.recent_payments.length; i += 1) {
      expect(d.recent_payments[i - 1].paid_on >= d.recent_payments[i].paid_on).toBe(true);
    }
    expect(d.top_defaulters.length).toBeGreaterThan(0);
    expect(d.top_defaulters.every((row: { days_overdue: number; balance_paise: number }) => row.days_overdue > 0 && row.balance_paise > 0)).toBe(true);
    expect(d.upcoming_payables.length).toBeLessThanOrEqual(5);

    const pendingPayments = h.db
      .prepare(`SELECT COUNT(*) AS count, COALESCE(SUM(request_amount_paise), 0) AS total FROM payment_requests WHERE status = 'PENDING_APPROVAL'`)
      .get() as { count: number; total: number };
    const pendingActivities = h.db
      .prepare(`SELECT COUNT(*) AS count FROM activities WHERE status = 'PENDING_APPROVAL'`)
      .get() as { count: number };
    expect(d.pending_approvals).toEqual({
      payment_requests: pendingPayments.count,
      payment_requests_paise: pendingPayments.total,
      activities: pendingActivities.count,
      total_items: pendingPayments.count + pendingActivities.count,
    });
    expect(d.activities_summary.pending_approval).toBe(pendingActivities.count);

    // A past period can be inspected; future periods are refused.
    const november = await adminSession.agent.get('/api/dashboard?period=2026-11');
    expect(november.status).toBe(200);
    expect(november.body.period_label).toBe('Nov 2026');
    expect(november.body.maintenance.base_billed_paise).toBe(24 * BASE);
    const future = await adminSession.agent.get('/api/dashboard?period=2027-01');
    expect(future.status).toBe(400);
    expect(future.body.code).toBe('INVALID_PERIOD');
  });

  it('filters inward payments by date range and family with reconciled totals', async () => {
    const range = await adminSession.agent.get('/api/reports/inward?from=2026-12-01&to=2026-12-18');
    expect(range.status).toBe(200);
    const rows = range.body.rows as Array<{
      paid_on: string;
      family_id: number;
      amount_paise: number;
      base_component_paise: number;
      fine_component_paise: number;
    }>;
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.paid_on >= '2026-12-01' && r.paid_on <= '2026-12-18')).toBe(true);
    expect(range.body.totals).toEqual({
      count: rows.length,
      amount_paise: rows.reduce((a, r) => a + r.amount_paise, 0),
      base_paise: rows.reduce((a, r) => a + r.base_component_paise, 0),
      fine_paise: rows.reduce((a, r) => a + r.fine_component_paise, 0),
    });
    expect(range.body.totals.amount_paise).toBe(range.body.totals.base_paise + range.body.totals.fine_paise);
    for (let i = 1; i < rows.length; i += 1) {
      expect(rows[i - 1]!.paid_on >= rows[i]!.paid_on).toBe(true);
    }

    const expected = h.db
      .prepare('SELECT COUNT(*) AS count, COALESCE(SUM(amount_paise), 0) AS total FROM maintenance_payments WHERE paid_on BETWEEN ? AND ?')
      .get('2026-12-01', '2026-12-18') as { count: number; total: number };
    expect(range.body.totals.count).toBe(expected.count);
    expect(range.body.totals.amount_paise).toBe(expected.total);

    // Family filter.
    const familyId = rows[0]!.family_id;
    const filtered = await adminSession.agent.get(
      `/api/reports/inward?from=2026-12-01&to=2026-12-18&family_id=${familyId}`,
    );
    expect(filtered.status).toBe(200);
    expect(filtered.body.family_id).toBe(familyId);
    expect(filtered.body.rows.length).toBeGreaterThan(0);
    expect(filtered.body.rows.every((r: { family_id: number }) => r.family_id === familyId)).toBe(true);
    expect(filtered.body.totals.amount_paise).toBe(
      filtered.body.rows.reduce((a: number, r: { amount_paise: number }) => a + r.amount_paise, 0),
    );

    // Default range covers the financial year to date.
    const defaulted = await adminSession.agent.get('/api/reports/inward');
    expect(defaulted.status).toBe(200);
    expect(defaulted.body.from).toBe('2026-04-01');
    expect(defaulted.body.to).toBe('2026-12-18');
    expect(defaulted.body.rows.every((r: { paid_on: string }) => r.paid_on >= '2026-04-01' && r.paid_on <= '2026-12-18')).toBe(true);

    // Inclusive single-day range includes that day's payments.
    const singleDay = await adminSession.agent.get('/api/reports/inward?from=2026-12-18&to=2026-12-18');
    expect(singleDay.status).toBe(200);
    expect(singleDay.body.rows.every((r: { paid_on: string }) => r.paid_on === '2026-12-18')).toBe(true);

    for (const query of ['from=2026-12-18&to=2026-12-01', 'from=not-a-date&to=2026-12-18', 'from=2026-12-01&to=2026-02-30']) {
      const bad = await adminSession.agent.get(`/api/reports/inward?${query}`);
      expect(bad.status).toBe(400);
      expect(bad.body.code).toBe('VALIDATION_ERROR');
    }
    const badFamily = await adminSession.agent.get('/api/reports/inward?from=2026-12-01&to=2026-12-18&family_id=abc');
    expect(badFamily.status).toBe(400);
  });

  it('reports frequent delayed payers with internally consistent metrics', async () => {
    const res = await adminSession.agent.get('/api/reports/defaulters?from=2026-04-01&to=2026-12-18');
    expect(res.status).toBe(200);
    expect(res.body.as_of).toBe('2026-12-18');
    const rows = res.body.rows as Array<Record<string, number | string>>;
    expect(rows.length).toBeGreaterThanOrEqual(3);
    for (const row of rows) {
      expect(row.delayed_months).toBeGreaterThanOrEqual(1);
      expect(row.due_months).toBe((row.on_time_months as number) + (row.delayed_months as number));
      expect(row.delayed_months).toBe((row.delayed_paid_months as number) + (row.currently_unpaid_delayed_months as number));
      expect(row.avg_delay_days).toBe(Math.round(((row.total_delay_days as number) / (row.delayed_months as number)) * 10) / 10);
      expect(row.delay_rate_pct).toBe(Math.round(((row.delayed_months as number) / (row.due_months as number)) * 1000) / 10);
      expect(row.max_delay_days).toBeLessThanOrEqual(row.total_delay_days as number);
      expect(row.fines_paise).toBe((row.delayed_months as number) * FINE);
    }
    // Sorted by delayed months, then total delay days, then outstanding balance.
    for (let i = 1; i < rows.length; i += 1) {
      const a = rows[i - 1]!;
      const b = rows[i]!;
      const ordered =
        (a.delayed_months as number) > (b.delayed_months as number) ||
        ((a.delayed_months as number) === (b.delayed_months as number) &&
          ((a.total_delay_days as number) > (b.total_delay_days as number) ||
            ((a.total_delay_days as number) === (b.total_delay_days as number) &&
              (a.outstanding_paise as number) >= (b.outstanding_paise as number))));
      expect(ordered).toBe(true);
    }
    expect(res.body.summary).toEqual({
      families_with_delays: rows.length,
      chronic_families: rows.filter((r) => (r.delay_rate_pct as number) >= 40 && (r.delayed_months as number) >= 2).length,
      total_delayed_months: rows.reduce((a, r) => a + (r.delayed_months as number), 0),
      total_fines_paise: rows.reduce((a, r) => a + (r.fines_paise as number), 0),
      total_outstanding_paise: rows.reduce((a, r) => a + (r.outstanding_paise as number), 0),
    });
    // The two chronic families seeded at the end of the roster must be flagged.
    expect(res.body.summary.chronic_families).toBeGreaterThanOrEqual(2);

    const bad = await adminSession.agent.get('/api/reports/defaulters?from=2026-12-18&to=2026-11-01');
    expect(bad.status).toBe(400);
  });

  it('reports yearly spending for current, completed and future financial years', async () => {
    const current = await adminSession.agent.get('/api/reports/yearly-spending?fy=2026-27');
    expect(current.status).toBe(200);
    const payload = current.body;
    expect(payload).toMatchObject({
      fy: '2026-27',
      start_date: '2026-04-01',
      end_date: '2027-03-31',
      effective_end_date: '2026-12-18',
      is_current: true,
      as_of: '2026-12-18',
    });
    const expectedCurrent = h.db
      .prepare(
        `SELECT COUNT(*) AS count, COALESCE(SUM(request_amount_paise), 0) AS total FROM payment_requests
         WHERE status = 'PAID' AND paid_at BETWEEN ? AND ?`,
      )
      .get('2026-04-01', '2026-12-18') as { count: number; total: number };
    expect(payload.paid_count).toBe(expectedCurrent.count);
    expect(payload.total_spent_paise).toBe(expectedCurrent.total);
    expect(payload.requests.every((r: { status: string; paid_at: string }) => r.status === 'PAID' && r.paid_at >= '2026-04-01' && r.paid_at <= '2026-12-18')).toBe(true);
    expect(payload.categories.reduce((a: number, c: { total_paise: number }) => a + c.total_paise, 0)).toBe(payload.total_spent_paise);
    expect(payload.months).toHaveLength(12);
    expect(payload.months[0]).toMatchObject({ period: '2026-04', total_paise: expect.any(Number) });
    expect(payload.months[11]).toMatchObject({ period: '2027-03', total_paise: 0 });
    expect(payload.months.reduce((a: number, m: { total_paise: number }) => a + m.total_paise, 0)).toBe(payload.total_spent_paise);
    // No seeded payments fall after the as-of date.
    expect(payload.months.slice(9).every((m: { total_paise: number }) => m.total_paise === 0)).toBe(true);

    // Completed financial year uses the full 12 months.
    const prior = await adminSession.agent.get('/api/reports/yearly-spending?fy=2025-26');
    expect(prior.status).toBe(200);
    expect(prior.body).toMatchObject({
      fy: '2025-26',
      start_date: '2025-04-01',
      end_date: '2026-03-31',
      effective_end_date: '2026-03-31',
      is_current: false,
    });
    const expectedPrior = h.db
      .prepare(
        `SELECT COUNT(*) AS count, COALESCE(SUM(request_amount_paise), 0) AS total FROM payment_requests
         WHERE status = 'PAID' AND paid_at BETWEEN ? AND ?`,
      )
      .get('2025-04-01', '2026-03-31') as { count: number; total: number };
    expect(prior.body.total_spent_paise).toBe(expectedPrior.total);
    expect(prior.body.total_spent_paise).toBeGreaterThan(0);
    expect(prior.body.paid_count).toBe(expectedPrior.count);
    expect(prior.body.months.every((m: { total_paise: number }) => m.total_paise > 0)).toBe(true);

    // Future years are never treated as the current year and contain no spending.
    const future = await adminSession.agent.get('/api/reports/yearly-spending?fy=2027-28');
    expect(future.status).toBe(200);
    expect(future.body).toMatchObject({ is_current: false, total_spent_paise: 0, paid_count: 0 });

    // Approved-but-unpaid and pending approval buckets use due date (or invoice date).
    const approvedUnpaid = h.db
      .prepare(
        `SELECT COALESCE(SUM(request_amount_paise), 0) AS total, COUNT(*) AS count FROM payment_requests
         WHERE status = 'APPROVED' AND COALESCE(due_date, invoice_date) BETWEEN ? AND ?`,
      )
      .get('2026-04-01', '2027-03-31') as { total: number; count: number };
    expect(payload.approved_unpaid_paise).toBe(approvedUnpaid.total);
    expect(payload.approved_unpaid_count).toBe(approvedUnpaid.count);

    for (const fy of ['2026-2027', '26-27', '2026-28', 'abcd', '2026-00']) {
      const bad = await adminSession.agent.get(`/api/reports/yearly-spending?fy=${encodeURIComponent(fy)}`);
      expect(bad.status, fy).toBe(400);
      expect(bad.body.code).toBe('VALIDATION_ERROR');
    }
  });

  it('reports year-over-year spending for at most the last six financial years', async () => {
    const res = await adminSession.agent.get('/api/reports/yoy');
    expect(res.status).toBe(200);
    expect(res.body.years).toBe(6);
    expect(res.body.as_of).toBe('2026-12-18');
    const rows = res.body.rows as Array<{
      fy: string;
      start_date: string;
      end_date: string;
      is_current: boolean;
      total_paise: number;
      comparison_paise: number;
      change_paise: number;
      change_pct: number | null;
      direction: string;
    }>;
    expect(rows.map((r) => r.fy)).toEqual(['2021-22', '2022-23', '2023-24', '2024-25', '2025-26', '2026-27']);
    expect(rows.slice(0, 5).every((r) => !r.is_current)).toBe(true);
    expect(rows[5]!.is_current).toBe(true);

    const paidBetween = (start: string, end: string) =>
      (
        h.db
          .prepare(
            `SELECT COALESCE(SUM(request_amount_paise), 0) AS total FROM payment_requests
             WHERE status = 'PAID' AND paid_at BETWEEN ? AND ?`,
          )
          .get(start, end) as { total: number }
      ).total;

    // Completed years compare with the full previous year.
    for (let i = 1; i < 5; i += 1) {
      const row = rows[i]!;
      const prior = rows[i - 1]!;
      expect(row.comparison_paise).toBe(prior.total_paise);
      expect(row.total_paise).toBe(paidBetween(row.start_date, row.end_date));
    }
    // The current year compares like-for-like with the same dates one year earlier.
    const current = rows[5]!;
    expect(current.start_date).toBe('2026-04-01');
    expect(current.end_date).toBe('2027-03-31');
    expect(current.total_paise).toBe(paidBetween('2026-04-01', '2026-12-18'));
    expect(current.comparison_paise).toBe(paidBetween('2025-04-01', '2025-12-18'));
    for (const row of rows) {
      expect(row.change_paise).toBe(row.total_paise - row.comparison_paise);
      expect(row.change_pct).toBe(
        row.comparison_paise > 0 ? Math.round((row.change_paise / row.comparison_paise) * 1000) / 10 : null,
      );
      expect(row.direction).toBe(row.change_paise > 0 ? 'up' : row.change_paise < 0 ? 'down' : 'flat');
    }
    // The seeded society's spending rises monotonically across these years.
    expect(rows.every((r) => r.total_paise > 0 && r.direction === 'up')).toBe(true);

    const one = await adminSession.agent.get('/api/reports/yoy?years=1');
    expect(one.status).toBe(200);
    expect(one.body.rows).toHaveLength(1);
    expect(one.body.rows[0].fy).toBe('2026-27');

    const two = await adminSession.agent.get('/api/reports/yoy?years=2');
    expect(two.body.rows.map((r: { fy: string }) => r.fy)).toEqual(['2025-26', '2026-27']);

    for (const years of ['0', '7', '3.5', 'abc', '-2']) {
      const bad = await adminSession.agent.get(`/api/reports/yoy?years=${years}`);
      expect(bad.status, years).toBe(400);
      expect(bad.body.code).toBe('VALIDATION_ERROR');
    }
  });

  it('breaks monthly payables down by category and status for the selected month', async () => {
    const res = await adminSession.agent.get('/api/reports/monthly-payables?month=2026-12');
    expect(res.status).toBe(200);
    const p = res.body;
    expect(p).toMatchObject({ month: '2026-12', month_label: 'Dec 2026', start_date: '2026-12-01', end_date: '2026-12-31' });

    const expectedCount = (
      h.db
        .prepare(
          `SELECT COUNT(*) AS count FROM payment_requests
           WHERE status IN ('PENDING_APPROVAL', 'APPROVED', 'PAID')
             AND COALESCE(due_date, invoice_date) BETWEEN ? AND ?`,
        )
        .get('2026-12-01', '2026-12-31') as { count: number }
    ).count;
    expect(p.rows).toHaveLength(expectedCount);
    expect(p.totals.count).toBe(expectedCount);
    expect(p.rows.every((r: { status: string; due_date: string | null; invoice_date: string }) => {
      const effective = r.due_date ?? r.invoice_date;
      return ['PENDING_APPROVAL', 'APPROVED', 'PAID'].includes(r.status) && effective >= '2026-12-01' && effective <= '2026-12-31';
    })).toBe(true);
    // Sorted by effective due date, then id.
    for (let i = 1; i < p.rows.length; i += 1) {
      const prev = p.rows[i - 1];
      const cur = p.rows[i];
      const prevDate = prev.due_date ?? prev.invoice_date;
      const curDate = cur.due_date ?? cur.invoice_date;
      expect(prevDate <= curDate).toBe(true);
    }
    expect(p.totals.total_paise).toBe(p.totals.paid_paise + p.totals.approved_unpaid_paise + p.totals.pending_paise);
    expect(p.totals.count).toBe(p.totals.paid_count + p.totals.approved_count + p.totals.pending_count);
    expect(p.categories.reduce((a: number, c: { total_paise: number }) => a + c.total_paise, 0)).toBe(p.totals.total_paise);
    expect(p.categories.reduce((a: number, c: { paid_paise: number }) => a + c.paid_paise, 0)).toBe(p.totals.paid_paise);
    expect(p.categories.reduce((a: number, c: { unpaid_paise: number }) => a + c.unpaid_paise, 0)).toBe(
      p.totals.approved_unpaid_paise + p.totals.pending_paise,
    );
    for (const c of p.categories) {
      expect(c.unpaid_paise).toBe(c.total_paise - c.paid_paise);
    }
    expect(p.totals.paid_paise).toBe(
      p.rows.filter((r: { status: string }) => r.status === 'PAID').reduce((a: number, r: { request_amount_paise: number }) => a + r.request_amount_paise, 0),
    );

    const defaulted = await adminSession.agent.get('/api/reports/monthly-payables');
    expect(defaulted.status).toBe(200);
    expect(defaulted.body.month).toBe('2026-12');
    expect(defaulted.body.totals).toEqual(p.totals);

    const empty = await adminSession.agent.get('/api/reports/monthly-payables?month=2019-01');
    expect(empty.status).toBe(200);
    expect(empty.body.rows).toEqual([]);
    expect(empty.body.totals).toMatchObject({ count: 0, total_paise: 0 });

    for (const month of ['2026-13', '2026-1', '202612', 'abc']) {
      const bad = await adminSession.agent.get(`/api/reports/monthly-payables?month=${month}`);
      expect(bad.status, month).toBe(400);
      expect(bad.body.code).toBe('VALIDATION_ERROR');
    }
  });
});

describe('deterministic report scenarios', () => {
  const harnesses: TestHarness[] = [];
  afterEach(() => {
    while (harnesses.length > 0) harnesses.pop()!.close();
  });

  it('identifies delayed payers with exact delay, fine and outstanding figures', async () => {
    const h = createHarness({ now: '2026-10-05T06:00:00.000Z' });
    harnesses.push(h);
    createStaff(h);
    const admin = await login(h.app, 'admin');
    const prompt = await onboardFamily(admin, { unit_no: 'A-101', email: 'prompt@example.test' });
    const late = await onboardFamily(admin, {
      unit_no: 'A-102',
      family_name: 'The Late Family',
      primary_contact: 'Late Payer',
      email: 'late@example.test',
    });

    // October: both families pay on time on 6 October.
    h.setNow('2026-10-06T06:00:00.000Z');
    expect((await pay(admin, { family_id: prompt.id, period: '2026-10', amount_paise: BASE, paid_on: '2026-10-06' })).status).toBe(201);
    expect((await pay(admin, { family_id: late.id, period: '2026-10', amount_paise: BASE, paid_on: '2026-10-06' })).status).toBe(201);

    // November: prompt pays on 8 November, late pays base + fine on 12 November (2 days late).
    h.setNow('2026-11-08T06:00:00.000Z');
    expect((await pay(admin, { family_id: prompt.id, period: '2026-11', amount_paise: BASE, paid_on: '2026-11-08' })).status).toBe(201);
    h.setNow('2026-11-12T06:00:00.000Z');
    const lateNovember = await pay(admin, { family_id: late.id, period: '2026-11', amount_paise: BASE + FINE, paid_on: '2026-11-12' });
    expect(lateNovember.status).toBe(201);
    expect(lateNovember.body.payment).toMatchObject({ base_component_paise: BASE, fine_component_paise: FINE });
    expect(lateNovember.body.due.status).toBe('PAID');

    // December: prompt pays on the due day; late does not pay at all.
    h.setNow('2026-12-10T06:00:00.000Z');
    expect((await pay(admin, { family_id: prompt.id, period: '2026-12', amount_paise: BASE, paid_on: '2026-12-10' })).status).toBe(201);

    h.setNow('2026-12-18T06:00:00.000Z');
    const res = await admin.agent.get('/api/reports/defaulters?from=2026-10-01&to=2026-12-18');
    expect(res.status).toBe(200);
    expect(res.body.rows).toHaveLength(1);
    expect(res.body.rows[0]).toMatchObject({
      family_id: late.id,
      unit_no: 'A-102',
      family_name: 'The Late Family',
      due_months: 3,
      on_time_months: 1,
      delayed_months: 2,
      delayed_paid_months: 1,
      currently_unpaid_delayed_months: 1,
      total_delay_days: 10, // 2 days in November + 8 days (and counting) in December
      max_delay_days: 8,
      avg_delay_days: 5,
      fines_paise: 2 * FINE,
      outstanding_paise: BASE + FINE,
      delay_rate_pct: 66.7,
      last_delayed_period: '2026-12',
    });
    expect(res.body.summary).toEqual({
      families_with_delays: 1,
      chronic_families: 1,
      total_delayed_months: 2,
      total_fines_paise: 2 * FINE,
      total_outstanding_paise: BASE + FINE,
    });

    // Restricting the range to October excludes the late payer entirely.
    const octoberOnly = await admin.agent.get('/api/reports/defaulters?from=2026-10-01&to=2026-10-31');
    expect(octoberOnly.status).toBe(200);
    expect(octoberOnly.body.rows).toEqual([]);
    expect(octoberOnly.body.summary.families_with_delays).toBe(0);
  });

  it('groups monthly payables by due date (falling back to invoice date) and excludes rejected requests', async () => {
    const h = createHarness({ now: '2026-12-18T06:00:00.000Z' });
    harnesses.push(h);
    createStaff(h);
    const maker = await login(h.app, 'maker');
    const checker = await login(h.app, 'checker');

    const submit = async (overrides: Record<string, unknown>) => {
      const res = await withCsrf(maker.agent.post('/api/payment-requests'), maker.csrf).send({
        vendor_name: 'Vendor One',
        invoice_no: 'INV-1',
        invoice_date: '2026-12-10',
        invoice_amount_paise: 100_000,
        request_amount_paise: 100_000,
        category: 'Utilities',
        ...overrides,
      });
      expect(res.status).toBe(201);
      return res.body.request as { id: number; request_no: string };
    };

    // R1: due in December, remains approved-unpaid.
    const r1 = await submit({ invoice_no: 'INV-R1', due_date: '2026-12-20', request_amount_paise: 300_000, invoice_amount_paise: 300_000, category: 'Security Services' });
    // R2: no due date, invoice dated January → falls into January payables as pending approval.
    const r2 = await submit({ invoice_no: 'INV-R2', invoice_date: '2027-01-05', due_date: null, request_amount_paise: 150_000, invoice_amount_paise: 150_000, category: 'Utilities' });
    // R3: due 31 January but approved and paid early on 18 December.
    const r3 = await submit({ invoice_no: 'INV-R3', vendor_name: 'Vendor Two', due_date: '2027-01-31', request_amount_paise: 200_000, invoice_amount_paise: 200_000, category: 'Repairs & Maintenance' });
    // R4: rejected — must never appear in payables.
    const r4 = await submit({ invoice_no: 'INV-R4', vendor_name: 'Vendor Three', due_date: '2026-12-22', request_amount_paise: 50_000, invoice_amount_paise: 50_000, category: 'Insurance' });

    for (const id of [r1.id, r3.id, r4.id]) {
      const decision = id === r4.id ? 'REJECT' : 'APPROVE';
      const res = await withCsrf(checker.agent.post(`/api/payment-requests/${id}/decision`), checker.csrf).send({
        decision,
        reason: id === r4.id ? 'Not a valid invoice' : undefined,
      });
      expect(res.status).toBe(200);
    }
    const paid = await withCsrf(maker.agent.post(`/api/payment-requests/${r3.id}/mark-paid`), maker.csrf).send({
      paid_on: '2026-12-18',
      payment_reference: 'NEFT-R3',
      payment_mode: 'BANK_TRANSFER',
    });
    expect(paid.status).toBe(200);
    expect(paid.body.request.status).toBe('PAID');

    const dec = await maker.agent.get('/api/reports/monthly-payables?month=2026-12');
    expect(dec.status).toBe(200);
    expect(dec.body.rows.map((r: { request_no: string }) => r.request_no)).toEqual([r1.request_no]);
    expect(dec.body.totals).toEqual({
      total_paise: 300_000,
      paid_paise: 0,
      approved_unpaid_paise: 300_000,
      pending_paise: 0,
      count: 1,
      paid_count: 0,
      approved_count: 1,
      pending_count: 0,
    });
    expect(dec.body.categories).toEqual([
      { category: 'Security Services', total_paise: 300_000, paid_paise: 0, unpaid_paise: 300_000, count: 1 },
    ]);

    const jan = await maker.agent.get('/api/reports/monthly-payables?month=2027-01');
    expect(jan.status).toBe(200);
    expect(jan.body.rows.map((r: { request_no: string }) => r.request_no)).toEqual([r2.request_no, r3.request_no]);
    expect(jan.body.totals).toEqual({
      total_paise: 350_000,
      paid_paise: 200_000,
      approved_unpaid_paise: 0,
      pending_paise: 150_000,
      count: 2,
      paid_count: 1,
      approved_count: 0,
      pending_count: 1,
    });
    expect(jan.body.categories.map((c: { category: string }) => c.category)).toEqual(['Repairs & Maintenance', 'Utilities']);

    // Yearly spending is recognised when paid (December), not when due (January).
    const janSpending = await maker.agent.get('/api/reports/yearly-spending?fy=2026-27');
    expect(janSpending.status).toBe(200);
    expect(janSpending.body.requests.map((r: { request_no: string }) => r.request_no)).toEqual([r3.request_no]);
    expect(janSpending.body.total_spent_paise).toBe(200_000);
    expect(janSpending.body.months.find((m: { period: string }) => m.period === '2026-12').total_paise).toBe(200_000);
    expect(janSpending.body.months.find((m: { period: string }) => m.period === '2027-01').total_paise).toBe(0);
    expect(janSpending.body.approved_unpaid_paise).toBe(300_000);
    // R2 falls due in January 2027, which is still inside FY 2026-27 (Apr–Mar).
    expect(janSpending.body.pending_approval_paise).toBe(150_000);
    expect(janSpending.body.pending_approval_count).toBe(1);
    expect(janSpending.body.approved_unpaid_count).toBe(1);
  });
});
