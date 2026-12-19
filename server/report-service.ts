import { getSettings, today, type AppContext } from './context.js';
import {
  applyOverdueFines,
  ensureDuesForPeriod,
  getDueRows,
  summarizeDues,
  type DuesSummary,
} from './maintenance-service.js';
import {
  addDays,
  addMonthsToPeriod,
  diffDays,
  financialYearForDate,
  isValidDateOnly,
  isValidPeriod,
  monthLabel,
  parseFinancialYear,
  periodEndDate,
  periodOf,
  periodStartDate,
  shiftYears,
  HttpError,
} from './utils.js';

function assertDateRange(from: string, to: string): void {
  if (!isValidDateOnly(from) || !isValidDateOnly(to)) {
    throw new HttpError(400, 'Please provide valid from and to dates (YYYY-MM-DD).', 'VALIDATION_ERROR');
  }
  if (from > to) {
    throw new HttpError(400, 'The from date must be on or before the to date.', 'VALIDATION_ERROR');
  }
}

// ─── Inward payments ────────────────────────────────────────────────────────

export interface InwardPaymentRow {
  id: number;
  receipt_no: string;
  paid_on: string;
  family_id: number;
  unit_no: string;
  family_name: string;
  period: string;
  amount_paise: number;
  base_component_paise: number;
  fine_component_paise: number;
  mode: string;
  reference: string | null;
  notes: string | null;
}

export interface InwardReport {
  from: string;
  to: string;
  family_id: number | null;
  rows: InwardPaymentRow[];
  totals: {
    count: number;
    amount_paise: number;
    base_paise: number;
    fine_paise: number;
  };
}

export function inwardReport(
  ctx: AppContext,
  params: { from: string; to: string; family_id?: number | null },
): InwardReport {
  assertDateRange(params.from, params.to);
  const args: unknown[] = [params.from, params.to];
  let familyClause = '';
  if (params.family_id !== undefined && params.family_id !== null) {
    familyClause = 'AND p.family_id = ?';
    args.push(params.family_id);
  }
  const rows = ctx.db
    .prepare(
      `SELECT p.id, p.receipt_no, p.paid_on, p.family_id, f.unit_no, f.family_name, d.period,
              p.amount_paise, p.base_component_paise, p.fine_component_paise, p.mode, p.reference, p.notes
       FROM maintenance_payments p
       JOIN maintenance_dues d ON d.id = p.due_id
       JOIN families f ON f.id = p.family_id
       WHERE p.paid_on BETWEEN ? AND ? ${familyClause}
       ORDER BY p.paid_on DESC, p.id DESC`,
    )
    .all(...args) as InwardPaymentRow[];

  const totals = rows.reduce(
    (acc, row) => ({
      count: acc.count + 1,
      amount_paise: acc.amount_paise + row.amount_paise,
      base_paise: acc.base_paise + row.base_component_paise,
      fine_paise: acc.fine_paise + row.fine_component_paise,
    }),
    { count: 0, amount_paise: 0, base_paise: 0, fine_paise: 0 },
  );

  return { from: params.from, to: params.to, family_id: params.family_id ?? null, rows, totals };
}

// ─── Frequent delayed payers ────────────────────────────────────────────────

export interface DefaulterRow {
  family_id: number;
  unit_no: string;
  family_name: string;
  primary_contact: string;
  due_months: number;
  on_time_months: number;
  delayed_months: number;
  delayed_paid_months: number;
  currently_unpaid_delayed_months: number;
  total_delay_days: number;
  max_delay_days: number;
  avg_delay_days: number;
  fines_paise: number;
  outstanding_paise: number;
  delay_rate_pct: number;
  last_delayed_period: string;
}

export interface DefaultersReport {
  from: string;
  to: string;
  as_of: string;
  rows: DefaulterRow[];
  summary: {
    families_with_delays: number;
    chronic_families: number;
    total_delayed_months: number;
    total_fines_paise: number;
    total_outstanding_paise: number;
  };
}

interface DueForDelay {
  due_id: number;
  family_id: number;
  unit_no: string;
  family_name: string;
  primary_contact: string;
  period: string;
  base_amount_paise: number;
  fine_paise: number;
  due_date: string;
  paid_paise: number;
  last_paid_on: string | null;
}

export function defaultersReport(ctx: AppContext, params: { from: string; to: string }): DefaultersReport {
  assertDateRange(params.from, params.to);
  const asOf = today(ctx);
  const currentPeriod = periodOf(asOf);
  const fromPeriod = periodOf(params.from);
  const toPeriod = periodOf(params.to) < currentPeriod ? periodOf(params.to) : currentPeriod;

  applyOverdueFines(ctx, asOf);

  const base: DefaultersReport = {
    from: params.from,
    to: params.to,
    as_of: asOf,
    rows: [],
    summary: {
      families_with_delays: 0,
      chronic_families: 0,
      total_delayed_months: 0,
      total_fines_paise: 0,
      total_outstanding_paise: 0,
    },
  };
  if (fromPeriod > toPeriod) return base;

  const dues = ctx.db
    .prepare(
      `SELECT d.id AS due_id, d.family_id, f.unit_no, f.family_name, f.primary_contact,
              d.period, d.base_amount_paise, d.fine_paise, d.due_date,
              COALESCE(SUM(p.amount_paise), 0) AS paid_paise,
              MAX(p.paid_on) AS last_paid_on
       FROM maintenance_dues d
       JOIN families f ON f.id = d.family_id
       LEFT JOIN maintenance_payments p ON p.due_id = d.id
       WHERE d.period BETWEEN ? AND ?
       GROUP BY d.id`,
    )
    .all(fromPeriod, toPeriod) as DueForDelay[];

  const agg = new Map<number, DefaulterRow>();
  for (const due of dues) {
    const totalPayable = due.base_amount_paise + due.fine_paise;
    const fullyPaid = due.paid_paise >= totalPayable;
    let delayed = false;
    let daysLate = 0;
    let unpaidDelayed = false;

    if (fullyPaid) {
      const paidOn = due.last_paid_on ?? due.due_date;
      if (paidOn > due.due_date) {
        delayed = true;
        daysLate = diffDays(due.due_date, paidOn);
      }
    } else if (asOf > due.due_date) {
      delayed = true;
      unpaidDelayed = true;
      daysLate = diffDays(due.due_date, asOf);
    }

    let entry = agg.get(due.family_id);
    if (!entry) {
      entry = {
        family_id: due.family_id,
        unit_no: due.unit_no,
        family_name: due.family_name,
        primary_contact: due.primary_contact,
        due_months: 0,
        on_time_months: 0,
        delayed_months: 0,
        delayed_paid_months: 0,
        currently_unpaid_delayed_months: 0,
        total_delay_days: 0,
        max_delay_days: 0,
        avg_delay_days: 0,
        fines_paise: 0,
        outstanding_paise: 0,
        delay_rate_pct: 0,
        last_delayed_period: '',
      };
      agg.set(due.family_id, entry);
    }

    // Only settled dues or dues whose due date has passed have a determinable status.
    if (!fullyPaid && asOf <= due.due_date) continue;
    entry.due_months += 1;

    if (delayed) {
      entry.delayed_months += 1;
      entry.total_delay_days += daysLate;
      entry.max_delay_days = Math.max(entry.max_delay_days, daysLate);
      entry.fines_paise += due.fine_paise;
      if (unpaidDelayed) {
        entry.currently_unpaid_delayed_months += 1;
        entry.outstanding_paise += Math.max(0, totalPayable - due.paid_paise);
      } else {
        entry.delayed_paid_months += 1;
      }
      if (!entry.last_delayed_period || due.period > entry.last_delayed_period) {
        entry.last_delayed_period = due.period;
      }
    } else {
      entry.on_time_months += 1;
    }
  }

  const rows = [...agg.values()]
    .filter((row) => row.delayed_months > 0)
    .map((row) => ({
      ...row,
      avg_delay_days: Math.round((row.total_delay_days / row.delayed_months) * 10) / 10,
      delay_rate_pct: Math.round((row.delayed_months / row.due_months) * 1000) / 10,
    }))
    .sort(
      (a, b) =>
        b.delayed_months - a.delayed_months ||
        b.total_delay_days - a.total_delay_days ||
        b.outstanding_paise - a.outstanding_paise,
    );

  return {
    ...base,
    rows,
    summary: {
      families_with_delays: rows.length,
      chronic_families: rows.filter((r) => r.delay_rate_pct >= 40 && r.delayed_months >= 2).length,
      total_delayed_months: rows.reduce((sum, r) => sum + r.delayed_months, 0),
      total_fines_paise: rows.reduce((sum, r) => sum + r.fines_paise, 0),
      total_outstanding_paise: rows.reduce((sum, r) => sum + r.outstanding_paise, 0),
    },
  };
}

// ─── Yearly spending ────────────────────────────────────────────────────────

export interface SpendingRequestRow {
  id: number;
  request_no: string;
  vendor_name: string;
  invoice_no: string;
  invoice_date: string;
  invoice_amount_paise: number;
  request_amount_paise: number;
  category: string;
  description: string | null;
  activity_id: number | null;
  activity_title: string | null;
  status: string;
  due_date: string | null;
  paid_at: string | null;
  payment_reference: string | null;
  payment_mode: string | null;
  created_by_name: string | null;
  approved_by_name: string | null;
  paid_by_name: string | null;
}

export interface CategorySpend {
  category: string;
  total_paise: number;
  count: number;
  share_pct: number;
}

export interface MonthlySpend {
  period: string;
  label: string;
  total_paise: number;
}

export interface YearlySpendingReport {
  fy: string;
  start_date: string;
  end_date: string;
  effective_end_date: string;
  is_current: boolean;
  as_of: string;
  total_spent_paise: number;
  paid_count: number;
  categories: CategorySpend[];
  months: MonthlySpend[];
  requests: SpendingRequestRow[];
  approved_unpaid_paise: number;
  approved_unpaid_count: number;
  pending_approval_paise: number;
  pending_approval_count: number;
}

const SPENDING_SELECT = `
  SELECT pr.id, pr.request_no, pr.vendor_name, pr.invoice_no, pr.invoice_date,
         pr.invoice_amount_paise, pr.request_amount_paise, pr.category, pr.description,
         pr.activity_id, a.title AS activity_title, pr.status, pr.due_date, pr.paid_at,
         pr.payment_reference, pr.payment_mode,
         cu.full_name AS created_by_name, au.full_name AS approved_by_name, pu.full_name AS paid_by_name
  FROM payment_requests pr
  LEFT JOIN activities a ON a.id = pr.activity_id
  LEFT JOIN users cu ON cu.id = pr.created_by
  LEFT JOIN users au ON au.id = pr.approved_by
  LEFT JOIN users pu ON pu.id = pr.paid_by
`;

export function yearlySpendingReport(ctx: AppContext, fyLabel: string): YearlySpendingReport {
  const fy = parseFinancialYear(fyLabel);
  const asOf = today(ctx);
  const isCurrent = asOf >= fy.startDate && asOf <= fy.endDate;
  const effectiveEnd = isCurrent ? asOf : fy.endDate;

  const requests = ctx.db
    .prepare(
      `${SPENDING_SELECT}
       WHERE pr.status = 'PAID' AND pr.paid_at BETWEEN ? AND ?
       ORDER BY pr.paid_at DESC, pr.id DESC`,
    )
    .all(fy.startDate, effectiveEnd) as SpendingRequestRow[];

  const total = requests.reduce((sum, r) => sum + r.request_amount_paise, 0);

  const categoryMap = new Map<string, { total: number; count: number }>();
  for (const row of requests) {
    const entry = categoryMap.get(row.category) ?? { total: 0, count: 0 };
    entry.total += row.request_amount_paise;
    entry.count += 1;
    categoryMap.set(row.category, entry);
  }
  const categories: CategorySpend[] = [...categoryMap.entries()]
    .map(([category, v]) => ({
      category,
      total_paise: v.total,
      count: v.count,
      share_pct: total > 0 ? Math.round((v.total / total) * 1000) / 10 : 0,
    }))
    .sort((a, b) => b.total_paise - a.total_paise);

  const monthTotals = new Map<string, number>();
  for (const row of requests) {
    if (!row.paid_at) continue;
    const p = periodOf(row.paid_at);
    monthTotals.set(p, (monthTotals.get(p) ?? 0) + row.request_amount_paise);
  }
  const months: MonthlySpend[] = [];
  for (let i = 0; i < 12; i += 1) {
    const period = addMonthsToPeriod(`${fy.startYear}-04`, i);
    months.push({ period, label: monthLabel(period), total_paise: monthTotals.get(period) ?? 0 });
  }

  const approvedUnpaid = ctx.db
    .prepare(
      `SELECT COALESCE(SUM(request_amount_paise), 0) AS total, COUNT(*) AS count
       FROM payment_requests
       WHERE status = 'APPROVED' AND COALESCE(due_date, invoice_date) BETWEEN ? AND ?`,
    )
    .get(fy.startDate, fy.endDate) as { total: number; count: number };

  const pending = ctx.db
    .prepare(
      `SELECT COALESCE(SUM(request_amount_paise), 0) AS total, COUNT(*) AS count
       FROM payment_requests
       WHERE status = 'PENDING_APPROVAL' AND COALESCE(due_date, invoice_date) BETWEEN ? AND ?`,
    )
    .get(fy.startDate, fy.endDate) as { total: number; count: number };

  return {
    fy: fy.label,
    start_date: fy.startDate,
    end_date: fy.endDate,
    effective_end_date: effectiveEnd,
    is_current: isCurrent,
    as_of: asOf,
    total_spent_paise: total,
    paid_count: requests.length,
    categories,
    months,
    requests,
    approved_unpaid_paise: approvedUnpaid.total,
    approved_unpaid_count: approvedUnpaid.count,
    pending_approval_paise: pending.total,
    pending_approval_count: pending.count,
  };
}

// ─── YoY spending (max last 6 years) ────────────────────────────────────────

export interface YoyRow {
  fy: string;
  start_date: string;
  end_date: string;
  is_current: boolean;
  period_label: string;
  total_paise: number;
  comparison_period_label: string;
  comparison_paise: number;
  change_paise: number;
  change_pct: number | null;
  direction: 'up' | 'down' | 'flat';
}

export interface YoyReport {
  years: number;
  as_of: string;
  rows: YoyRow[];
  note: string;
}

function rangeLabel(start: string, end: string): string {
  const sameYear = start.slice(0, 4) === end.slice(0, 4);
  const startLabel = `${monthLabel(periodOf(start)).split(' ')[0]} ${start.slice(0, 4)}`;
  const endLabel = `${monthLabel(periodOf(end)).split(' ')[0]} ${end.slice(0, 4)}`;
  return sameYear ? `${startLabel} – ${endLabel.slice(0, 3)} ${end.slice(0, 4)}` : `${startLabel} – ${endLabel}`;
}

function paidBetween(ctx: AppContext, start: string, end: string): number {
  const row = ctx.db
    .prepare(
      `SELECT COALESCE(SUM(request_amount_paise), 0) AS total
       FROM payment_requests WHERE status = 'PAID' AND paid_at BETWEEN ? AND ?`,
    )
    .get(start, end) as { total: number };
  return row.total;
}

export function yoyReport(ctx: AppContext, requestedYears = 6): YoyReport {
  const asOf = today(ctx);
  const currentFy = financialYearForDate(asOf);
  const years = Math.min(6, Math.max(1, Math.trunc(requestedYears) || 6));
  const rows: YoyRow[] = [];

  for (let offset = years - 1; offset >= 0; offset -= 1) {
    const startYear = currentFy.startYear - offset;
    const isCurrent = startYear === currentFy.startYear;
    const start = `${startYear}-04-01`;
    const end = `${startYear + 1}-03-31`;
    const effectiveEnd = isCurrent ? asOf : end;
    const total = paidBetween(ctx, start, effectiveEnd);

    const priorStart = `${startYear - 1}-04-01`;
    const priorEnd = isCurrent ? shiftYears(asOf, -1) : `${startYear}-03-31`;
    const comparison = paidBetween(ctx, priorStart, priorEnd);
    const change = total - comparison;
    rows.push({
      fy: `${startYear}-${String((startYear + 1) % 100).padStart(2, '0')}`,
      start_date: start,
      end_date: end,
      is_current: isCurrent,
      period_label: isCurrent ? rangeLabel(start, asOf) : `Apr ${startYear} – Mar ${startYear + 1}`,
      total_paise: total,
      comparison_period_label: rangeLabel(priorStart, priorEnd),
      comparison_paise: comparison,
      change_paise: change,
      change_pct: comparison > 0 ? Math.round((change / comparison) * 1000) / 10 : null,
      direction: change > 0 ? 'up' : change < 0 ? 'down' : 'flat',
    });
  }

  return {
    years,
    as_of: asOf,
    rows,
    note: 'Completed financial years are compared with the full previous financial year. The current financial year is compared like-for-like with the same dates one year earlier.',
  };
}

// ─── Monthly payables ───────────────────────────────────────────────────────

export interface MonthlyPayablesReport {
  month: string;
  month_label: string;
  start_date: string;
  end_date: string;
  rows: SpendingRequestRow[];
  categories: Array<{
    category: string;
    total_paise: number;
    paid_paise: number;
    unpaid_paise: number;
    count: number;
  }>;
  totals: {
    total_paise: number;
    paid_paise: number;
    approved_unpaid_paise: number;
    pending_paise: number;
    count: number;
    paid_count: number;
    approved_count: number;
    pending_count: number;
  };
}

export function monthlyPayablesReport(ctx: AppContext, month: string): MonthlyPayablesReport {
  if (!isValidPeriod(month)) {
    throw new HttpError(400, 'Month must be in YYYY-MM format.', 'VALIDATION_ERROR');
  }
  const start = periodStartDate(month);
  const end = periodEndDate(month);

  const rows = ctx.db
    .prepare(
      `${SPENDING_SELECT}
       WHERE pr.status IN ('PENDING_APPROVAL', 'APPROVED', 'PAID')
         AND COALESCE(pr.due_date, pr.invoice_date) BETWEEN ? AND ?
       ORDER BY COALESCE(pr.due_date, pr.invoice_date) ASC, pr.id ASC`,
    )
    .all(start, end) as SpendingRequestRow[];

  const catMap = new Map<string, { total: number; paid: number; unpaid: number; count: number }>();
  for (const row of rows) {
    const entry = catMap.get(row.category) ?? { total: 0, paid: 0, unpaid: 0, count: 0 };
    entry.total += row.request_amount_paise;
    if (row.status === 'PAID') entry.paid += row.request_amount_paise;
    else entry.unpaid += row.request_amount_paise;
    entry.count += 1;
    catMap.set(row.category, entry);
  }

  const totals = rows.reduce(
    (acc, row) => {
      acc.total_paise += row.request_amount_paise;
      acc.count += 1;
      if (row.status === 'PAID') {
        acc.paid_paise += row.request_amount_paise;
        acc.paid_count += 1;
      } else if (row.status === 'APPROVED') {
        acc.approved_unpaid_paise += row.request_amount_paise;
        acc.approved_count += 1;
      } else if (row.status === 'PENDING_APPROVAL') {
        acc.pending_paise += row.request_amount_paise;
        acc.pending_count += 1;
      }
      return acc;
    },
    {
      total_paise: 0,
      paid_paise: 0,
      approved_unpaid_paise: 0,
      pending_paise: 0,
      count: 0,
      paid_count: 0,
      approved_count: 0,
      pending_count: 0,
    },
  );

  return {
    month,
    month_label: monthLabel(month),
    start_date: start,
    end_date: end,
    rows,
    categories: [...catMap.entries()]
      .map(([category, v]) => ({
        category,
        total_paise: v.total,
        paid_paise: v.paid,
        unpaid_paise: v.unpaid,
        count: v.count,
      }))
      .sort((a, b) => b.total_paise - a.total_paise),
    totals,
  };
}

// ─── Dashboard ──────────────────────────────────────────────────────────────

export interface DashboardPayload {
  as_of: string;
  period: string;
  period_label: string;
  society_name: string;
  maintenance: DuesSummary;
  details: {
    paid_paise: number;
    pending_paise: number;
    fine_collected_paise: number;
  };
  financial: {
    fy: string;
    fy_start_date: string;
    fy_end_date: string;
    fy_income_paise: number;
    fy_spending_paise: number;
    fy_net_paise: number;
    planned_annual_paise: number;
    plan_utilization_pct: number;
  };
  pending_approvals: {
    payment_requests: number;
    payment_requests_paise: number;
    activities: number;
    total_items: number;
  };
  trend: Array<{
    period: string;
    label: string;
    collected_paise: number;
    spent_paise: number;
  }>;
  spending_by_category: CategorySpend[];
  recent_payments: Array<{
    id: number;
    receipt_no: string;
    paid_on: string;
    unit_no: string;
    family_name: string;
    period: string;
    amount_paise: number;
    mode: string;
  }>;
  top_defaulters: Array<{
    family_id: number;
    unit_no: string;
    family_name: string;
    balance_paise: number;
    days_overdue: number;
    period: string;
  }>;
  upcoming_payables: Array<{
    id: number;
    request_no: string;
    vendor_name: string;
    category: string;
    due_date: string | null;
    request_amount_paise: number;
    status: string;
  }>;
  activities_summary: {
    pending_approval: number;
    approved: number;
    in_progress: number;
    completed: number;
  };
}

export function dashboardPayload(ctx: AppContext, periodParam?: string): DashboardPayload {
  const settings = getSettings(ctx.db);
  const asOf = today(ctx);
  const currentPeriod = periodOf(asOf);
  const period = periodParam && isValidPeriod(periodParam) ? periodParam : currentPeriod;
  if (period > currentPeriod) {
    throw new HttpError(400, 'Future billing periods are not available.', 'INVALID_PERIOD');
  }

  applyOverdueFines(ctx, asOf);
  const details = getDueRows(ctx, period, asOf);
  const maintenance = summarizeDues(details);

  // Make sure the real current month is billed even when viewing a past month.
  if (period !== currentPeriod) {
    ensureDuesForPeriod(ctx, currentPeriod, asOf);
  }

  const fy = financialYearForDate(asOf);
  const fyIncome = ctx.db
    .prepare('SELECT COALESCE(SUM(amount_paise), 0) AS total FROM maintenance_payments WHERE paid_on BETWEEN ? AND ?')
    .get(fy.startDate, asOf) as { total: number };
  const fySpendingRows = ctx.db
    .prepare(
      `SELECT category, request_amount_paise FROM payment_requests
       WHERE status = 'PAID' AND paid_at BETWEEN ? AND ?`,
    )
    .all(fy.startDate, asOf) as Array<{ category: string; request_amount_paise: number }>;
  const fySpending = fySpendingRows.reduce((sum, r) => sum + r.request_amount_paise, 0);

  const catMap = new Map<string, { total: number; count: number }>();
  for (const row of fySpendingRows) {
    const entry = catMap.get(row.category) ?? { total: 0, count: 0 };
    entry.total += row.request_amount_paise;
    entry.count += 1;
    catMap.set(row.category, entry);
  }
  const spendingByCategory = [...catMap.entries()]
    .map(([category, v]) => ({
      category,
      total_paise: v.total,
      count: v.count,
      share_pct: fySpending > 0 ? Math.round((v.total / fySpending) * 1000) / 10 : 0,
    }))
    .sort((a, b) => b.total_paise - a.total_paise);

  const pendingPayments = ctx.db
    .prepare(
      `SELECT COUNT(*) AS count, COALESCE(SUM(request_amount_paise), 0) AS total
       FROM payment_requests WHERE status = 'PENDING_APPROVAL'`,
    )
    .get() as { count: number; total: number };
  const pendingActivities = ctx.db
    .prepare(`SELECT COUNT(*) AS count FROM activities WHERE status = 'PENDING_APPROVAL'`)
    .get() as { count: number };

  const trend = [];
  for (let i = 5; i >= 0; i -= 1) {
    const p = addMonthsToPeriod(period, -i);
    const start = periodStartDate(p);
    const end = periodEndDate(p);
    const inward = ctx.db
      .prepare('SELECT COALESCE(SUM(amount_paise), 0) AS total FROM maintenance_payments WHERE paid_on BETWEEN ? AND ?')
      .get(start, end) as { total: number };
    const outward = ctx.db
      .prepare(
        `SELECT COALESCE(SUM(request_amount_paise), 0) AS total FROM payment_requests
         WHERE status = 'PAID' AND paid_at BETWEEN ? AND ?`,
      )
      .get(start, end) as { total: number };
    trend.push({
      period: p,
      label: monthLabel(p),
      collected_paise: inward.total,
      spent_paise: outward.total,
    });
  }

  const recentPayments = ctx.db
    .prepare(
      `SELECT p.id, p.receipt_no, p.paid_on, f.unit_no, f.family_name, d.period, p.amount_paise, p.mode
       FROM maintenance_payments p
       JOIN families f ON f.id = p.family_id
       JOIN maintenance_dues d ON d.id = p.due_id
       ORDER BY p.paid_on DESC, p.id DESC LIMIT 5`,
    )
    .all() as DashboardPayload['recent_payments'];

  const topDefaulters = details
    .filter((row) => row.status === 'OVERDUE')
    .sort((a, b) => b.balance_paise - a.balance_paise)
    .slice(0, 5)
    .map((row) => ({
      family_id: row.family_id,
      unit_no: row.unit_no,
      family_name: row.family_name,
      balance_paise: row.balance_paise,
      days_overdue: row.days_overdue,
      period: row.period,
    }));

  const upcomingPayables = ctx.db
    .prepare(
      `SELECT id, request_no, vendor_name, category, due_date, request_amount_paise, status
       FROM payment_requests
       WHERE status IN ('PENDING_APPROVAL', 'APPROVED')
         AND COALESCE(due_date, invoice_date) <= ?
       ORDER BY COALESCE(due_date, invoice_date) ASC, id ASC
       LIMIT 5`,
    )
    .all(addDays(asOf, 45)) as DashboardPayload['upcoming_payables'];

  const activityCounts = ctx.db
    .prepare('SELECT status, COUNT(*) AS count FROM activities GROUP BY status')
    .all() as Array<{ status: string; count: number }>;
  const activitySummary = { pending_approval: 0, approved: 0, in_progress: 0, completed: 0 };
  for (const row of activityCounts) {
    if (row.status === 'PENDING_APPROVAL') activitySummary.pending_approval = row.count;
    if (row.status === 'APPROVED') activitySummary.approved = row.count;
    if (row.status === 'IN_PROGRESS') activitySummary.in_progress = row.count;
    if (row.status === 'COMPLETED') activitySummary.completed = row.count;
  }

  return {
    as_of: asOf,
    period,
    period_label: monthLabel(period),
    society_name: settings.society_name,
    maintenance,
    details: {
      paid_paise: maintenance.collected_paise,
      pending_paise: maintenance.outstanding_paise,
      fine_collected_paise: maintenance.fine_collected_paise,
    },
    financial: {
      fy: fy.label,
      fy_start_date: fy.startDate,
      fy_end_date: fy.endDate,
      fy_income_paise: fyIncome.total,
      fy_spending_paise: fySpending,
      fy_net_paise: fyIncome.total - fySpending,
      planned_annual_paise: settings.planned_annual_expenses_paise,
      plan_utilization_pct:
        settings.planned_annual_expenses_paise > 0
          ? Math.round((fySpending / settings.planned_annual_expenses_paise) * 1000) / 10
          : 0,
    },
    pending_approvals: {
      payment_requests: pendingPayments.count,
      payment_requests_paise: pendingPayments.total,
      activities: pendingActivities.count,
      total_items: pendingPayments.count + pendingActivities.count,
    },
    trend,
    spending_by_category: spendingByCategory,
    recent_payments: recentPayments,
    top_defaulters: topDefaulters,
    upcoming_payables: upcomingPayables,
    activities_summary: activitySummary,
  };
}

