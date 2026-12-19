import { afterEach, describe, expect, it } from 'vitest';
import {
  USER_PASSWORD,
  createFakeMailer,
  createHarness,
  createStaff,
  login,
  onboardFamily,
  withCsrf,
  type LoggedIn,
  type TestHarness,
} from './helpers.js';

const harnesses: TestHarness[] = [];

function harness(options: Parameters<typeof createHarness>[0] = {}): TestHarness {
  const h = createHarness({ now: '2026-12-01T06:00:00.000Z', ...options });
  harnesses.push(h);
  return h;
}

afterEach(() => {
  while (harnesses.length > 0) harnesses.pop()!.close();
});

async function adminSession(h: TestHarness): Promise<LoggedIn> {
  createStaff(h);
  const session = await login(h.app, 'admin');
  expect(session.res.status).toBe(200);
  return session;
}

function pay(session: LoggedIn, body: Record<string, unknown>) {
  return withCsrf(session.agent.post('/api/maintenance/payments'), session.csrf).send({
    mode: 'UPI',
    reference: 'UTR-123456',
    ...body,
  });
}

const BASE = 1_130_000; // ₹11,300
const FINE = 10_000; // ₹100

describe('family onboarding and billing start', () => {
  it('bills from the current month when onboarded on/before the due day and from next month afterwards', async () => {
    const h = harness({ now: '2026-12-01T06:00:00.000Z' });
    const admin = await adminSession(h);

    const early = await onboardFamily(admin, { unit_no: 'A-101' });
    expect(early.billing_start_period).toBe('2026-12');

    const dec = await admin.agent.get('/api/maintenance?period=2026-12');
    expect(dec.status).toBe(200);
    expect(dec.body.period_label).toBe('Dec 2026');
    expect(dec.body.due_date).toBe('2026-12-10');
    expect(dec.body.due_date_label).toBe('10 Dec 2026');
    expect(dec.body.fine_paise).toBe(FINE);
    expect(dec.body.rows).toHaveLength(1);
    expect(dec.body.rows[0]).toMatchObject({
      unit_no: 'A-101',
      period: '2026-12',
      base_amount_paise: BASE,
      due_date: '2026-12-10',
      fine_paise: 0,
      total_payable_paise: BASE,
      paid_paise: 0,
      balance_paise: BASE,
      status: 'PENDING',
      days_overdue: 0,
    });
    expect(dec.body.summary).toMatchObject({
      families: 1,
      paid_families: 0,
      defaulter_families: 0,
      pending_families: 1,
      partial_families: 0,
      base_billed_paise: BASE,
      fines_paise: 0,
      total_billed_paise: BASE,
      collected_paise: 0,
      outstanding_paise: BASE,
      collection_rate_pct: 0,
    });

    // Move past the due day: a new family joins after the 10th and starts next month.
    h.setNow('2026-12-15T06:00:00.000Z');
    const late = await onboardFamily(admin, {
      unit_no: 'A-102',
      family_name: 'The Iyer Family',
      primary_contact: 'Meera Iyer',
      email: 'meera.iyer@example.test',
      occupancy: 'TENANT',
    });
    expect(late.billing_start_period).toBe('2027-01');

    const afterJoin = await admin.agent.get('/api/maintenance?period=2026-12');
    expect(afterJoin.body.rows.map((r: { unit_no: string }) => r.unit_no)).toEqual(['A-101']);
    // The unpaid early family is now overdue with the flat fine.
    expect(afterJoin.body.rows[0]).toMatchObject({
      status: 'OVERDUE',
      fine_paise: FINE,
      total_payable_paise: BASE + FINE,
      balance_paise: BASE + FINE,
      days_overdue: 5,
    });
    // Future periods are never billed in advance.
    const future = await admin.agent.get('/api/maintenance?period=2027-01');
    expect(future.status).toBe(400);
    expect(future.body.code).toBe('INVALID_PERIOD');

    // Once January becomes the current period both families are billed.
    h.setNow('2027-01-05T06:00:00.000Z');
    const jan = await admin.agent.get('/api/maintenance?period=2027-01');
    expect(jan.status).toBe(200);
    expect(jan.body.rows.map((r: { unit_no: string }) => r.unit_no)).toEqual(['A-101', 'A-102']);
    expect(jan.body.rows.every((r: { status: string; base_amount_paise: number }) => r.status === 'PENDING' && r.base_amount_paise === BASE)).toBe(true);
  });

  it('treats onboarding on the due day itself as billable for the current month', async () => {
    const h = harness({ now: '2026-12-10T06:00:00.000Z' });
    const admin = await adminSession(h);
    const onDueDay = await onboardFamily(admin, { unit_no: 'B-201' });
    expect(onDueDay.billing_start_period).toBe('2026-12');

    // On the due day itself the family is billed but not yet overdue.
    const onDueDayView = await admin.agent.get('/api/maintenance?period=2026-12');
    expect(onDueDayView.body.rows.map((r: { unit_no: string }) => r.unit_no)).toEqual(['B-201']);
    expect(onDueDayView.body.rows[0]).toMatchObject({ status: 'PENDING', fine_paise: 0, balance_paise: BASE });

    h.setNow('2026-12-11T06:00:00.000Z');
    const afterDueDay = await onboardFamily(admin, {
      unit_no: 'B-202',
      family_name: 'The Khan Family',
      primary_contact: 'Sana Khan',
      email: 'sana.khan@example.test',
    });
    expect(afterDueDay.billing_start_period).toBe('2027-01');

    const dec = await admin.agent.get('/api/maintenance?period=2026-12');
    expect(dec.body.rows.map((r: { unit_no: string }) => r.unit_no)).toEqual(['B-201']);
    // A family that joined on the due day and did not pay is now overdue with the fine.
    expect(dec.body.rows[0]).toMatchObject({ status: 'OVERDUE', fine_paise: FINE, balance_paise: BASE + FINE });
  });

  it('reactivation never back-bills inactive months', async () => {
    const h = harness({ now: '2026-10-05T06:00:00.000Z' });
    const admin = await adminSession(h);
    const first = await onboardFamily(admin, { unit_no: 'C-301' });
    await onboardFamily(admin, {
      unit_no: 'C-302',
      family_name: 'The Desai Family',
      primary_contact: 'Kiran Desai',
      email: 'kiran.desai@example.test',
    });

    // October is billed and C-301 settles it on time.
    h.setNow('2026-10-06T06:00:00.000Z');
    const oct = await admin.agent.get('/api/maintenance?period=2026-10');
    expect(oct.body.rows).toHaveLength(2);
    const paid = await pay(admin, {
      family_id: first.id,
      period: '2026-10',
      amount_paise: BASE,
      paid_on: '2026-10-06',
    });
    expect(paid.status).toBe(201);

    // Both families are deactivated on 20 October, before November is ever billed.
    h.setNow('2026-10-20T06:00:00.000Z');
    for (const id of [first.id, oct.body.rows.find((r: { unit_no: string }) => r.unit_no === 'C-302').family_id]) {
      const res = await withCsrf(admin.agent.patch(`/api/families/${id}/status`), admin.csrf).send({ is_active: false });
      expect(res.status).toBe(200);
      expect(res.body.family.is_active).toBe(false);
    }

    h.setNow('2026-12-15T06:00:00.000Z');
    // C-301 is reactivated after the due day, so its billing restarts in January.
    const reactivateLate = await withCsrf(admin.agent.patch(`/api/families/${first.id}/status`), admin.csrf).send({
      is_active: true,
    });
    expect(reactivateLate.status).toBe(200);
    expect(reactivateLate.body.family.billing_start_period).toBe('2027-01');

    // Nothing was back-billed for November or December while inactive.
    for (const period of ['2026-11', '2026-12']) {
      const res = await admin.agent.get(`/api/maintenance?period=${period}`);
      expect(res.status).toBe(200);
      expect(res.body.rows).toEqual([]);
    }
    // October's settled record is untouched.
    const octoberAgain = await admin.agent.get('/api/maintenance?period=2026-10');
    expect(octoberAgain.body.rows.find((r: { unit_no: string }) => r.unit_no === 'C-301')).toMatchObject({
      status: 'PAID',
      paid_paise: BASE,
      fine_paise: 0,
      balance_paise: 0,
    });
    const paymentCount = h.db.prepare('SELECT COUNT(*) AS c FROM maintenance_payments').get() as { c: number };
    expect(paymentCount.c).toBe(1);

    // C-302 is reactivated on 5 December (before the due day) and is billed for December only.
    const familyRow = h.db.prepare(`SELECT id FROM families WHERE unit_no = 'C-302'`).get() as { id: number };
    h.setNow('2026-12-05T06:00:00.000Z');
    const reactivateEarly = await withCsrf(admin.agent.patch(`/api/families/${familyRow.id}/status`), admin.csrf).send({
      is_active: true,
    });
    expect(reactivateEarly.body.family.billing_start_period).toBe('2026-12');
    const dec = await admin.agent.get('/api/maintenance?period=2026-12');
    expect(dec.body.rows.map((r: { unit_no: string }) => r.unit_no)).toEqual(['C-302']);
    expect((await admin.agent.get('/api/maintenance?period=2026-11')).body.rows).toEqual([]);
  });
});

describe('maintenance payments, fines and receipts', () => {
  it('applies the flat fine once after the due date and allocates payments to base first, then fine', async () => {
    const h = harness();
    const admin = await adminSession(h);
    const family = await onboardFamily(admin, { unit_no: 'A-101' });

    h.setNow('2026-12-05T06:00:00.000Z');
    const first = await pay(admin, {
      family_id: family.id,
      period: '2026-12',
      amount_paise: 500_000,
      paid_on: '2026-12-05',
    });
    expect(first.status).toBe(201);
    expect(first.body.message).toContain('RCPT-202612-0001');
    expect(first.body.payment).toMatchObject({
      receipt_no: 'RCPT-202612-0001',
      family_id: family.id,
      period: '2026-12',
      amount_paise: 500_000,
      base_component_paise: 500_000,
      fine_component_paise: 0,
      paid_on: '2026-12-05',
      mode: 'UPI',
      reference: 'UTR-123456',
      unit_no: 'A-101',
    });
    expect(first.body.due).toMatchObject({
      status: 'PARTIAL',
      fine_paise: 0,
      total_payable_paise: BASE,
      paid_paise: 500_000,
      base_paid_paise: 500_000,
      fine_paid_paise: 0,
      balance_paise: BASE - 500_000,
    });

    // Overpayment and invalid inputs are rejected without side effects.
    const over = await pay(admin, {
      family_id: family.id,
      period: '2026-12',
      amount_paise: BASE - 500_000 + 1,
      paid_on: '2026-12-05',
    });
    expect(over.status).toBe(400);
    expect(over.body.code).toBe('OVERPAYMENT');
    expect(over.body.details.balance_paise).toBe(BASE - 500_000);

    const futureDated = await pay(admin, {
      family_id: family.id,
      period: '2026-12',
      amount_paise: 1_000,
      paid_on: '2026-12-06',
    });
    expect(futureDated.status).toBe(400);
    expect(futureDated.body.code).toBe('INVALID_PAYMENT_DATE');

    const futurePeriod = await pay(admin, {
      family_id: family.id,
      period: '2027-01',
      amount_paise: 1_000,
      paid_on: '2026-12-05',
    });
    expect(futurePeriod.status).toBe(400);
    expect(futurePeriod.body.code).toBe('INVALID_PERIOD');

    const unknownFamily = await pay(admin, {
      family_id: 999_999,
      period: '2026-12',
      amount_paise: 1_000,
      paid_on: '2026-12-05',
    });
    expect(unknownFamily.status).toBe(404);
    expect(unknownFamily.body.code).toBe('DUE_NOT_FOUND');

    const zero = await pay(admin, {
      family_id: family.id,
      period: '2026-12',
      amount_paise: 0,
      paid_on: '2026-12-05',
    });
    expect(zero.status).toBe(400);
    expect(zero.body.code).toBe('VALIDATION_ERROR');

    // On the due day itself the payment is still on time; no fine.
    h.setNow('2026-12-10T18:20:00.000Z'); // 23:50 IST on the due date
    const dueDay = await admin.agent.get('/api/maintenance?period=2026-12');
    expect(dueDay.body.rows[0]).toMatchObject({ status: 'PARTIAL', fine_paise: 0, balance_paise: 630_000 });

    // 00:10 IST on the 11th (still the 10th in UTC): the fine now applies once.
    h.setNow('2026-12-10T18:40:00.000Z');
    const overdue = await admin.agent.get('/api/maintenance?period=2026-12');
    expect(overdue.body.rows[0]).toMatchObject({
      status: 'OVERDUE',
      fine_paise: FINE,
      total_payable_paise: BASE + FINE,
      balance_paise: 640_000,
      days_overdue: 1,
    });
    expect(overdue.body.summary).toMatchObject({
      fines_paise: FINE,
      total_billed_paise: BASE + FINE,
      collected_paise: 500_000,
      outstanding_paise: 640_000,
      defaulter_families: 1,
      pending_families: 0,
      partial_families: 0,
      collection_rate_pct: 43.9,
    });

    // Reading again does not double-apply the fine.
    const overdueAgain = await admin.agent.get('/api/maintenance?period=2026-12');
    expect(overdueAgain.body.rows[0].fine_paise).toBe(FINE);

    h.setNow('2026-12-11T06:00:00.000Z');
    const second = await pay(admin, {
      family_id: family.id,
      period: '2026-12',
      amount_paise: 500_000,
      paid_on: '2026-12-11',
      mode: 'BANK_TRANSFER',
      reference: 'NEFT-778899',
    });
    expect(second.status).toBe(201);
    expect(second.body.payment).toMatchObject({
      receipt_no: 'RCPT-202612-0002',
      base_component_paise: 500_000,
      fine_component_paise: 0,
    });
    // The fine is not cleared until the base maintenance is fully paid.
    expect(second.body.due).toMatchObject({
      status: 'OVERDUE',
      paid_paise: 1_000_000,
      base_paid_paise: 1_000_000,
      fine_paid_paise: 0,
      balance_paise: 140_000,
    });

    h.setNow('2026-12-12T06:00:00.000Z');
    const overRemaining = await pay(admin, {
      family_id: family.id,
      period: '2026-12',
      amount_paise: 140_001,
      paid_on: '2026-12-12',
    });
    expect(overRemaining.status).toBe(400);
    expect(overRemaining.body.code).toBe('OVERPAYMENT');
    expect(overRemaining.body.details.balance_paise).toBe(140_000);

    const final = await pay(admin, {
      family_id: family.id,
      period: '2026-12',
      amount_paise: 140_000,
      paid_on: '2026-12-12',
      mode: 'CASH',
    });
    expect(final.status).toBe(201);
    expect(final.body.payment).toMatchObject({
      receipt_no: 'RCPT-202612-0003',
      amount_paise: 140_000,
      base_component_paise: 130_000,
      fine_component_paise: FINE,
    });
    expect(final.body.due).toMatchObject({
      status: 'PAID',
      fine_paise: FINE,
      total_payable_paise: BASE + FINE,
      paid_paise: BASE + FINE,
      base_paid_paise: BASE,
      fine_paid_paise: FINE,
      balance_paise: 0,
    });

    const alreadyPaid = await pay(admin, {
      family_id: family.id,
      period: '2026-12',
      amount_paise: 100,
      paid_on: '2026-12-12',
    });
    expect(alreadyPaid.status).toBe(409);
    expect(alreadyPaid.body.code).toBe('ALREADY_PAID');

    const summary = await admin.agent.get('/api/maintenance?period=2026-12');
    expect(summary.body.summary).toMatchObject({
      families: 1,
      paid_families: 1,
      defaulter_families: 0,
      total_billed_paise: BASE + FINE,
      collected_paise: BASE + FINE,
      base_collected_paise: BASE,
      fine_collected_paise: FINE,
      outstanding_paise: 0,
      collection_rate_pct: 100,
    });

    // Exactly three receipts were recorded; rejected attempts wrote no rows.
    const receipts = h.db.prepare('SELECT receipt_no, amount_paise FROM maintenance_payments ORDER BY id').all() as Array<{
      receipt_no: string;
      amount_paise: number;
    }>;
    expect(receipts.map((r) => r.amount_paise)).toEqual([500_000, 500_000, 140_000]);
    const recordedAudits = h.db
      .prepare(`SELECT COUNT(*) AS c FROM audit_logs WHERE action = 'PAYMENT_RECORDED'`)
      .get() as { c: number };
    expect(recordedAudits.c).toBe(3);
  });

  it('never fines dues settled by the due date and still collects the fine when only the base is paid late', async () => {
    const h = harness({ now: '2026-12-08T06:00:00.000Z' });
    const admin = await adminSession(h);
    const onTime = await onboardFamily(admin, { unit_no: 'D-401' });
    const partial = await onboardFamily(admin, {
      unit_no: 'D-402',
      family_name: 'The Nair Family',
      primary_contact: 'Divya Nair',
      email: 'divya.nair@example.test',
    });
    const baseOnly = await onboardFamily(admin, {
      unit_no: 'D-403',
      family_name: 'The Bose Family',
      primary_contact: 'Arjun Bose',
      email: 'arjun.bose@example.test',
    });

    h.setNow('2026-12-09T06:00:00.000Z');
    // On-time full settlement clears the due and is never fined later.
    const settled = await pay(admin, {
      family_id: onTime.id,
      period: '2026-12',
      amount_paise: BASE,
      paid_on: '2026-12-09',
    });
    expect(settled.status).toBe(201);
    expect(settled.body.due.status).toBe('PAID');

    // Partial payment on the 9th; the remaining base is paid on the 11th after the fine applies.
    const partialPay = await pay(admin, {
      family_id: partial.id,
      period: '2026-12',
      amount_paise: 500_000,
      paid_on: '2026-12-09',
    });
    expect(partialPay.status).toBe(201);

    h.setNow('2026-12-11T06:00:00.000Z');
    const afterDue = await admin.agent.get('/api/maintenance?period=2026-12');
    const rows = (unit: string) => afterDue.body.rows.find((r: { unit_no: string }) => r.unit_no === unit);
    expect(rows('D-401')).toMatchObject({ status: 'PAID', fine_paise: 0, total_payable_paise: BASE, balance_paise: 0 });
    expect(rows('D-402')).toMatchObject({
      status: 'OVERDUE',
      fine_paise: FINE,
      total_payable_paise: BASE + FINE,
      balance_paise: BASE - 500_000 + FINE,
    });
    expect(rows('D-403')).toMatchObject({ status: 'OVERDUE', fine_paise: FINE, balance_paise: BASE + FINE });
    expect(afterDue.body.summary).toMatchObject({ paid_families: 1, defaulter_families: 2, fines_paise: 2 * FINE });

    // D-402 pays the rest of the base (₹6,300) but still owes the ₹100 fine.
    const baseRest = await pay(admin, {
      family_id: partial.id,
      period: '2026-12',
      amount_paise: 630_000,
      paid_on: '2026-12-11',
    });
    expect(baseRest.status).toBe(201);
    expect(baseRest.body.payment).toMatchObject({ base_component_paise: 630_000, fine_component_paise: 0 });
    expect(baseRest.body.due).toMatchObject({
      status: 'OVERDUE',
      balance_paise: FINE,
      base_paid_paise: BASE,
      fine_paid_paise: 0,
    });
    const fineOnly = await pay(admin, {
      family_id: partial.id,
      period: '2026-12',
      amount_paise: FINE,
      paid_on: '2026-12-11',
    });
    expect(fineOnly.body.payment).toMatchObject({ base_component_paise: 0, fine_component_paise: FINE });
    expect(fineOnly.body.due).toMatchObject({ status: 'PAID', balance_paise: 0 });

    // D-403 tries to pay only the base after the due date; the fine remains outstanding.
    const lateBase = await pay(admin, {
      family_id: baseOnly.id,
      period: '2026-12',
      amount_paise: BASE,
      paid_on: '2026-12-11',
    });
    expect(lateBase.status).toBe(201);
    expect(lateBase.body.payment).toMatchObject({ base_component_paise: BASE, fine_component_paise: 0 });
    expect(lateBase.body.due).toMatchObject({ status: 'OVERDUE', balance_paise: FINE });
    const lateFine = await pay(admin, {
      family_id: baseOnly.id,
      period: '2026-12',
      amount_paise: FINE,
      paid_on: '2026-12-11',
    });
    expect(lateFine.body.due.status).toBe('PAID');

    const finalSummary = await admin.agent.get('/api/maintenance?period=2026-12');
    expect(finalSummary.body.summary).toMatchObject({
      families: 3,
      paid_families: 3,
      defaulter_families: 0,
      fines_paise: 2 * FINE,
      base_billed_paise: 3 * BASE,
      total_billed_paise: 3 * BASE + 2 * FINE,
      collected_paise: 3 * BASE + 2 * FINE,
      fine_collected_paise: 2 * FINE,
      outstanding_paise: 0,
    });
  });
});

describe('maintenance rate changes', () => {
  it('re-rates only current-month dues with no payments and applies the new rate to future months', async () => {
    const h = harness({ now: '2026-12-02T06:00:00.000Z' });
    const admin = await adminSession(h);
    const unpaid = await onboardFamily(admin, { unit_no: 'E-501' });
    const partial = await onboardFamily(admin, {
      unit_no: 'E-502',
      family_name: 'The Gupta Family',
      primary_contact: 'Neha Gupta',
      email: 'neha.gupta@example.test',
    });
    const settled = await onboardFamily(admin, {
      unit_no: 'E-503',
      family_name: 'The Rao Family',
      primary_contact: 'Vikram Rao',
      email: 'vikram.rao@example.test',
    });

    h.setNow('2026-12-05T06:00:00.000Z');
    expect(
      (await pay(admin, { family_id: partial.id, period: '2026-12', amount_paise: 500_000, paid_on: '2026-12-05' }))
        .status,
    ).toBe(201);
    expect(
      (await pay(admin, { family_id: settled.id, period: '2026-12', amount_paise: BASE, paid_on: '2026-12-05' }))
        .status,
    ).toBe(201);

    h.setNow('2026-12-11T06:00:00.000Z');
    const invalidRate = await withCsrf(admin.agent.post('/api/settings/maintenance-rate'), admin.csrf).send({
      monthly_maintenance_paise: 0,
    });
    expect(invalidRate.status).toBe(400);
    expect(invalidRate.body.code).toBe('VALIDATION_ERROR');

    const newRate = 1_250_000; // ₹12,500
    const changed = await withCsrf(admin.agent.post('/api/settings/maintenance-rate'), admin.csrf).send({
      monthly_maintenance_paise: newRate,
    });
    expect(changed.status).toBe(200);
    expect(changed.body.updated_current_dues).toBe(1);
    expect(changed.body.settings.monthly_maintenance_paise).toBe(newRate);
    expect(changed.body.budget.current_monthly_paise).toBe(newRate);
    expect(changed.body.message).toContain('1 unpaid current-month due re-rated');

    const dec = await admin.agent.get('/api/maintenance?period=2026-12');
    const byUnit = (unit: string) => dec.body.rows.find((r: { unit_no: string }) => r.unit_no === unit);
    // No payments yet: base re-rated, existing fine preserved.
    expect(byUnit('E-501')).toMatchObject({
      base_amount_paise: newRate,
      fine_paise: FINE,
      total_payable_paise: newRate + FINE,
      balance_paise: newRate + FINE,
      status: 'OVERDUE',
    });
    // Dues with any payment keep the rate they were billed at.
    expect(byUnit('E-502')).toMatchObject({ base_amount_paise: BASE, paid_paise: 500_000, balance_paise: BASE - 500_000 + FINE });
    expect(byUnit('E-503')).toMatchObject({ base_amount_paise: BASE, paid_paise: BASE, balance_paise: 0, status: 'PAID' });

    const audit = h.db
      .prepare(`SELECT details FROM audit_logs WHERE action = 'MAINTENANCE_RATE_APPLIED' ORDER BY id DESC LIMIT 1`)
      .get() as { details: string };
    expect(JSON.parse(audit.details)).toMatchObject({ monthly_maintenance_paise: newRate, updated_current_dues: 1 });

    // Earlier periods are untouched; the new rate applies when January is billed.
    h.setNow('2027-01-05T06:00:00.000Z');
    const jan = await admin.agent.get('/api/maintenance?period=2027-01');
    expect(jan.body.rows).toHaveLength(3);
    expect(jan.body.rows.every((r: { base_amount_paise: number }) => r.base_amount_paise === newRate)).toBe(true);
    const decAgain = await admin.agent.get('/api/maintenance?period=2026-12');
    expect(decAgain.body.rows.find((r: { unit_no: string }) => r.unit_no === 'E-502').base_amount_paise).toBe(BASE);
    void unpaid;
  });
});

describe('maintenance reminders', () => {
  it('runs only from the 5th to the 10th, sends one reminder per unpaid family per day and is idempotent', async () => {
    const fake = createFakeMailer();
    const h = harness({ now: '2026-12-04T06:00:00.000Z', mailer: fake.mailer });
    const admin = await adminSession(h);
    const first = await onboardFamily(admin, { unit_no: 'F-601', email: 'aarav.sharma@example.test' });
    await onboardFamily(admin, {
      unit_no: 'F-602',
      family_name: 'The Menon Family',
      primary_contact: 'Lakshmi Menon',
      email: 'lakshmi.menon@example.test',
    });

    // Day 4: window is closed, nothing is sent or recorded.
    const tooEarly = await withCsrf(admin.agent.post('/api/maintenance/reminders/run'), admin.csrf);
    expect(tooEarly.status).toBe(409);
    expect(tooEarly.body.code).toBe('REMINDER_WINDOW_CLOSED');
    expect(fake.sent).toHaveLength(0);
    expect((h.db.prepare('SELECT COUNT(*) AS c FROM reminders').get() as { c: number }).c).toBe(0);

    // Day 5: both unpaid families get one reminder each.
    h.setNow('2026-12-05T06:00:00.000Z');
    const day5 = await withCsrf(admin.agent.post('/api/maintenance/reminders/run'), admin.csrf);
    expect(day5.status).toBe(200);
    expect(day5.body.result).toMatchObject({
      skipped: false,
      period: '2026-12',
      date: '2026-12-05',
      eligible: 2,
      reminders_created: 2,
      sent: 2,
      logged: 0,
      failed: 0,
      skipped_existing: 0,
    });
    expect(day5.body.message).toBe('2 reminders generated.');
    expect(fake.sent).toHaveLength(2);
    expect(fake.sent.map((m) => m.to).sort()).toEqual(['aarav.sharma@example.test', 'lakshmi.menon@example.test']);
    const mail = fake.sent.find((m) => m.to === 'aarav.sharma@example.test')!;
    expect(mail.subject).toContain('F-601');
    expect(mail.subject).toContain('Dec 2026');
    expect(mail.text).toContain('10 Dec 2026');
    expect(mail.text).toContain('₹11,300');
    expect(mail.text).not.toContain('aarav.sharma@example.test');

    // Stored reminders are masked and never persist the raw address.
    const stored = h.db.prepare('SELECT * FROM reminders ORDER BY id').all() as Array<Record<string, unknown>>;
    expect(stored).toHaveLength(2);
    expect(stored.every((r) => r.reminder_date === '2026-12-05' && r.status === 'SENT' && r.channel === 'EMAIL')).toBe(true);
    expect(stored.find((r) => r.family_id === first.id)!.recipient_masked).toBe('aa**********@example.test');
    expect(JSON.stringify(stored)).not.toContain('aarav.sharma@example.test');
    expect(JSON.stringify(stored)).not.toContain('lakshmi.menon@example.test');

    // Running again on the same day sends nothing new and creates no duplicate rows.
    const rerun = await withCsrf(admin.agent.post('/api/maintenance/reminders/run'), admin.csrf);
    expect(rerun.status).toBe(200);
    expect(rerun.body.result).toMatchObject({ reminders_created: 0, eligible: 2, skipped_existing: 2 });
    expect(rerun.body.message).toBe('No new reminders were required for today.');
    expect(fake.sent).toHaveLength(2);
    expect((h.db.prepare('SELECT COUNT(*) AS c FROM reminders').get() as { c: number }).c).toBe(2);

    // On day 6 the first family settles; only the remaining unpaid family is reminded.
    h.setNow('2026-12-06T06:00:00.000Z');
    const paid = await pay(admin, {
      family_id: first.id,
      period: '2026-12',
      amount_paise: BASE,
      paid_on: '2026-12-06',
    });
    expect(paid.status).toBe(201);
    const day6 = await withCsrf(admin.agent.post('/api/maintenance/reminders/run'), admin.csrf);
    expect(day6.status).toBe(200);
    expect(day6.body.result).toMatchObject({ date: '2026-12-06', eligible: 1, reminders_created: 1, sent: 1, skipped_existing: 0 });
    expect(fake.sent).toHaveLength(3);
    expect(fake.sent[2]!.to).toBe('lakshmi.menon@example.test');
    expect(day6.body.message).toBe('1 reminder generated.');

    // Day 11: the window has closed again.
    h.setNow('2026-12-11T06:00:00.000Z');
    const tooLate = await withCsrf(admin.agent.post('/api/maintenance/reminders/run'), admin.csrf);
    expect(tooLate.status).toBe(409);
    expect(tooLate.body.code).toBe('REMINDER_WINDOW_CLOSED');
    expect(fake.sent).toHaveLength(3);

    // The reminders API exposes only masked recipients and logs each manual run.
    const listed = await admin.agent.get('/api/maintenance/reminders?period=2026-12');
    expect(listed.status).toBe(200);
    expect(listed.body.reminders).toHaveLength(3);
    expect(JSON.stringify(listed.body)).not.toContain('lakshmi.menon@example.test');
    expect(listed.body.reminders[0]).toHaveProperty('recipient_masked');
    const runs = h.db.prepare(`SELECT details FROM audit_logs WHERE action = 'REMINDERS_RUN'`).all() as Array<{ details: string }>;
    expect(runs).toHaveLength(3); // Day 5 run, day 5 no-op rerun and day 6 run
    // Oldest first: the day 5 run created and sent 2, the rerun created 0.
    expect(JSON.parse(runs[0]!.details)).toMatchObject({ reminders_created: 2, sent: 2 });
    expect(JSON.parse(runs[1]!.details)).toMatchObject({ reminders_created: 0, skipped_existing: 2 });
    expect(JSON.parse(runs[2]!.details)).toMatchObject({ reminders_created: 1, sent: 1 });
  });

  it('retries failed deliveries on the same day without creating duplicate reminders', async () => {
    const fake = createFakeMailer();
    fake.failFor.add('aarav.sharma@example.test');
    const h = harness({ now: '2026-12-05T06:00:00.000Z', mailer: fake.mailer });
    const admin = await adminSession(h);
    const first = await onboardFamily(admin, { unit_no: 'G-701', email: 'aarav.sharma@example.test' });
    await onboardFamily(admin, {
      unit_no: 'G-702',
      family_name: 'The Pillai Family',
      primary_contact: 'Ravi Pillai',
      email: 'ravi.pillai@example.test',
    });

    const firstRun = await withCsrf(admin.agent.post('/api/maintenance/reminders/run'), admin.csrf);
    expect(firstRun.status).toBe(200);
    expect(firstRun.body.result).toMatchObject({ eligible: 2, reminders_created: 2, sent: 1, failed: 1, skipped_existing: 0 });
    const failedRow = h.db.prepare('SELECT status, error FROM reminders WHERE family_id = ?').get(first.id) as {
      status: string;
      error: string | null;
    };
    expect(failedRow.status).toBe('FAILED');
    expect(failedRow.error).toContain('Simulated');

    // The provider recovers; a rerun retries only the failed reminder.
    fake.failFor.clear();
    const retry = await withCsrf(admin.agent.post('/api/maintenance/reminders/run'), admin.csrf);
    expect(retry.status).toBe(200);
    expect(retry.body.result).toMatchObject({ eligible: 2, reminders_created: 1, sent: 1, failed: 0, skipped_existing: 1 });
    const rows = h.db.prepare('SELECT family_id, status, error FROM reminders ORDER BY family_id').all() as Array<{
      family_id: number;
      status: string;
      error: string | null;
    }>;
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.status === 'SENT' && r.error === null)).toBe(true);

    const settled = await withCsrf(admin.agent.post('/api/maintenance/reminders/run'), admin.csrf);
    expect(settled.body.result).toMatchObject({ reminders_created: 0, skipped_existing: 2 });
  });
});
