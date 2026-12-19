import { afterEach, describe, expect, it } from 'vitest';
import {
  createHarness,
  createStaff,
  login,
  withCsrf,
  type LoggedIn,
  type TestHarness,
  type TestUser,
} from './helpers.js';

const harnesses: TestHarness[] = [];

function harness(): TestHarness {
  const h = createHarness({ now: '2026-12-18T06:00:00.000Z' });
  harnesses.push(h);
  return h;
}

afterEach(() => {
  while (harnesses.length > 0) harnesses.pop()!.close();
});

interface Staff {
  h: TestHarness;
  admin: TestUser;
  maker: TestUser;
  checker: TestUser;
  adminSession: LoggedIn;
  makerSession: LoggedIn;
  checkerSession: LoggedIn;
}

async function setup(): Promise<Staff> {
  const h = harness();
  const staff = createStaff(h);
  const adminSession = await login(h.app, 'admin');
  const makerSession = await login(h.app, 'maker');
  const checkerSession = await login(h.app, 'checker');
  for (const s of [adminSession, makerSession, checkerSession]) expect(s.res.status).toBe(200);
  return { h, ...staff, adminSession, makerSession, checkerSession };
}

function submitRequest(session: LoggedIn, overrides: Record<string, unknown> = {}) {
  return withCsrf(session.agent.post('/api/payment-requests'), session.csrf).send({
    vendor_name: 'Shield Security Services',
    invoice_no: 'INV-2026-001',
    invoice_date: '2026-12-15',
    invoice_amount_paise: 5_000_000,
    request_amount_paise: 4_500_000,
    category: 'Security Services',
    due_date: '2026-12-25',
    description: 'December guard deployment',
    ...overrides,
  });
}

function decide(session: LoggedIn, id: number, decision: 'APPROVE' | 'REJECT', reason?: string) {
  return withCsrf(session.agent.post(`/api/payment-requests/${id}/decision`), session.csrf).send({ decision, reason });
}

function markPaid(session: LoggedIn, id: number, overrides: Record<string, unknown> = {}) {
  return withCsrf(session.agent.post(`/api/payment-requests/${id}/mark-paid`), session.csrf).send({
    paid_on: '2026-12-18',
    payment_reference: 'NEFT-900001',
    payment_mode: 'BANK_TRANSFER',
    ...overrides,
  });
}

function submitActivity(session: LoggedIn, overrides: Record<string, unknown> = {}) {
  return withCsrf(session.agent.post('/api/activities'), session.csrf).send({
    title: 'Lift AMC renewal',
    description: 'Annual maintenance contract for the two lifts',
    category: 'Repairs & Maintenance',
    type: 'COST',
    estimated_cost_paise: 1_000_000,
    vendor: 'LiftCare Systems',
    planned_start: '2026-12-20',
    planned_end: '2026-12-31',
    ...overrides,
  });
}

function decideActivity(session: LoggedIn, id: number, decision: 'APPROVE' | 'REJECT', reason?: string) {
  return withCsrf(session.agent.post(`/api/activities/${id}/decision`), session.csrf).send({ decision, reason });
}

function updateActivity(session: LoggedIn, id: number, body: Record<string, unknown>) {
  return withCsrf(session.agent.patch(`/api/activities/${id}/status`), session.csrf).send(body);
}

describe('outward payment requests: maker submits, checker approves', () => {
  it('runs the full submit → approve → mark-paid workflow with strict role separation', async () => {
    const { h, maker, checker, admin, makerSession, checkerSession, adminSession } = await setup();

    // Checkers cannot create payment requests; makers and admins can.
    const checkerSubmit = await submitRequest(checkerSession);
    expect(checkerSubmit.status).toBe(403);
    expect(checkerSubmit.body.code).toBe('FORBIDDEN');

    const submitted = await submitRequest(makerSession);
    expect(submitted.status).toBe(201);
    expect(submitted.body.message).toBe('Payment request submitted for checker approval.');
    const request = submitted.body.request;
    expect(request).toMatchObject({
      request_no: 'PAY-202612-0001',
      vendor_name: 'Shield Security Services',
      invoice_no: 'INV-2026-001',
      invoice_date: '2026-12-15',
      invoice_amount_paise: 5_000_000,
      request_amount_paise: 4_500_000,
      category: 'Security Services',
      due_date: '2026-12-25',
      status: 'PENDING_APPROVAL',
      created_by: maker.id,
      created_by_name: 'Maker Tester',
      approved_by: null,
      approved_at: null,
      paid_by: null,
      paid_at: null,
    });

    // Only checkers may decide; makers and admins are both refused.
    for (const session of [makerSession, adminSession]) {
      const denied = await decide(session, request.id, 'APPROVE');
      expect(denied.status).toBe(403);
      expect(denied.body.code).toBe('FORBIDDEN');
    }

    // Payments cannot be released while a request is awaiting approval.
    const early = await markPaid(makerSession, request.id);
    expect(early.status).toBe(409);
    expect(early.body.code).toBe('APPROVAL_REQUIRED');

    const rejectNoReason = await decide(checkerSession, request.id, 'REJECT');
    expect(rejectNoReason.status).toBe(400);
    expect(rejectNoReason.body.code).toBe('REASON_REQUIRED');

    const approved = await decide(checkerSession, request.id, 'APPROVE');
    expect(approved.status).toBe(200);
    expect(approved.body.message).toBe('Payment request approved.');
    expect(approved.body.request).toMatchObject({
      status: 'APPROVED',
      approved_by: checker.id,
      approved_by_name: 'Checker Tester',
      rejection_reason: null,
    });
    expect(approved.body.request.approved_at).toBe(h.nowIso());

    const reviewedTwice = await decide(checkerSession, request.id, 'REJECT', 'Changed my mind');
    expect(reviewedTwice.status).toBe(409);
    expect(reviewedTwice.body.code).toBe('ALREADY_REVIEWED');

    // Checkers only approve; they cannot release payments.
    const checkerPaid = await markPaid(checkerSession, request.id);
    expect(checkerPaid.status).toBe(403);

    // Payment date and reference validations.
    const futureDated = await markPaid(makerSession, request.id, { paid_on: '2026-12-19' });
    expect(futureDated.status).toBe(400);
    expect(futureDated.body.code).toBe('INVALID_PAYMENT_DATE');

    const beforeInvoice = await markPaid(makerSession, request.id, { paid_on: '2026-12-14' });
    expect(beforeInvoice.status).toBe(400);
    expect(beforeInvoice.body.code).toBe('INVALID_PAYMENT_DATE');

    const beforeApproval = await markPaid(makerSession, request.id, { paid_on: '2026-12-17' });
    expect(beforeApproval.status).toBe(400);
    expect(beforeApproval.body.code).toBe('INVALID_PAYMENT_DATE');

    const noReference = await markPaid(makerSession, request.id, { payment_reference: '' });
    expect(noReference.status).toBe(400);
    expect(noReference.body.code).toBe('VALIDATION_ERROR');

    const badMode = await markPaid(makerSession, request.id, { payment_mode: 'CRYPTO' });
    expect(badMode.status).toBe(400);

    const paid = await markPaid(makerSession, request.id, {
      paid_on: '2026-12-18',
      payment_reference: 'NEFT-900001',
      payment_mode: 'BANK_TRANSFER',
    });
    expect(paid.status).toBe(200);
    expect(paid.body.message).toBe('PAY-202612-0001 marked as paid.');
    expect(paid.body.request).toMatchObject({
      status: 'PAID',
      paid_by: maker.id,
      paid_by_name: 'Maker Tester',
      paid_at: '2026-12-18',
      payment_reference: 'NEFT-900001',
      payment_mode: 'BANK_TRANSFER',
    });

    const paidTwice = await markPaid(makerSession, request.id);
    expect(paidTwice.status).toBe(409);
    expect(paidTwice.body.code).toBe('INVALID_STATUS');

    const actions = (h.db.prepare('SELECT action FROM audit_logs ORDER BY id').all() as Array<{ action: string }>).map(
      (r) => r.action,
    );
    expect(actions).toContain('PAYMENT_REQUEST_SUBMITTED');
    expect(actions).toContain('PAYMENT_REQUEST_APPROVED');
    expect(actions).toContain('PAYMENT_MARKED_PAID');
    expect((await makerSession.agent.get('/api/payment-requests')).body.requests).toHaveLength(1);
    void admin;
  });

  it('allows admins to submit and settle requests, and checkers to list them', async () => {
    const { admin, maker, checkerSession, adminSession, checker } = await setup();
    const submitted = await submitRequest(adminSession, { invoice_no: 'INV-ADMIN-01' });
    expect(submitted.status).toBe(201);
    expect(submitted.body.request).toMatchObject({ created_by: admin.id, created_by_name: 'Admin Tester' });

    const approved = await decide(checkerSession, submitted.body.request.id, 'APPROVE');
    expect(approved.status).toBe(200);
    expect(approved.body.request.approved_by).toBe(checker.id);

    const list = await checkerSession.agent.get('/api/payment-requests?status=APPROVED');
    expect(list.status).toBe(200);
    expect(list.body.requests).toHaveLength(1);
    expect(list.body.pending_summary).toEqual({ count: 0, total_paise: 0 });

    // Admin is not the approver, so the admin can settle the approved request.
    const paid = await markPaid(adminSession, submitted.body.request.id, {
      paid_on: '2026-12-18',
      payment_reference: 'UPI-445566',
      payment_mode: 'UPI',
    });
    expect(paid.status).toBe(200);
    expect(paid.body.request).toMatchObject({ status: 'PAID', paid_by: admin.id, paid_at: '2026-12-18' });
    void maker;
  });

  it('refuses to let the approver also mark the payment as paid', async () => {
    const { h, maker, makerSession, checkerSession, adminSession } = await setup();
    const submitted = await submitRequest(makerSession);
    const id = submitted.body.request.id as number;
    expect((await decide(checkerSession, id, 'APPROVE')).status).toBe(200);

    // Simulate the approver also holding the maker role by pointing approved_by at the maker.
    h.db.prepare('UPDATE payment_requests SET approved_by = ? WHERE id = ?').run(maker.id, id);
    const blocked = await markPaid(makerSession, id);
    expect(blocked.status).toBe(403);
    expect(blocked.body.code).toBe('MAKER_CHECKER_VIOLATION');

    // A different, non-approving user can still settle it.
    const ok = await markPaid(adminSession, id);
    expect(ok.status).toBe(200);
    expect(ok.body.request.status).toBe('PAID');
  });
});

describe('payment request validation, rejection and duplicate invoices', () => {
  it('rejects invalid submissions with structured errors', async () => {
    const { makerSession } = await setup();
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ request_amount_paise: 5_000_001 }, 'VALIDATION_ERROR'],
      [{ invoice_amount_paise: 0 }, 'VALIDATION_ERROR'],
      [{ request_amount_paise: -5 }, 'VALIDATION_ERROR'],
      [{ due_date: '2026-12-14' }, 'VALIDATION_ERROR'],
      [{ invoice_date: '2026-02-30' }, 'VALIDATION_ERROR'],
      [{ invoice_no: 'INV 001' }, 'VALIDATION_ERROR'],
      [{ invoice_no: '' }, 'VALIDATION_ERROR'],
      [{ vendor_name: 'A' }, 'VALIDATION_ERROR'],
      [{ category: 'Luxury Yacht' }, 'VALIDATION_ERROR'],
      [{ description: 'x'.repeat(501) }, 'VALIDATION_ERROR'],
    ];
    for (const [override, code] of cases) {
      const res = await submitRequest(makerSession, override);
      expect(res.status, JSON.stringify(override)).toBe(400);
      expect(res.body.code, JSON.stringify(override)).toBe(code);
    }
    const none = await withCsrf(makerSession.agent.post('/api/payment-requests'), makerSession.csrf).send({});
    expect(none.status).toBe(400);
    expect(none.body.code).toBe('VALIDATION_ERROR');
    expect((await makerSession.agent.get('/api/payment-requests')).body.requests).toHaveLength(0);
  });

  it('blocks duplicate vendor invoices until the earlier request is rejected', async () => {
    const { makerSession, checkerSession } = await setup();
    const first = await submitRequest(makerSession, {
      vendor_name: 'Acme Elevators',
      invoice_no: 'INV-77',
      invoice_amount_paise: 2_000_000,
      request_amount_paise: 2_000_000,
    });
    expect(first.status).toBe(201);

    const duplicate = await submitRequest(makerSession, {
      vendor_name: 'acme elevators',
      invoice_no: 'inv-77',
      invoice_amount_paise: 2_000_000,
      request_amount_paise: 2_000_000,
    });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.code).toBe('DUPLICATE_INVOICE');
    expect(duplicate.body.error).toContain(first.body.request.request_no);

    // Same invoice number from another vendor, or another invoice from the same vendor, is fine.
    const otherVendor = await submitRequest(makerSession, {
      vendor_name: 'Bright Lights Pvt Ltd',
      invoice_no: 'INV-77',
      invoice_amount_paise: 2_000_000,
      request_amount_paise: 2_000_000,
    });
    expect(otherVendor.status).toBe(201);
    const otherInvoice = await submitRequest(makerSession, {
      vendor_name: 'Acme Elevators',
      invoice_no: 'INV-78',
      invoice_amount_paise: 2_000_000,
      request_amount_paise: 2_000_000,
    });
    expect(otherInvoice.status).toBe(201);
    expect(otherInvoice.body.request.request_no).toBe('PAY-202612-0003');

    // Checker rejects the first request with a reason.
    const rejected = await decide(checkerSession, first.body.request.id, 'REJECT', 'Invoice does not match the purchase order.');
    expect(rejected.status).toBe(200);
    expect(rejected.body.message).toBe('Payment request rejected.');
    expect(rejected.body.request).toMatchObject({
      status: 'REJECTED',
      rejection_reason: 'Invoice does not match the purchase order.',
    });

    // A rejected request is final and never payable.
    expect((await decide(checkerSession, first.body.request.id, 'APPROVE')).status).toBe(409);
    const payRejected = await markPaid(makerSession, first.body.request.id);
    expect(payRejected.status).toBe(409);
    expect(payRejected.body.code).toBe('INVALID_STATUS');

    // Once rejected, the corrected invoice reference can be submitted again.
    const resubmitted = await submitRequest(makerSession, {
      vendor_name: 'Acme Elevators',
      invoice_no: 'INV-77',
      invoice_amount_paise: 2_000_000,
      request_amount_paise: 2_000_000,
    });
    expect(resubmitted.status).toBe(201);
    expect(resubmitted.body.request.request_no).toBe('PAY-202612-0004');

    // Reviewing an unknown request is a 404.
    const missing = await decide(checkerSession, 999_999, 'APPROVE');
    expect(missing.status).toBe(404);
    expect(missing.body.code).toBe('PAYMENT_REQUEST_NOT_FOUND');
  });
});

describe('activities and activity budget enforcement', () => {
  it('captures cost and non-cost activities and requires checker approval before payment requests', async () => {
    const { h, maker, checker, makerSession, checkerSession, adminSession } = await setup();

    const invalidCost = await submitActivity(makerSession, { estimated_cost_paise: 0 });
    expect(invalidCost.status).toBe(400);
    expect(invalidCost.body.code).toBe('VALIDATION_ERROR');

    const badDates = await submitActivity(makerSession, { planned_start: '2026-12-31', planned_end: '2026-12-01' });
    expect(badDates.status).toBe(400);

    const cost = await submitActivity(makerSession);
    expect(cost.status).toBe(201);
    const activity = cost.body.activity;
    expect(activity).toMatchObject({
      title: 'Lift AMC renewal',
      type: 'COST',
      category: 'Repairs & Maintenance',
      estimated_cost_paise: 1_000_000,
      actual_cost_paise: 0,
      status: 'PENDING_APPROVAL',
      created_by: maker.id,
      approved_by: null,
      committed_paise: 0,
      paid_paise: 0,
    });

    const nonCost = await submitActivity(makerSession, {
      title: 'Diwali decoration',
      description: 'Volunteer-led decoration for the lobby',
      category: 'Community Events',
      type: 'NON_COST',
      estimated_cost_paise: 500_000,
      vendor: null,
      planned_start: '2026-12-20',
      planned_end: '2026-12-22',
    });
    expect(nonCost.status).toBe(201);
    // Non-cost activities never carry a cost estimate.
    expect(nonCost.body.activity).toMatchObject({ type: 'NON_COST', estimated_cost_paise: 0, actual_cost_paise: 0 });

    // Only checkers can decide on activities.
    for (const session of [makerSession, adminSession]) {
      expect((await decideActivity(session, activity.id, 'APPROVE')).status).toBe(403);
    }
    const noReason = await decideActivity(checkerSession, activity.id, 'REJECT');
    expect(noReason.status).toBe(400);
    expect(noReason.body.code).toBe('REASON_REQUIRED');

    // A pending activity cannot back a payment request.
    const beforeApproval = await submitRequest(makerSession, {
      activity_id: activity.id,
      invoice_no: 'INV-LIFT-01',
      vendor_name: 'LiftCare Systems',
      category: 'Repairs & Maintenance',
      request_amount_paise: 600_000,
      invoice_amount_paise: 600_000,
    });
    expect(beforeApproval.status).toBe(409);
    expect(beforeApproval.body.code).toBe('ACTIVITY_NOT_APPROVED');

    // Non-cost activities cannot back a payment request at all.
    const nonCostLink = await submitRequest(makerSession, {
      activity_id: nonCost.body.activity.id,
      invoice_no: 'INV-DIWALI-01',
      category: 'Community Events',
      request_amount_paise: 50_000,
      invoice_amount_paise: 50_000,
    });
    expect(nonCostLink.status).toBe(400);
    expect(nonCostLink.body.code).toBe('ACTIVITY_NOT_COST');

    const missingLink = await submitRequest(makerSession, {
      activity_id: 999_999,
      invoice_no: 'INV-MISSING-01',
      category: 'Repairs & Maintenance',
      request_amount_paise: 50_000,
      invoice_amount_paise: 50_000,
    });
    expect(missingLink.status).toBe(404);
    expect(missingLink.body.code).toBe('ACTIVITY_NOT_FOUND');

    // An activity cannot be started until a checker has approved it.
    const tooSoon = await updateActivity(makerSession, activity.id, { status: 'IN_PROGRESS' });
    expect(tooSoon.status).toBe(409);
    expect(tooSoon.body.code).toBe('INVALID_TRANSITION');

    const approved = await decideActivity(checkerSession, activity.id, 'APPROVE');
    expect(approved.status).toBe(200);
    expect(approved.body.activity).toMatchObject({
      status: 'APPROVED',
      approved_by: checker.id,
      approved_by_name: 'Checker Tester',
      approved_at: h.nowIso(),
    });
    expect((await decideActivity(checkerSession, activity.id, 'REJECT', 'too late')).status).toBe(409);

    // The non-cost activity is approved separately.
    const nonCostApproved = await decideActivity(checkerSession, nonCost.body.activity.id, 'APPROVE');
    expect(nonCostApproved.status).toBe(200);
    expect(nonCostApproved.body.activity).toMatchObject({ status: 'APPROVED', type: 'NON_COST' });

    const started = await updateActivity(makerSession, activity.id, { status: 'IN_PROGRESS', progress_note: 'Work started' });
    expect(started.status).toBe(200);
    expect(started.body.activity).toMatchObject({ status: 'IN_PROGRESS', progress_note: 'Work started' });
    expect((await updateActivity(checkerSession, activity.id, { status: 'COMPLETED' })).status).toBe(403);

    const completed = await updateActivity(makerSession, activity.id, {
      status: 'COMPLETED',
      progress_note: 'Both lifts serviced',
      actual_cost_paise: 950_000,
    });
    expect(completed.status).toBe(200);
    expect(completed.body.activity).toMatchObject({ status: 'COMPLETED', actual_cost_paise: 950_000 });
    const reopen = await updateActivity(makerSession, activity.id, { status: 'CANCELLED', progress_note: 'Reopen?' });
    expect(reopen.status).toBe(409);
    expect(reopen.body.code).toBe('INVALID_TRANSITION');

    // Cancelling a non-cost activity requires a note and never records cost.
    const cancelNoNote = await updateActivity(makerSession, nonCost.body.activity.id, { status: 'CANCELLED' });
    expect(cancelNoNote.status).toBe(400);
    expect(cancelNoNote.body.code).toBe('NOTE_REQUIRED');
    const cancelled = await updateActivity(makerSession, nonCost.body.activity.id, {
      status: 'CANCELLED',
      progress_note: 'Residents will decorate themselves',
      actual_cost_paise: 999_999,
    });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.activity).toMatchObject({ status: 'CANCELLED', actual_cost_paise: 0 });

    const actions = (h.db.prepare('SELECT action FROM audit_logs').all() as Array<{ action: string }>).map(
      (r) => r.action,
    );
    expect(actions).toContain('ACTIVITY_SUBMITTED');
    expect(actions).toContain('ACTIVITY_APPROVED');
    expect(actions).toContain('ACTIVITY_UPDATED');
  });

  it('caps committed payment requests at the approved activity estimate and frees budget on rejection', async () => {
    const { makerSession, checkerSession } = await setup();
    const submitted = await submitActivity(makerSession, { title: 'Security cabin repaint', estimated_cost_paise: 1_000_000 });
    const activityId = submitted.body.activity.id as number;
    expect((await decideActivity(checkerSession, activityId, 'APPROVE')).status).toBe(200);

    const first = await submitRequest(makerSession, {
      activity_id: activityId,
      vendor_name: 'ColourWorks',
      invoice_no: 'CW-1001',
      category: 'Repairs & Maintenance',
      invoice_amount_paise: 600_000,
      request_amount_paise: 600_000,
    });
    expect(first.status).toBe(201);

    const getActivity = async () => {
      const res = await makerSession.agent.get('/api/activities');
      return res.body.activities.find((a: { id: number }) => a.id === activityId);
    };
    expect(await getActivity()).toMatchObject({ committed_paise: 600_000, paid_paise: 0 });

    const tooMuch = await submitRequest(makerSession, {
      activity_id: activityId,
      vendor_name: 'ColourWorks',
      invoice_no: 'CW-1002',
      category: 'Repairs & Maintenance',
      invoice_amount_paise: 500_000,
      request_amount_paise: 500_000,
    });
    expect(tooMuch.status).toBe(400);
    expect(tooMuch.body.code).toBe('ACTIVITY_BUDGET_EXCEEDED');
    expect(tooMuch.body.details.remaining_paise).toBe(400_000);

    const second = await submitRequest(makerSession, {
      activity_id: activityId,
      vendor_name: 'ColourWorks',
      invoice_no: 'CW-1002',
      category: 'Repairs & Maintenance',
      invoice_amount_paise: 400_000,
      request_amount_paise: 400_000,
    });
    expect(second.status).toBe(201);
    expect(await getActivity()).toMatchObject({ committed_paise: 1_000_000 });

    const overByOne = await submitRequest(makerSession, {
      activity_id: activityId,
      vendor_name: 'ColourWorks',
      invoice_no: 'CW-1003',
      category: 'Repairs & Maintenance',
      invoice_amount_paise: 1,
      request_amount_paise: 1,
    });
    expect(overByOne.status).toBe(400);
    expect(overByOne.body.code).toBe('ACTIVITY_BUDGET_EXCEEDED');
    expect(overByOne.body.details.remaining_paise).toBe(0);

    // Rejecting the second request releases its committed budget.
    const rejected = await decide(
      checkerSession,
      second.body.request.id,
      'REJECT',
      'Duplicate invoice; the first invoice already covers the full job.',
    );
    expect(rejected.status).toBe(200);
    expect(await getActivity()).toMatchObject({ committed_paise: 600_000 });

    // Paying an approved request does not change the committed total.
    expect((await decide(checkerSession, first.body.request.id, 'APPROVE')).status).toBe(200);
    expect((await markPaid(makerSession, first.body.request.id)).status).toBe(200);
    expect(await getActivity()).toMatchObject({ committed_paise: 600_000, paid_paise: 600_000 });

    const third = await submitRequest(makerSession, {
      activity_id: activityId,
      vendor_name: 'ColourWorks',
      invoice_no: 'CW-1004',
      category: 'Repairs & Maintenance',
      invoice_amount_paise: 400_000,
      request_amount_paise: 400_000,
    });
    expect(third.status).toBe(201);
  });
});
