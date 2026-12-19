import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  ArrowDownRight,
  ArrowUpRight,
  CalendarRange,
  Download,
  FileBarChart2,
  FileSpreadsheet,
  IndianRupee,
  Minus,
  Printer,
  TrendingUp,
  UserRoundX,
} from 'lucide-react';
import { api, ApiError, toQuery } from '../lib/api';
import {
  addMonthsToPeriod,
  downloadCsv,
  financialYearForDate,
  formatDate,
  formatINR,
  periodLabel,
  periodLongLabel,
  titleCase,
} from '../lib/format';
import type {
  DefaultersReport,
  DefaulterRow,
  FamiliesResponse,
  Family,
  InwardReport,
  MonthlyPayablesReport,
  YearlySpendingReport,
  YoyReport,
} from '../types';
import { useAuth } from '../state/AuthContext';
import { useToast } from '../components/Toast';
import { EmptyState, ErrorState, LoadingState, PageHeader, Pill, ProgressBar, type PillTone } from '../components/ui';

type ReportTab = 'inward' | 'defaulters' | 'yearly' | 'yoy' | 'payables';

const TABS: Array<{ id: ReportTab; label: string; icon: typeof FileBarChart2 }> = [
  { id: 'inward', label: 'Inward payments', icon: IndianRupee },
  { id: 'defaulters', label: 'Frequent delayed payers', icon: UserRoundX },
  { id: 'yearly', label: 'Yearly spending', icon: FileBarChart2 },
  { id: 'yoy', label: 'YoY spending', icon: TrendingUp },
  { id: 'payables', label: 'Monthly payables', icon: FileSpreadsheet },
];

const CATEGORY_COLORS = ['#1f6f5c', '#d98e2b', '#3b6ea8', '#8c5e9e', '#b8563f', '#5b8c3a', '#c2a13b', '#4b8f9c', '#7d6b5d'];

const STATUS_META: Record<string, { label: string; tone: PillTone }> = {
  PAID: { label: 'Paid', tone: 'green' },
  APPROVED: { label: 'Approved · unpaid', tone: 'blue' },
  PENDING_APPROVAL: { label: 'Pending approval', tone: 'amber' },
  REJECTED: { label: 'Rejected', tone: 'red' },
};

function modeLabel(mode: string | null): string {
  if (!mode) return '—';
  switch (mode) {
    case 'BANK_TRANSFER':
      return 'Bank transfer';
    case 'UPI':
      return 'UPI';
    case 'CASH':
      return 'Cash';
    case 'CHEQUE':
      return 'Cheque';
    case 'CARD':
      return 'Card';
    default:
      return titleCase(mode);
  }
}

function buildPeriods(from: string, to: string): string[] {
  const out: string[] = [];
  let cursor = to;
  let guard = 0;
  while (cursor >= from && guard < 200) {
    out.push(cursor);
    cursor = addMonthsToPeriod(cursor, -1);
    guard += 1;
  }
  return out;
}

function buildFinancialYears(today: string, count: number): string[] {
  const current = financialYearForDate(today);
  const out: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const startYear = current.startYear - i;
    out.push(`${startYear}-${String((startYear + 1) % 100).padStart(2, '0')}`);
  }
  return out;
}

const reportToolbar = (
  <button type="button" className="btn btn--secondary btn--sm no-print" onClick={() => window.print()}>
    <Printer size={15} /> Print
  </button>
);

// ═══════════════════════════════════════════════════════════════════════════
export function ReportsPage() {
  const { today } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const rawTab = searchParams.get('tab');
  const tab: ReportTab = TABS.some((t) => t.id === rawTab) ? (rawTab as ReportTab) : 'inward';

  const setTab = (next: ReportTab) => {
    const params = new URLSearchParams(searchParams);
    if (next === 'inward') params.delete('tab');
    else params.set('tab', next);
    setSearchParams(params, { replace: true });
  };

  useEffect(() => {
    document.title = 'Reports · eSociety';
  }, []);

  return (
    <>
      <PageHeader
        eyebrow="Financial intelligence"
        title="Reports"
        description="Inward payments, delayed-payer patterns, yearly spending, year-on-year comparisons and monthly payables — exportable to CSV or print."
      />

      <div className="report-tabs no-print" role="tablist" aria-label="Reports">
        {TABS.map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              className={`report-tabs__btn${tab === item.id ? ' report-tabs__btn--active' : ''}`}
              onClick={() => setTab(item.id)}
            >
              <Icon size={17} aria-hidden="true" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>

      {tab === 'inward' ? <InwardReportView today={today} /> : null}
      {tab === 'defaulters' ? <DefaultersReportView today={today} /> : null}
      {tab === 'yearly' ? <YearlySpendingView today={today} /> : null}
      {tab === 'yoy' ? <YoyReportView /> : null}
      {tab === 'payables' ? <MonthlyPayablesView today={today} /> : null}
    </>
  );
}

// ─── 1. Inward payments ────────────────────────────────────────────────────
function InwardReportView({ today }: { today: string }) {
  const toast = useToast();
  const fyStart = financialYearForDate(today).startDate;
  const [from, setFrom] = useState(fyStart);
  const [to, setTo] = useState(today);
  const [familyId, setFamilyId] = useState('');
  const [families, setFamilies] = useState<Family[]>([]);
  const [data, setData] = useState<InwardReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    api
      .get<FamiliesResponse>('/families', controller.signal)
      .then((payload) => setFamilies(payload.families))
      .catch(() => undefined);
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    api
      .get<InwardReport>(`/reports/inward${toQuery({ from, to, family_id: familyId || undefined })}`, controller.signal)
      .then((payload) => setData(payload))
      .catch((err) => {
        if ((err as Error).name === 'AbortError') return;
        setError(err instanceof ApiError ? err.message : 'Unable to load inward payments.');
      })
      .finally(() => setLoading(false));
    return () => controller.abort();
  }, [from, to, familyId, reloadKey]);

  const rangeInvalid = !from || !to || from > to;

  const exportCsv = () => {
    if (!data) return;
    const rows: Array<Array<string | number | null>> = [
      ['Receipt No', 'Paid On', 'Unit', 'Family', 'Period', 'Mode', 'Reference', 'Base (INR)', 'Fine (INR)', 'Total (INR)', 'Notes'],
      ...data.rows.map((r) => [
        r.receipt_no,
        r.paid_on,
        r.unit_no,
        r.family_name,
        r.period,
        modeLabel(r.mode),
        r.reference ?? '',
        (r.base_component_paise / 100).toFixed(2),
        (r.fine_component_paise / 100).toFixed(2),
        (r.amount_paise / 100).toFixed(2),
        r.notes ?? '',
      ]),
    ];
    downloadCsv(`inward-payments_${data.from}_to_${data.to}.csv`, rows);
    toast.success('Inward payments exported to CSV.');
  };

  const rows = data?.rows ?? [];

  return (
    <section className="card report-card">
      <header className="card__head card__head--wrap">
        <div>
          <h2>Inward payments by date range</h2>
          <p>Maintenance receipts recorded in the selected period, including any late-payment fines collected.</p>
        </div>
        <div className="card__actions no-print">
          <button type="button" className="btn btn--secondary btn--sm" onClick={exportCsv} disabled={!data || rows.length === 0}>
            <Download size={15} /> Export CSV
          </button>
          {reportToolbar}
        </div>
      </header>

      <div className="filters-bar no-print">
        <label className="field field--inline">
          <span className="field__label">From</span>
          <input className="input" type="date" value={from} max={to || undefined} onChange={(event) => setFrom(event.target.value)} />
        </label>
        <label className="field field--inline">
          <span className="field__label">To</span>
          <input className="input" type="date" value={to} min={from || undefined} onChange={(event) => setTo(event.target.value)} />
        </label>
        <label className="field field--inline">
          <span className="field__label">Family</span>
          <select className="input" value={familyId} onChange={(event) => setFamilyId(event.target.value)}>
            <option value="">All families</option>
            {families.map((family) => (
              <option key={family.id} value={family.id}>
                {family.unit_no} · {family.family_name}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="btn btn--ghost btn--sm"
          onClick={() => {
            setFrom(fyStart);
            setTo(today);
            setFamilyId('');
          }}
        >
          Reset to this financial year
        </button>
      </div>

      {rangeInvalid ? (
        <div className="inline-alert inline-alert--error">The “From” date must be on or before the “To” date.</div>
      ) : error ? (
        <ErrorState message={error} onRetry={() => setReloadKey((k) => k + 1)} />
      ) : loading && !data ? (
        <LoadingState label="Loading inward payments…" />
      ) : data ? (
        <>
          <div className="report-summary">
            <div className="report-stat">
              <span>Receipts</span>
              <strong>{data.totals.count}</strong>
              <small>
                {formatDate(data.from)} – {formatDate(data.to)}
              </small>
            </div>
            <div className="report-stat report-stat--accent">
              <span>Total collected</span>
              <strong>{formatINR(data.totals.amount_paise)}</strong>
              <small>
                Base {formatINR(data.totals.base_paise)} · fines {formatINR(data.totals.fine_paise)}
              </small>
            </div>
            <div className="report-stat">
              <span>Families who paid</span>
              <strong>{new Set(rows.map((r) => r.family_id)).size}</strong>
              <small>of {families.length || '—'} registered families</small>
            </div>
          </div>

          {rows.length === 0 ? (
            <EmptyState
              icon={<IndianRupee size={22} />}
              title="No payments in this range"
              description="Adjust the dates or family filter to see recorded receipts."
            />
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Receipt</th>
                    <th>Paid on</th>
                    <th>Family</th>
                    <th>For month</th>
                    <th>Mode &amp; reference</th>
                    <th className="num">Base</th>
                    <th className="num">Fine</th>
                    <th className="num">Total</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.id}>
                      <td className="mono">{row.receipt_no}</td>
                      <td>{formatDate(row.paid_on)}</td>
                      <td>
                        <strong>{row.unit_no}</strong> · {row.family_name}
                      </td>
                      <td>{periodLabel(row.period)}</td>
                      <td>
                        <div className="cell-stack">
                          <span>{modeLabel(row.mode)}</span>
                          {row.reference ? <span className="cell-sub mono">{row.reference}</span> : null}
                        </div>
                      </td>
                      <td className="num">{formatINR(row.base_component_paise)}</td>
                      <td className="num">{row.fine_component_paise > 0 ? formatINR(row.fine_component_paise) : '—'}</td>
                      <td className="num">
                        <strong>{formatINR(row.amount_paise)}</strong>
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <td colSpan={5}>
                      <strong>Total for {formatDate(data.from)} – {formatDate(data.to)}</strong>
                    </td>
                    <td className="num"><strong>{formatINR(data.totals.base_paise)}</strong></td>
                    <td className="num"><strong>{formatINR(data.totals.fine_paise)}</strong></td>
                    <td className="num"><strong>{formatINR(data.totals.amount_paise)}</strong></td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
          {loading ? <p className="table-foot">Refreshing…</p> : null}
        </>
      ) : null}
    </section>
  );
}

// ─── 2. Frequent delayed payers ────────────────────────────────────────────
function DefaultersReportView({ today }: { today: string }) {
  const toast = useToast();
  const fyStart = financialYearForDate(today).startDate;
  const [from, setFrom] = useState(fyStart);
  const [to, setTo] = useState(today);
  const [data, setData] = useState<DefaultersReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    api
      .get<DefaultersReport>(`/reports/defaulters${toQuery({ from, to })}`, controller.signal)
      .then((payload) => setData(payload))
      .catch((err) => {
        if ((err as Error).name === 'AbortError') return;
        setError(err instanceof ApiError ? err.message : 'Unable to load the delayed payers report.');
      })
      .finally(() => setLoading(false));
    return () => controller.abort();
  }, [from, to, reloadKey]);

  const rangeInvalid = !from || !to || from > to;

  const filtered = useMemo(() => {
    const rows = data?.rows ?? [];
    const q = query.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((row) => `${row.unit_no} ${row.family_name} ${row.primary_contact}`.toLowerCase().includes(q));
  }, [data, query]);

  const exportCsv = () => {
    if (!data) return;
    const rows: Array<Array<string | number | null>> = [
      ['Unit', 'Family', 'Primary Contact', 'Due Months', 'On-time Months', 'Delayed Months', 'Delayed & Paid', 'Currently Unpaid Delayed', 'Delay Rate %', 'Total Delay Days', 'Avg Delay Days', 'Max Delay Days', 'Fines (INR)', 'Outstanding (INR)', 'Last Delayed Period'],
      ...filtered.map((r) => [
        r.unit_no,
        r.family_name,
        r.primary_contact,
        r.due_months,
        r.on_time_months,
        r.delayed_months,
        r.delayed_paid_months,
        r.currently_unpaid_delayed_months,
        r.delay_rate_pct.toFixed(1),
        r.total_delay_days,
        r.avg_delay_days.toFixed(1),
        r.max_delay_days,
        (r.fines_paise / 100).toFixed(2),
        (r.outstanding_paise / 100).toFixed(2),
        r.last_delayed_period ?? '',
      ]),
    ];
    downloadCsv(`frequent-delayed-payers_${data.from}_to_${data.to}.csv`, rows);
    toast.success('Delayed payers report exported to CSV.');
  };

  return (
    <section className="card report-card">
      <header className="card__head card__head--wrap">
        <div>
          <h2>Families with frequent delayed payments</h2>
          <p>
            Delay is measured from the 10th of the billing month to the date payment was received. Currently unpaid dues past
            the due date are counted as delayed as on {formatDate(data?.as_of ?? today)}.
          </p>
        </div>
        <div className="card__actions no-print">
          <button type="button" className="btn btn--secondary btn--sm" onClick={exportCsv} disabled={!data || filtered.length === 0}>
            <Download size={15} /> Export CSV
          </button>
          {reportToolbar}
        </div>
      </header>

      <div className="filters-bar no-print">
        <label className="field field--inline">
          <span className="field__label">From</span>
          <input className="input" type="date" value={from} max={to || undefined} onChange={(event) => setFrom(event.target.value)} />
        </label>
        <label className="field field--inline">
          <span className="field__label">To</span>
          <input className="input" type="date" value={to} min={from || undefined} onChange={(event) => setTo(event.target.value)} />
        </label>
        <label className="field field--inline field--grow">
          <span className="field__label">Search</span>
          <input
            className="input"
            type="search"
            placeholder="Search unit, family or contact"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <button
          type="button"
          className="btn btn--ghost btn--sm"
          onClick={() => {
            setFrom(fyStart);
            setTo(today);
            setQuery('');
          }}
        >
          Reset
        </button>
      </div>

      {rangeInvalid ? (
        <div className="inline-alert inline-alert--error">The “From” date must be on or before the “To” date.</div>
      ) : error ? (
        <ErrorState message={error} onRetry={() => setReloadKey((k) => k + 1)} />
      ) : loading && !data ? (
        <LoadingState label="Analysing payment timelines…" />
      ) : data ? (
        <>
          <div className="report-summary">
            <div className="report-stat">
              <span>Families with delays</span>
              <strong>{data.summary.families_with_delays}</strong>
              <small>in {formatDate(data.from)} – {formatDate(data.to)}</small>
            </div>
            <div className="report-stat report-stat--warn">
              <span>Chronic late payers</span>
              <strong>{data.summary.chronic_families}</strong>
              <small>delayed in 40%+ of billed months (min. 2)</small>
            </div>
            <div className="report-stat">
              <span>Delayed months</span>
              <strong>{data.summary.total_delayed_months}</strong>
              <small>Fines levied {formatINR(data.summary.total_fines_paise)}</small>
            </div>
            <div className="report-stat">
              <span>Outstanding from late payers</span>
              <strong>{formatINR(data.summary.total_outstanding_paise)}</strong>
              <small>Unpaid balance still open today</small>
            </div>
          </div>

          {filtered.length === 0 ? (
            <EmptyState
              icon={<UserRoundX size={22} />}
              title={data.rows.length === 0 ? 'No delayed payments in this range' : 'No families match your search'}
              description={
                data.rows.length === 0
                  ? 'Every billed month in this period was settled on or before the due date.'
                  : 'Try a different unit number, family name or contact.'
              }
            />
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Family</th>
                    <th className="num">Billed months</th>
                    <th className="num">Delayed</th>
                    <th>Delay rate</th>
                    <th className="num">Unpaid now</th>
                    <th className="num">Avg / max delay</th>
                    <th className="num">Fines</th>
                    <th className="num">Outstanding</th>
                    <th>Last delayed</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((row) => (
                    <DefaulterTableRow key={row.family_id} row={row} />
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="table-foot">
            Showing {filtered.length} of {data.rows.length} families with at least one delayed payment. A month counts as
            delayed if it was paid after the 10th, or remains unpaid after the 10th.
          </p>
          {loading ? <p className="table-foot">Refreshing…</p> : null}
        </>
      ) : null}
    </section>
  );
}

function DefaulterTableRow({ row }: { row: DefaulterRow }) {
  const tone: PillTone = row.delay_rate_pct >= 40 && row.delayed_months >= 2 ? 'red' : row.delay_rate_pct >= 15 ? 'amber' : 'grey';
  const label =
    row.delay_rate_pct >= 40 && row.delayed_months >= 2 ? 'Chronic' : row.delay_rate_pct >= 15 ? 'Frequent' : 'Occasional';
  return (
    <tr>
      <td>
        <strong>{row.unit_no}</strong> · {row.family_name}
        <div className="cell-sub">{row.primary_contact}</div>
      </td>
      <td className="num">
        {row.due_months}
        <div className="cell-sub">{row.on_time_months} on time</div>
      </td>
      <td className="num">
        <strong>{row.delayed_months}</strong>
        <div className="cell-sub">{row.delayed_paid_months} paid late</div>
      </td>
      <td>
        <div className="rate-cell">
          <Pill tone={tone}>{label} · {row.delay_rate_pct}%</Pill>
          <ProgressBar value={row.delay_rate_pct} tone={row.delay_rate_pct >= 40 ? 'red' : row.delay_rate_pct >= 15 ? 'amber' : 'green'} />
        </div>
      </td>
      <td className="num">
        {row.currently_unpaid_delayed_months > 0 ? (
          <strong className="text-red">{row.currently_unpaid_delayed_months} mo.</strong>
        ) : (
          <span className="cell-sub">None</span>
        )}
      </td>
      <td className="num">
        {row.avg_delay_days} / {row.max_delay_days} days
        <div className="cell-sub">{row.total_delay_days} total</div>
      </td>
      <td className="num">{formatINR(row.fines_paise)}</td>
      <td className="num">
        <strong className={row.outstanding_paise > 0 ? 'text-red' : ''}>{formatINR(row.outstanding_paise)}</strong>
      </td>
      <td>{row.last_delayed_period ? periodLabel(row.last_delayed_period) : '—'}</td>
    </tr>
  );
}

// ─── 3. Yearly spending ────────────────────────────────────────────────────
function YearlySpendingView({ today }: { today: string }) {
  const toast = useToast();
  const fyOptions = useMemo(() => buildFinancialYears(today, 7), [today]);
  const [fy, setFy] = useState(fyOptions[0]);
  const [data, setData] = useState<YearlySpendingReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    api
      .get<YearlySpendingReport>(`/reports/yearly-spending${toQuery({ fy })}`, controller.signal)
      .then((payload) => setData(payload))
      .catch((err) => {
        if ((err as Error).name === 'AbortError') return;
        setError(err instanceof ApiError ? err.message : 'Unable to load yearly spending.');
      })
      .finally(() => setLoading(false));
    return () => controller.abort();
  }, [fy, reloadKey]);

  const exportCsv = () => {
    if (!data) return;
    const rows: Array<Array<string | number | null>> = [
      ['Financial Year', data.fy],
      [],
      ['Request No', 'Vendor', 'Invoice No', 'Invoice Date', 'Category', 'Activity', 'Paid On', 'Mode', 'Reference', 'Amount (INR)'],
      ...data.requests.map((r) => [
        r.request_no,
        r.vendor_name,
        r.invoice_no,
        r.invoice_date,
        r.category,
        r.activity_title ?? '',
        r.paid_at ?? '',
        modeLabel(r.payment_mode),
        r.payment_reference ?? '',
        (r.request_amount_paise / 100).toFixed(2),
      ]),
      [],
      ['Category', 'Total (INR)', 'Invoices', 'Share %'],
      ...data.categories.map((c) => [c.category, (c.total_paise / 100).toFixed(2), c.count, c.share_pct.toFixed(1)]),
    ];
    downloadCsv(`yearly-spending_FY${data.fy}.csv`, rows);
    toast.success(`FY ${data.fy} spending exported to CSV.`);
  };

  const maxMonth = Math.max(1, ...(data?.months.map((m) => m.total_paise) ?? [1]));
  const maxCat = Math.max(1, ...(data?.categories.map((c) => c.total_paise) ?? [1]));

  return (
    <section className="card report-card">
      <header className="card__head card__head--wrap">
        <div>
          <h2>Yearly spending</h2>
          <p>
            Spending is recognised when a checker-approved payment request is marked paid, grouped by the payment date within the
            financial year (1 April – 31 March).
          </p>
        </div>
        <div className="card__actions no-print">
          <label className="field field--inline field--compact">
            <span className="field__label">Financial year</span>
            <select className="input" value={fy} onChange={(event) => setFy(event.target.value)}>
              {fyOptions.map((option) => (
                <option key={option} value={option}>
                  FY {option}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className="btn btn--secondary btn--sm" onClick={exportCsv} disabled={!data}>
            <Download size={15} /> Export CSV
          </button>
          {reportToolbar}
        </div>
      </header>

      {error ? (
        <ErrorState message={error} onRetry={() => setReloadKey((k) => k + 1)} />
      ) : loading && !data ? (
        <LoadingState label="Loading yearly spending…" />
      ) : data ? (
        <>
          <div className="report-summary">
            <div className="report-stat report-stat--accent">
              <span>Total spent in FY {data.fy}</span>
              <strong>{formatINR(data.total_spent_paise)}</strong>
              <small>
                {data.paid_count} paid invoice{data.paid_count === 1 ? '' : 's'}
                {data.is_current ? ` · ${formatDate(data.start_date)} to ${formatDate(data.effective_end_date)} (year to date)` : ' · full year'}
              </small>
            </div>
            <div className="report-stat">
              <span>Approved, awaiting payment</span>
              <strong>{formatINR(data.approved_unpaid_paise)}</strong>
              <small>{data.approved_unpaid_count} approved request{data.approved_unpaid_count === 1 ? '' : 's'} not yet paid</small>
            </div>
            <div className="report-stat report-stat--warn">
              <span>Pending approval</span>
              <strong>{formatINR(data.pending_approval_paise)}</strong>
              <small>{data.pending_approval_count} request{data.pending_approval_count === 1 ? '' : 's'} with the checker</small>
            </div>
            <div className="report-stat">
              <span>Commitments</span>
              <strong>{formatINR(data.total_spent_paise + data.approved_unpaid_paise + data.pending_approval_paise)}</strong>
              <small>Paid + approved unpaid + pending approval</small>
            </div>
          </div>

          <div className="grid grid--2 report-charts">
            <div>
              <h3 className="subhead">Month-wise spending</h3>
              <div className="month-bars" role="img" aria-label="Month-wise spending bar chart">
                {data.months.map((month) => (
                  <div className="month-bars__col" key={month.period}>
                    <span className="month-bars__value">{month.total_paise > 0 ? compactINR(month.total_paise) : ''}</span>
                    <div className="month-bars__track">
                      <span
                        className={`month-bars__fill${month.period > data.effective_end_date.slice(0, 7) ? ' month-bars__fill--future' : ''}`}
                        style={{ height: `${month.total_paise > 0 ? Math.max(4, (month.total_paise / maxMonth) * 100) : 0}%` }}
                        title={`${month.label}: ${formatINR(month.total_paise)}`}
                      />
                    </div>
                    <span className="month-bars__label">{month.label.split(' ')[0]}</span>
                  </div>
                ))}
              </div>
            </div>
            <div>
              <h3 className="subhead">Spending by category</h3>
              {data.categories.length === 0 ? (
                <p className="muted-text">No paid invoices recorded in this financial year.</p>
              ) : (
                <ul className="cat-list cat-list--compact">
                  {data.categories.map((cat, index) => (
                    <li key={cat.category}>
                      <div className="cat-list__row">
                        <span className="cat-list__name">
                          <i style={{ background: CATEGORY_COLORS[index % CATEGORY_COLORS.length] }} />
                          {cat.category}
                        </span>
                        <strong>
                          {formatINR(cat.total_paise)} <small>· {cat.share_pct}%</small>
                        </strong>
                      </div>
                      <div className="cat-list__bar">
                        <span
                          style={{
                            width: `${Math.max(2, (cat.total_paise / maxCat) * 100)}%`,
                            background: CATEGORY_COLORS[index % CATEGORY_COLORS.length],
                          }}
                        />
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          <h3 className="subhead">Paid invoices in FY {data.fy}</h3>
          {data.requests.length === 0 ? (
            <EmptyState icon={<FileBarChart2 size={22} />} title="No paid invoices yet" description={`Paid invoices for FY ${data.fy} will appear here.`} />
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Request</th>
                    <th>Vendor &amp; invoice</th>
                    <th>Category / activity</th>
                    <th>Paid on</th>
                    <th>Mode &amp; reference</th>
                    <th className="num">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {data.requests.map((request) => (
                    <tr key={request.id}>
                      <td className="mono">{request.request_no}</td>
                      <td>
                        <strong>{request.vendor_name}</strong>
                        <div className="cell-sub">
                          {request.invoice_no} · {formatDate(request.invoice_date)}
                        </div>
                      </td>
                      <td>
                        {request.category}
                        {request.activity_title ? <div className="cell-sub">{request.activity_title}</div> : null}
                      </td>
                      <td>{formatDate(request.paid_at)}</td>
                      <td>
                        {modeLabel(request.payment_mode)}
                        {request.payment_reference ? <div className="cell-sub mono">{request.payment_reference}</div> : null}
                      </td>
                      <td className="num">
                        <strong>{formatINR(request.request_amount_paise)}</strong>
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <td colSpan={5}>
                      <strong>Total spent in FY {data.fy}</strong>
                    </td>
                    <td className="num">
                      <strong>{formatINR(data.total_spent_paise)}</strong>
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
          {loading ? <p className="table-foot">Refreshing…</p> : null}
        </>
      ) : null}
    </section>
  );
}

function compactINR(paise: number): string {
  const rupees = paise / 100;
  if (rupees >= 1_00_00_000) return `₹${(rupees / 1_00_00_000).toFixed(1)}Cr`;
  if (rupees >= 1_00_000) return `₹${(rupees / 1_00_000).toFixed(1)}L`;
  if (rupees >= 1_000) return `₹${(rupees / 1_000).toFixed(0)}K`;
  return `₹${Math.round(rupees)}`;
}

// ─── 4. YoY spending ───────────────────────────────────────────────────────
function YoyReportView() {
  const toast = useToast();
  const [years, setYears] = useState(6);
  const [data, setData] = useState<YoyReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    api
      .get<YoyReport>(`/reports/yoy${toQuery({ years })}`, controller.signal)
      .then((payload) => setData(payload))
      .catch((err) => {
        if ((err as Error).name === 'AbortError') return;
        setError(err instanceof ApiError ? err.message : 'Unable to load the year-on-year report.');
      })
      .finally(() => setLoading(false));
    return () => controller.abort();
  }, [years, reloadKey]);

  const exportCsv = () => {
    if (!data) return;
    const rows: Array<Array<string | number | null>> = [
      ['Financial Year', 'Period', 'Spent (INR)', 'Comparison Period', 'Comparison Spent (INR)', 'Change (INR)', 'Change %', 'Direction'],
      ...data.rows.map((row) => [
        row.fy,
        row.period_label,
        (row.total_paise / 100).toFixed(2),
        row.comparison_period_label,
        (row.comparison_paise / 100).toFixed(2),
        (row.change_paise / 100).toFixed(2),
        row.change_pct === null ? '' : row.change_pct.toFixed(1),
        row.direction,
      ]),
    ];
    downloadCsv(`yoy-spending_last-${data.years}-years.csv`, rows);
    toast.success('YoY spending report exported to CSV.');
  };

  const maxValue = Math.max(1, ...(data?.rows.flatMap((r) => [r.total_paise, r.comparison_paise]) ?? [1]));

  return (
    <section className="card report-card">
      <header className="card__head card__head--wrap">
        <div>
          <h2>Year-on-year spending increase</h2>
          <p>Compare spending across up to the last six financial years to see how costs are trending.</p>
        </div>
        <div className="card__actions no-print">
          <label className="field field--inline field--compact">
            <span className="field__label">Years to compare</span>
            <select className="input" value={years} onChange={(event) => setYears(Number(event.target.value))}>
              {[1, 2, 3, 4, 5, 6].map((n) => (
                <option key={n} value={n}>
                  Last {n} year{n === 1 ? '' : 's'}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className="btn btn--secondary btn--sm" onClick={exportCsv} disabled={!data}>
            <Download size={15} /> Export CSV
          </button>
          {reportToolbar}
        </div>
      </header>

      {error ? (
        <ErrorState message={error} onRetry={() => setReloadKey((k) => k + 1)} />
      ) : loading && !data ? (
        <LoadingState label="Comparing financial years…" />
      ) : data ? (
        <>
          <div className="inline-note">
            <TrendingUp size={15} aria-hidden="true" /> {data.note}
          </div>

          <div className="yoy-list">
            {data.rows.map((row) => {
              const positive = row.direction === 'up';
              const flat = row.direction === 'flat';
              return (
                <article key={row.fy} className={`yoy-card${row.is_current ? ' yoy-card--current' : ''}`}>
                  <div className="yoy-card__head">
                    <div>
                      <p className="eyebrow">FY {row.fy} {row.is_current ? '· current year (like-for-like)' : '· completed year'}</p>
                      <h3>{formatINR(row.total_paise)}</h3>
                      <p className="yoy-card__period">{row.period_label}</p>
                    </div>
                    <span className={`yoy-change yoy-change--${row.direction}`}>
                      {flat ? <Minus size={15} /> : positive ? <ArrowUpRight size={15} /> : <ArrowDownRight size={15} />}
                      {row.change_pct === null ? 'New' : `${positive ? '+' : ''}${row.change_pct}%`}
                      <small>
                        {row.change_paise === 0 ? 'no change' : `${positive ? '+' : '−'}${formatINR(Math.abs(row.change_paise))}`}
                      </small>
                    </span>
                  </div>

                  <div className="yoy-card__bars">
                    <div className="yoy-bar">
                      <span className="yoy-bar__label">FY {row.fy}</span>
                      <div className="yoy-bar__track">
                        <span
                          className={`yoy-bar__fill ${positive ? 'yoy-bar__fill--up' : flat ? 'yoy-bar__fill--flat' : 'yoy-bar__fill--down'}`}
                          style={{ width: `${Math.max(2, (row.total_paise / maxValue) * 100)}%` }}
                        />
                      </div>
                      <strong>{formatINR(row.total_paise)}</strong>
                    </div>
                    <div className="yoy-bar">
                      <span className="yoy-bar__label">{row.comparison_period_label}</span>
                      <div className="yoy-bar__track">
                        <span
                          className="yoy-bar__fill yoy-bar__fill--prior"
                          style={{ width: `${Math.max(2, (row.comparison_paise / maxValue) * 100)}%` }}
                        />
                      </div>
                      <strong>{formatINR(row.comparison_paise)}</strong>
                    </div>
                  </div>
                  <p className="yoy-card__foot">
                    {flat ? (
                      <>Spending was unchanged against {row.comparison_period_label}.</>
                    ) : positive ? (
                      <>
                        Spending increased by <strong>{formatINR(row.change_paise)}</strong> ({row.change_pct}%) compared with{' '}
                        {row.comparison_period_label}.
                      </>
                    ) : (
                      <>
                        Spending decreased by <strong>{formatINR(Math.abs(row.change_paise))}</strong> compared with{' '}
                        {row.comparison_period_label}.
                      </>
                    )}
                  </p>
                </article>
              );
            })}
          </div>

          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Financial year</th>
                  <th>Period covered</th>
                  <th>Comparison period</th>
                  <th className="num">Spent</th>
                  <th className="num">Prior period</th>
                  <th className="num">Change</th>
                  <th className="num">Change %</th>
                </tr>
              </thead>
              <tbody>
                {data.rows.map((row) => (
                  <tr key={row.fy}>
                    <td>
                      <strong>FY {row.fy}</strong> {row.is_current ? <Pill tone="teal">Current</Pill> : null}
                    </td>
                    <td>{row.period_label}</td>
                    <td>{row.comparison_period_label}</td>
                    <td className="num">{formatINR(row.total_paise)}</td>
                    <td className="num">{formatINR(row.comparison_paise)}</td>
                    <td className={`num ${row.direction === 'up' ? 'text-red' : row.direction === 'down' ? 'text-green' : ''}`}>
                      {row.change_paise === 0 ? '—' : `${row.direction === 'up' ? '+' : '−'}${formatINR(Math.abs(row.change_paise))}`}
                    </td>
                    <td className={`num ${row.direction === 'up' ? 'text-red' : row.direction === 'down' ? 'text-green' : ''}`}>
                      {row.change_pct === null ? '—' : `${row.direction === 'up' ? '+' : ''}${row.change_pct}%`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {loading ? <p className="table-foot">Refreshing…</p> : null}
        </>
      ) : null}
    </section>
  );
}

// ─── 5. Monthly payables ───────────────────────────────────────────────────
function MonthlyPayablesView({ today }: { today: string }) {
  const toast = useToast();
  const currentPeriod = today.slice(0, 7);
  const monthOptions = useMemo(() => buildPeriods('2024-04', currentPeriod), [currentPeriod]);
  const [month, setMonth] = useState(currentPeriod);
  const [data, setData] = useState<MonthlyPayablesReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    setData((prev) => (prev && prev.month !== month ? null : prev));
    api
      .get<MonthlyPayablesReport>(`/reports/monthly-payables${toQuery({ month })}`, controller.signal)
      .then((payload) => setData(payload))
      .catch((err) => {
        if ((err as Error).name === 'AbortError') return;
        setError(err instanceof ApiError ? err.message : 'Unable to load monthly payables.');
      })
      .finally(() => setLoading(false));
    return () => controller.abort();
  }, [month, reloadKey]);

  const exportCsv = () => {
    if (!data) return;
    const rows: Array<Array<string | number | null>> = [
      ['Month', data.month_label],
      [],
      ['Due Date', 'Request No', 'Vendor', 'Invoice No', 'Category', 'Activity', 'Status', 'Approved By', 'Paid On', 'Reference', 'Amount (INR)'],
      ...data.rows.map((r) => [
        r.due_date ?? r.invoice_date,
        r.request_no,
        r.vendor_name,
        r.invoice_no,
        r.category,
        r.activity_title ?? '',
        r.status,
        r.approved_by_name ?? '',
        r.paid_at ?? '',
        r.payment_reference ?? '',
        (r.request_amount_paise / 100).toFixed(2),
      ]),
      [],
      ['Total Payable', (data.totals.total_paise / 100).toFixed(2)],
      ['Paid', (data.totals.paid_paise / 100).toFixed(2)],
      ['Approved Unpaid', (data.totals.approved_unpaid_paise / 100).toFixed(2)],
      ['Pending Approval', (data.totals.pending_paise / 100).toFixed(2)],
    ];
    downloadCsv(`monthly-payables_${data.month}.csv`, rows);
    toast.success(`${data.month_label} payables exported to CSV.`);
  };

  const maxCategory = Math.max(1, ...(data?.categories.map((c) => c.total_paise) ?? [1]));

  return (
    <section className="card report-card">
      <header className="card__head card__head--wrap">
        <div>
          <h2>Monthly payables</h2>
          <p>
            All approved, pending and paid payables for the month — security, housekeeping, staff salaries, utilities, repairs
            and more — placed by due date (or invoice date when no due date is set).
          </p>
        </div>
        <div className="card__actions no-print">
          <label className="field field--inline field--compact">
            <span className="field__label">Month</span>
            <select className="input" value={month} onChange={(event) => setMonth(event.target.value)}>
              {monthOptions.map((option) => (
                <option key={option} value={option}>
                  {periodLongLabel(option)}
                  {option === currentPeriod ? ' · current' : ''}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className="btn btn--secondary btn--sm" onClick={exportCsv} disabled={!data}>
            <Download size={15} /> Export CSV
          </button>
          {reportToolbar}
        </div>
      </header>

      {error ? (
        <ErrorState message={error} onRetry={() => setReloadKey((k) => k + 1)} />
      ) : loading && !data ? (
        <LoadingState label="Loading monthly payables…" />
      ) : data ? (
        <>
          <div className="report-summary">
            <div className="report-stat report-stat--accent">
              <span>Total payables · {data.month_label}</span>
              <strong>{formatINR(data.totals.total_paise)}</strong>
              <small>{data.totals.count} invoice{data.totals.count === 1 ? '' : 's'} across {data.categories.length} categor{data.categories.length === 1 ? 'y' : 'ies'}</small>
            </div>
            <div className="report-stat">
              <span>Paid</span>
              <strong>{formatINR(data.totals.paid_paise)}</strong>
              <small>{data.totals.paid_count} payment{data.totals.paid_count === 1 ? '' : 's'} made</small>
            </div>
            <div className="report-stat">
              <span>Approved, unpaid</span>
              <strong>{formatINR(data.totals.approved_unpaid_paise)}</strong>
              <small>{data.totals.approved_count} awaiting payment</small>
            </div>
            <div className="report-stat report-stat--warn">
              <span>Pending approval</span>
              <strong>{formatINR(data.totals.pending_paise)}</strong>
              <small>{data.totals.pending_count} with the checker</small>
            </div>
          </div>

          {data.rows.length === 0 ? (
            <EmptyState
              icon={<CalendarRange size={22} />}
              title={`No payables recorded for ${data.month_label}`}
              description="Invoices are placed in the month of their due date (or invoice date if no due date is set)."
            />
          ) : (
            <>
              <div className="grid grid--2 report-charts">
                <div>
                  <h3 className="subhead">Category snapshot</h3>
                  <ul className="payable-cats">
                    {data.categories.map((cat, index) => (
                      <li key={cat.category}>
                        <div className="cat-list__row">
                          <span className="cat-list__name">
                            <i style={{ background: CATEGORY_COLORS[index % CATEGORY_COLORS.length] }} />
                            {cat.category}
                            <small> · {cat.count}</small>
                          </span>
                          <strong>{formatINR(cat.total_paise)}</strong>
                        </div>
                        <div className="cat-list__bar">
                          <span
                            style={{
                              width: `${Math.max(2, (cat.total_paise / maxCategory) * 100)}%`,
                              background: CATEGORY_COLORS[index % CATEGORY_COLORS.length],
                            }}
                          />
                        </div>
                        <span className="cat-list__meta">
                          Paid {formatINR(cat.paid_paise)} · unpaid {formatINR(cat.unpaid_paise)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
                <div>
                  <h3 className="subhead">How to read this report</h3>
                  <ul className="help-list">
                    <li><strong>Total payables</strong> include paid invoices, checker-approved invoices awaiting payment and requests still pending approval.</li>
                    <li><strong>Recurring payables</strong> such as security, housekeeping and staff salaries appear every month; quarterly and annual invoices appear only in the months they fall due.</li>
                    <li><strong>Month assignment</strong> uses the due date, falling back to the invoice date if no due date was entered.</li>
                    <li><strong>Approval trail</strong> for each line is visible in the table and in the exported CSV.</li>
                  </ul>
                </div>
              </div>

              <h3 className="subhead">Payables list</h3>
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Due date</th>
                      <th>Request &amp; invoice</th>
                      <th>Vendor</th>
                      <th>Category / activity</th>
                      <th>Status</th>
                      <th className="num">Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.rows.map((row) => (
                      <tr key={row.id}>
                        <td>{formatDate(row.due_date ?? row.invoice_date)}</td>
                        <td>
                          <strong className="mono">{row.request_no}</strong>
                          <div className="cell-sub">
                            {row.invoice_no} · {formatDate(row.invoice_date)}
                          </div>
                        </td>
                        <td>
                          <strong>{row.vendor_name}</strong>
                          <div className="cell-sub">
                            {row.status === 'PAID'
                              ? `Paid ${formatDate(row.paid_at)} · ${modeLabel(row.payment_mode)}`
                              : row.approved_by_name
                                ? `${row.status === 'PENDING_APPROVAL' ? 'Submitted' : 'Approved'} by ${row.status === 'PENDING_APPROVAL' ? row.created_by_name ?? '—' : row.approved_by_name}`
                                : `Submitted by ${row.created_by_name ?? '—'}`}
                          </div>
                        </td>
                        <td>
                          {row.category}
                          {row.activity_title ? <div className="cell-sub">{row.activity_title}</div> : null}
                        </td>
                        <td>
                          <Pill tone={(STATUS_META[row.status] ?? { label: row.status, tone: 'grey' as PillTone }).tone} dot>
                            {(STATUS_META[row.status] ?? { label: row.status }).label}
                          </Pill>
                        </td>
                        <td className="num">
                          <strong>{formatINR(row.request_amount_paise)}</strong>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <td colSpan={5}>
                        <strong>Total payables · {data.month_label}</strong>
                      </td>
                      <td className="num">
                        <strong>{formatINR(data.totals.total_paise)}</strong>
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </>
          )}
          {loading ? <p className="table-foot">Refreshing…</p> : null}
        </>
      ) : null}
    </section>
  );
}

