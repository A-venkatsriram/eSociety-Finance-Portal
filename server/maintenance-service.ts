import { getSettings, nowIso, setSetting, today, type AppContext } from './context.js';
import type { PaymentMode } from './constants.js';
import { HttpError } from './utils.js';
import {
  diffDays,
  formatDateLong,
  formatINR,
  isValidDateOnly,
  isValidPeriod,
  maskEmail,
  monthLongLabel,
  monthLabel,
  periodDueDate,
  periodOf,
  roundToHundredRupees,
} from './utils.js';

export type DueStatus = 'PENDING' | 'PARTIAL' | 'PAID' | 'OVERDUE';

export interface DueRow {
  id: number;
  family_id: number;
  unit_no: string;
  family_name: string;
  primary_contact: string;
  period: string;
  base_amount_paise: number;
  due_date: string;
  fine_paise: number;
  total_payable_paise: number;
  paid_paise: number;
  base_paid_paise: number;
  fine_paid_paise: number;
  balance_paise: number;
  status: DueStatus;
  last_payment_date: string | null;
  days_overdue: number;
  reminders_sent: number;
}

export interface DuesSummary {
  families: number;
  paid_families: number;
  defaulter_families: number;
  pending_families: number;
  partial_families: number;
  base_billed_paise: number;
  fines_paise: number;
  total_billed_paise: number;
  collected_paise: number;
  base_collected_paise: number;
  fine_collected_paise: number;
  outstanding_paise: number;
  collection_rate_pct: number;
}

export interface ReminderRunResult {
  skipped: boolean;
  reason?: string;
  period: string;
  date: string;
  eligible: number;
  reminders_created: number;
  sent: number;
  logged: number;
  failed: number;
  skipped_existing: number;
}

/** Generate monthly dues for every family that was active and billable in the period. Idempotent. */
export function ensureDuesForPeriod(ctx: AppContext, period: string, asOfDate?: string): void {
  if (!isValidPeriod(period)) {
    throw new HttpError(400, 'Billing period must be in YYYY-MM format.', 'VALIDATION_ERROR');
  }
  const asOf = asOfDate ?? today(ctx);
  // Future periods are never billed in advance.
  if (period > periodOf(asOf)) return;

  const settings = getSettings(ctx.db);
  const dueDate = periodDueDate(period, settings.due_day);
  ctx.db
    .prepare(
      `INSERT OR IGNORE INTO maintenance_dues
         (family_id, period, base_amount_paise, due_date, created_at)
       SELECT id, ?, ?, ?, ?
       FROM families
       WHERE is_active = 1 AND billing_start_period <= ?`,
    )
    .run(period, settings.monthly_maintenance_paise, dueDate, nowIso(ctx), period);
}

/**
 * Flat late fine: applied once when a due remains unpaid after its due date.
 * Dues cleared in full by the due date never receive a fine.
 */
export function applyOverdueFines(ctx: AppContext, asOfDate?: string, period?: string): number {
  const asOf = asOfDate ?? today(ctx);
  const settings = getSettings(ctx.db);
  if (settings.fine_paise <= 0) return 0;

  const params: unknown[] = [settings.fine_paise, nowIso(ctx), asOf];
  let periodClause = '';
  if (period) {
    periodClause = ' AND period = ?';
    params.push(period);
  }
  const result = ctx.db
    .prepare(
      `UPDATE maintenance_dues
       SET fine_paise = ?, fine_applied_at = ?
       WHERE fine_paise = 0
         AND due_date < ?
         AND (SELECT COALESCE(SUM(p.amount_paise), 0) FROM maintenance_payments p WHERE p.due_id = maintenance_dues.id) < base_amount_paise
         ${periodClause}`,
    )
    .run(...params);
  return result.changes;
}

export function getDueRows(ctx: AppContext, period: string, asOfDate?: string): DueRow[] {
  const asOf = asOfDate ?? today(ctx);
  ensureDuesForPeriod(ctx, period, asOf);
  applyOverdueFines(ctx, asOf, period);

  const raw = ctx.db
    .prepare(
      `SELECT d.id, d.family_id, f.unit_no, f.family_name, f.primary_contact,
              d.period, d.base_amount_paise, d.due_date, d.fine_paise,
              COALESCE(SUM(p.amount_paise), 0) AS paid_paise,
              COALESCE(SUM(p.base_component_paise), 0) AS base_paid_paise,
              COALESCE(SUM(p.fine_component_paise), 0) AS fine_paid_paise,
              MAX(p.paid_on) AS last_payment_date,
              (SELECT COUNT(*) FROM reminders r WHERE r.due_id = d.id) AS reminders_sent
       FROM maintenance_dues d
       JOIN families f ON f.id = d.family_id
       LEFT JOIN maintenance_payments p ON p.due_id = d.id
       WHERE d.period = ?
       GROUP BY d.id
       ORDER BY f.unit_no COLLATE NOCASE`,
    )
    .all(period) as Array<Omit<DueRow, 'total_payable_paise' | 'balance_paise' | 'status' | 'days_overdue'>>;

  return raw.map((row) => {
    const totalPayable = row.base_amount_paise + row.fine_paise;
    const balance = Math.max(0, totalPayable - row.paid_paise);
    let status: DueStatus;
    if (row.paid_paise >= totalPayable) {
      status = 'PAID';
    } else if (row.due_date < asOf) {
      status = 'OVERDUE';
    } else if (row.paid_paise > 0) {
      status = 'PARTIAL';
    } else {
      status = 'PENDING';
    }
    return {
      ...row,
      paid_paise: row.paid_paise,
      total_payable_paise: totalPayable,
      balance_paise: balance,
      status,
      days_overdue: status === 'OVERDUE' ? diffDays(row.due_date, asOf) : 0,
    };
  });
}

export function summarizeDues(rows: DueRow[]): DuesSummary {
  const baseBilled = rows.reduce((sum, r) => sum + r.base_amount_paise, 0);
  const fines = rows.reduce((sum, r) => sum + r.fine_paise, 0);
  const totalBilled = rows.reduce((sum, r) => sum + r.total_payable_paise, 0);
  const collected = rows.reduce((sum, r) => sum + Math.min(r.paid_paise, r.total_payable_paise), 0);
  const baseCollected = rows.reduce((sum, r) => sum + r.base_paid_paise, 0);
  const fineCollected = rows.reduce((sum, r) => sum + r.fine_paid_paise, 0);
  const outstanding = rows.reduce((sum, r) => sum + r.balance_paise, 0);
  return {
    families: rows.length,
    paid_families: rows.filter((r) => r.status === 'PAID').length,
    defaulter_families: rows.filter((r) => r.status === 'OVERDUE').length,
    pending_families: rows.filter((r) => r.status === 'PENDING').length,
    partial_families: rows.filter((r) => r.status === 'PARTIAL').length,
    base_billed_paise: baseBilled,
    fines_paise: fines,
    total_billed_paise: totalBilled,
    collected_paise: collected,
    base_collected_paise: baseCollected,
    fine_collected_paise: fineCollected,
    outstanding_paise: outstanding,
    collection_rate_pct: totalBilled > 0 ? Math.round((collected / totalBilled) * 1000) / 10 : 0,
  };
}

export interface RecordPaymentInput {
  family_id: number;
  period: string;
  amount_paise: number;
  paid_on: string;
  mode: PaymentMode;
  reference?: string | null;
  notes?: string | null;
}

export interface RecordedPayment {
  id: number;
  receipt_no: string;
  due_id: number;
  family_id: number;
  unit_no: string;
  family_name: string;
  period: string;
  amount_paise: number;
  base_component_paise: number;
  fine_component_paise: number;
  paid_on: string;
  mode: PaymentMode;
  reference: string | null;
  notes: string | null;
  created_at: string;
  due: DueRow;
}

export function recordMaintenancePayment(
  ctx: AppContext,
  input: RecordPaymentInput,
  userId: number,
): RecordedPayment {
  const asOf = today(ctx);
  if (!isValidDateOnly(input.paid_on) || input.paid_on > asOf) {
    throw new HttpError(400, 'Payment date cannot be in the future.', 'INVALID_PAYMENT_DATE');
  }
  if (!isValidPeriod(input.period) || input.period > periodOf(asOf)) {
    throw new HttpError(400, 'Payments can only be recorded for the current or a past billing period.', 'INVALID_PERIOD');
  }
  if (!Number.isInteger(input.amount_paise) || input.amount_paise <= 0) {
    throw new HttpError(400, 'Payment amount must be greater than zero.', 'INVALID_AMOUNT');
  }

  const tx = ctx.db.transaction(() => {
    ensureDuesForPeriod(ctx, input.period, asOf);
    applyOverdueFines(ctx, asOf, input.period);

    const due = ctx.db
      .prepare(
        `SELECT d.id, d.base_amount_paise, d.fine_paise, d.due_date, f.unit_no, f.family_name
         FROM maintenance_dues d JOIN families f ON f.id = d.family_id
         WHERE d.family_id = ? AND d.period = ?`,
      )
      .get(input.family_id, input.period) as
      | {
          id: number;
          base_amount_paise: number;
          fine_paise: number;
          due_date: string;
          unit_no: string;
          family_name: string;
        }
      | undefined;
    if (!due) {
      throw new HttpError(404, 'No maintenance due exists for this family in the selected period.', 'DUE_NOT_FOUND');
    }

    const paid = ctx.db
      .prepare(
        `SELECT COALESCE(SUM(amount_paise), 0) AS amount,
                COALESCE(SUM(base_component_paise), 0) AS base,
                COALESCE(SUM(fine_component_paise), 0) AS fine
         FROM maintenance_payments WHERE due_id = ?`,
      )
      .get(due.id) as { amount: number; base: number; fine: number };

    const baseRemaining = Math.max(0, due.base_amount_paise - paid.base);
    const fineRemaining = Math.max(0, due.fine_paise - paid.fine);
    const balance = baseRemaining + fineRemaining;

    if (balance <= 0) {
      throw new HttpError(409, 'This maintenance due is already fully paid.', 'ALREADY_PAID');
    }
    if (input.amount_paise > balance) {
      throw new HttpError(400, `Payment exceeds the outstanding balance of ${formatINR(balance)}.`, 'OVERPAYMENT', {
        balance_paise: balance,
      });
    }

    // Allocate to base maintenance first, then the late fine.
    const baseComponent = Math.min(input.amount_paise, baseRemaining);
    const fineComponent = input.amount_paise - baseComponent;

    const prefix = `RCPT-${input.paid_on.slice(0, 7).replace('-', '')}-`;
    const countRow = ctx.db
      .prepare('SELECT COUNT(*) AS count FROM maintenance_payments WHERE receipt_no LIKE ?')
      .get(`${prefix}%`) as { count: number };
    const receiptNo = `${prefix}${String(countRow.count + 1).padStart(4, '0')}`;
    const createdAt = nowIso(ctx);

    const result = ctx.db
      .prepare(
        `INSERT INTO maintenance_payments
          (receipt_no, due_id, family_id, amount_paise, base_component_paise, fine_component_paise,
           paid_on, mode, reference, notes, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        receiptNo,
        due.id,
        input.family_id,
        input.amount_paise,
        baseComponent,
        fineComponent,
        input.paid_on,
        input.mode,
        input.reference?.trim() || null,
        input.notes?.trim() || null,
        userId,
        createdAt,
      );

    return {
      id: Number(result.lastInsertRowid),
      receipt_no: receiptNo,
      due_id: due.id,
      family_id: input.family_id,
      unit_no: due.unit_no,
      family_name: due.family_name,
      period: input.period,
      amount_paise: input.amount_paise,
      base_component_paise: baseComponent,
      fine_component_paise: fineComponent,
      paid_on: input.paid_on,
      mode: input.mode,
      reference: input.reference?.trim() || null,
      notes: input.notes?.trim() || null,
      created_at: createdAt,
    };
  });

  const payment = tx();
  const dueRow = getDueRows(ctx, input.period, asOf).find((row) => row.id === payment.due_id);
  if (!dueRow) throw new HttpError(500, 'Unable to reload the updated maintenance due.', 'INTERNAL_ERROR');
  return { ...payment, due: dueRow };
}

export function getReminderWindow(ctx: AppContext): { startDay: number; endDay: number; openToday: boolean } {
  const settings = getSettings(ctx.db);
  const day = Number(today(ctx).slice(8, 10));
  return {
    startDay: settings.reminder_start_day,
    endDay: settings.reminder_end_day,
    openToday: day >= settings.reminder_start_day && day <= settings.reminder_end_day,
  };
}

interface ReminderRow {
  id: number;
  due_id: number;
  family_id: number;
  period: string;
  reminder_date: string;
  recipient_masked: string;
  channel: string;
  status: 'SENT' | 'LOGGED' | 'FAILED';
  subject: string;
  body: string;
  error: string | null;
  created_at: string;
}

/**
 * Sends one reminder per unpaid family per day inside the configured window
 * (5th–10th). Safe to run repeatedly: unique(due_id, reminder_date) prevents
 * duplicate emails; failed deliveries are retried.
 */
export async function runReminders(ctx: AppContext, asOfDate?: string): Promise<ReminderRunResult> {
  const asOf = asOfDate ?? today(ctx);
  if (!isValidDateOnly(asOf)) {
    throw new HttpError(400, 'Reminder date is invalid.', 'VALIDATION_ERROR');
  }
  const settings = getSettings(ctx.db);
  const day = Number(asOf.slice(8, 10));
  const period = periodOf(asOf);
  const baseResult: ReminderRunResult = {
    skipped: false,
    period,
    date: asOf,
    eligible: 0,
    reminders_created: 0,
    sent: 0,
    logged: 0,
    failed: 0,
    skipped_existing: 0,
  };

  if (day < settings.reminder_start_day || day > settings.reminder_end_day) {
    return {
      ...baseResult,
      skipped: true,
      reason: `Reminders are generated only from day ${settings.reminder_start_day} to day ${settings.reminder_end_day} of each month.`,
    };
  }

  const rows = getDueRows(ctx, period, asOf);
  const unpaid = rows.filter((row) => row.status !== 'PAID');
  baseResult.eligible = unpaid.length;

  const findExisting = ctx.db.prepare('SELECT * FROM reminders WHERE due_id = ? AND reminder_date = ?');
  const findFamily = ctx.db.prepare('SELECT email_enc FROM families WHERE id = ?');
  const upsert = ctx.db.prepare(
    `INSERT INTO reminders
       (due_id, family_id, period, reminder_date, recipient_masked, channel, status, subject, body, error, created_at)
     VALUES (?, ?, ?, ?, ?, 'EMAIL', ?, ?, ?, ?, ?)
     ON CONFLICT(due_id, reminder_date) DO UPDATE SET
       recipient_masked = excluded.recipient_masked,
       status = excluded.status,
       subject = excluded.subject,
       body = excluded.body,
       error = excluded.error,
       created_at = excluded.created_at`,
  );

  for (const row of unpaid) {
    const existing = findExisting.get(row.id, asOf) as ReminderRow | undefined;
    if (existing && existing.status !== 'FAILED') {
      baseResult.skipped_existing += 1;
      continue;
    }

    const family = findFamily.get(row.family_id) as { email_enc: string } | undefined;
    let recipient = '';
    let recipientMasked = 'unavailable';
    let decryptError: string | null = null;
    try {
      if (!family) throw new Error('Family record not found');
      recipient = ctx.cipher.decrypt(family.email_enc);
      recipientMasked = maskEmail(recipient);
    } catch {
      decryptError = 'Unable to read recipient email address.';
    }

    const subject = `Maintenance reminder · ${row.unit_no} · ${monthLabel(row.period)}`;
    const body = [
      `Dear ${row.primary_contact},`,
      '',
      `This is a gentle reminder that the monthly maintenance for ${row.unit_no} (${row.family_name}) for ${monthLongLabel(row.period)} is due by ${formatDateLong(row.due_date)}.`,
      '',
      `Outstanding amount: ${formatINR(row.balance_paise)}`,
      `Late fine: ${formatINR(settings.fine_paise)} if payment is received after ${formatDateLong(row.due_date)}.`,
      '',
      'You can pay through UPI, bank transfer, cheque or cash at the society office. Please quote your unit number as the payment reference.',
      '',
      'If you have already paid, kindly share the receipt with the society office so our records can be updated.',
      '',
      `Regards,`,
      `${settings.society_name} Accounts Team`,
    ].join('\n');

    let status: ReminderRow['status'] = 'FAILED';
    let error: string | null = decryptError;
    if (!decryptError) {
      try {
        const result = await ctx.mailer.send({ to: recipient, subject, text: body });
        status = result.status;
        error = result.error ?? null;
      } catch (err) {
        status = 'FAILED';
        error = (err as Error).message.slice(0, 300);
      }
    }

    upsert.run(
      row.id,
      row.family_id,
      row.period,
      asOf,
      recipientMasked,
      status,
      subject,
      body,
      error,
      nowIso(ctx),
    );
    baseResult.reminders_created += 1;
    if (status === 'SENT') baseResult.sent += 1;
    else if (status === 'LOGGED') baseResult.logged += 1;
    else baseResult.failed += 1;
  }

  return baseResult;
}

export interface ReminderView {
  id: number;
  due_id: number;
  family_id: number;
  unit_no: string;
  family_name: string;
  period: string;
  reminder_date: string;
  recipient_masked: string;
  channel: string;
  status: 'SENT' | 'LOGGED' | 'FAILED';
  subject: string;
  body: string;
  error: string | null;
  created_at: string;
}

export function listReminders(ctx: AppContext, period?: string, limit = 100): ReminderView[] {
  if (period && !isValidPeriod(period)) {
    throw new HttpError(400, 'Billing period must be in YYYY-MM format.', 'VALIDATION_ERROR');
  }
  if (period) ensureDuesForPeriod(ctx, period);
  const params: unknown[] = [];
  let where = '';
  if (period) {
    where = 'WHERE r.period = ?';
    params.push(period);
  }
  params.push(limit);
  return ctx.db
    .prepare(
      `SELECT r.id, r.due_id, r.family_id, f.unit_no, f.family_name, r.period, r.reminder_date,
              r.recipient_masked, r.channel, r.status, r.subject, r.body, r.error, r.created_at
       FROM reminders r JOIN families f ON f.id = r.family_id
       ${where}
       ORDER BY r.reminder_date DESC, r.id DESC
       LIMIT ?`,
    )
    .all(...params) as ReminderView[];
}

export interface BudgetSnapshot {
  active_families: number;
  corpus_funds_paise: number;
  cash_in_hand_paise: number;
  planned_annual_expenses_paise: number;
  available_funds_paise: number;
  funding_gap_paise: number;
  monthly_requirement_paise: number;
  raw_per_family_paise: number;
  suggested_monthly_paise: number;
  current_monthly_paise: number;
  formula_note: string;
}

/**
 * Suggested monthly maintenance per family:
 *   gap = max(0, planned annual expenses − (corpus funds + cash in hand))
 *   per family = ceil_to_₹100( gap / 12 / active families )
 */
export function computeBudget(ctx: AppContext): BudgetSnapshot {
  const settings = getSettings(ctx.db);
  const activeRow = ctx.db.prepare('SELECT COUNT(*) AS count FROM families WHERE is_active = 1').get() as {
    count: number;
  };
  const activeFamilies = activeRow.count;
  const available = settings.corpus_funds_paise + settings.cash_in_hand_paise;
  const gap = Math.max(0, settings.planned_annual_expenses_paise - available);
  const monthlyRequirement = gap / 12;
  const rawPerFamily = activeFamilies > 0 ? monthlyRequirement / activeFamilies : 0;
  const suggested = rawPerFamily > 0 ? roundToHundredRupees(rawPerFamily) : 0;

  return {
    active_families: activeFamilies,
    corpus_funds_paise: settings.corpus_funds_paise,
    cash_in_hand_paise: settings.cash_in_hand_paise,
    planned_annual_expenses_paise: settings.planned_annual_expenses_paise,
    available_funds_paise: available,
    funding_gap_paise: gap,
    monthly_requirement_paise: Math.round(monthlyRequirement),
    raw_per_family_paise: Math.round(rawPerFamily),
    suggested_monthly_paise: suggested,
    current_monthly_paise: settings.monthly_maintenance_paise,
    formula_note:
      'Funding gap = max(0, planned annual expenses − (corpus funds + cash in hand)). Suggested monthly maintenance = gap ÷ 12 ÷ active families, rounded up to the nearest ₹100.',
  };
}

/**
 * Change the monthly maintenance rate. Current-month dues with no payments yet
 * are re-rated so the new amount takes effect immediately; settled dues and
 * earlier months remain untouched.
 */
export function applyMaintenanceRate(ctx: AppContext, newRatePaise: number): { updated_current_dues: number } {
  if (!Number.isInteger(newRatePaise) || newRatePaise <= 0 || newRatePaise > 100_000_000_00) {
    throw new HttpError(400, 'Monthly maintenance must be a positive amount.', 'INVALID_AMOUNT');
  }
  const asOf = today(ctx);
  const period = periodOf(asOf);

  const tx = ctx.db.transaction(() => {
    ensureDuesForPeriod(ctx, period, asOf);
    setSetting(ctx.db, 'monthly_maintenance_paise', String(newRatePaise), nowIso(ctx));
    const result = ctx.db
      .prepare(
        `UPDATE maintenance_dues
         SET base_amount_paise = ?
         WHERE period = ?
           AND family_id IN (SELECT id FROM families WHERE is_active = 1)
           AND NOT EXISTS (SELECT 1 FROM maintenance_payments p WHERE p.due_id = maintenance_dues.id)`,
      )
      .run(newRatePaise, period);
    return result.changes;
  });

  const updated = tx();
  return { updated_current_dues: updated };
}
