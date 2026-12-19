import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowDownLeft,
  ArrowRight,
  ArrowUpRight,
  CalendarClock,
  CheckCircle2,
  ClipboardCheck,
  Clock3,
  IndianRupee,
  Landmark,
  Plus,
  ReceiptIndianRupee,
  TrendingDown,
  TrendingUp,
  TriangleAlert,
  Wallet,
} from 'lucide-react';
import { api, ApiError } from '../lib/api';
import {
  formatCompactINR,
  formatDate,
  formatDateShort,
  formatINR,
  formatWeekdayLong,
  greetingForIST,
  periodLabel,
  roleLabel,
} from '../lib/format';
import type { DashboardPayload } from '../types';
import { useAuth } from '../state/AuthContext';
import { EmptyState, ErrorState, LoadingState, PageHeader, Pill, ProgressBar, type PillTone } from '../components/ui';

const STATUS_TONES: Record<string, PillTone> = {
  PAID: 'green',
  APPROVED: 'blue',
  PENDING_APPROVAL: 'amber',
  REJECTED: 'red',
};

const STATUS_LABELS: Record<string, string> = {
  PAID: 'Paid',
  APPROVED: 'Approved · unpaid',
  PENDING_APPROVAL: 'Pending approval',
  REJECTED: 'Rejected',
};

const CATEGORY_COLORS = ['#1f6f5c', '#d98e2b', '#3b6ea8', '#8c5e9e', '#b8563f', '#5b8c3a', '#c2a13b', '#4b8f9c', '#7d6b5d'];

export function DashboardPage() {
  const { user, today } = useAuth();
  const [data, setData] = useState<DashboardPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError(null);
    try {
      const payload = await api.get<DashboardPayload>('/dashboard', signal);
      setData(payload);
    } catch (err) {
      if ((err as Error).name === 'AbortError') return;
      setError(err instanceof ApiError ? err.message : 'Unable to load the dashboard.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    document.title = 'Dashboard · eSociety';
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  if (loading && !data) return <LoadingState label="Loading dashboard…" />;
  if (error && !data) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!data) return null;

  const { maintenance: m, financial: f } = data;
  const canOperate = user?.role === 'ADMIN' || user?.role === 'MAKER';
  const isChecker = user?.role === 'CHECKER';
  const maxTrend = Math.max(1, ...data.trend.map((t) => Math.max(t.collected_paise, t.spent_paise)));
  const minFuturePeriod = data.period;

  return (
    <>
      <PageHeader
        eyebrow={`${greetingForIST()} · ${formatWeekdayLong(data.as_of)}`}
        title={`${data.society_name} at a glance`}
        description={
          <>
            Signed in as <strong>{user ? roleLabel(user.role) : ''}</strong>. Figures for{' '}
            <strong>{data.period_label}</strong> and FY <strong>{f.fy}</strong>.
          </>
        }
        actions={
          canOperate ? (
            <>
              <Link to="/maintenance" className="btn btn--primary">
                <ReceiptIndianRupee size={16} /> Record payment
              </Link>
              <Link to="/payments?new=1" className="btn btn--secondary">
                <Plus size={16} /> New payment request
              </Link>
            </>
          ) : isChecker ? (
            <>
              <Link to="/payments?status=PENDING_APPROVAL" className="btn btn--primary">
                <Wallet size={16} /> Review payments
              </Link>
              <Link to="/activities?status=PENDING_APPROVAL" className="btn btn--secondary">
                <ClipboardCheck size={16} /> Review activities
              </Link>
            </>
          ) : null
        }
      />

      {error ? <div className="inline-alert inline-alert--error">{error}</div> : null}

      <section className="dash-hero">
        <div className="dash-hero__card dash-hero__card--collection">
          <div className="dash-hero__head">
            <div>
              <p className="eyebrow eyebrow--light">Maintenance collection · {data.period_label}</p>
              <h2>
                {formatINR(m.collected_paise)} <span>of {formatINR(m.total_billed_paise)}</span>
              </h2>
            </div>
            <span className="dash-hero__pct">{m.collection_rate_pct}%</span>
          </div>
          <div className="dash-hero__bar">
            <span style={{ width: `${Math.min(100, m.collection_rate_pct)}%` }} />
          </div>
          <div className="dash-hero__stats">
            <div>
              <span>Collected</span>
              <strong>{formatINR(m.collected_paise)}</strong>
            </div>
            <div>
              <span>Outstanding</span>
              <strong>{formatINR(m.outstanding_paise)}</strong>
            </div>
            <div>
              <span>Late fines collected</span>
              <strong>{formatINR(m.fine_collected_paise)}</strong>
            </div>
          </div>
          <div className="dash-hero__chips">
            <span className="chip chip--light">
              <CheckCircle2 size={14} /> {m.paid_families} paid in full
            </span>
            <span className="chip chip--light">
              <TriangleAlert size={14} /> {m.defaulter_families} overdue
            </span>
            <span className="chip chip--light">
              <Clock3 size={14} /> {m.pending_families + m.partial_families} awaiting payment
            </span>
          </div>
          <Link to="/maintenance" className="dash-hero__link">
            Open maintenance register <ArrowRight size={15} />
          </Link>
        </div>

        <div className="dash-hero__side">
          <div className="mini-stat">
            <span className="mini-stat__icon mini-stat__icon--green"><ArrowDownLeft size={18} /></span>
            <div>
              <span>FY {f.fy} income</span>
              <strong>{formatINR(f.fy_income_paise)}</strong>
              <small>Maintenance received so far</small>
            </div>
          </div>
          <div className="mini-stat">
            <span className="mini-stat__icon mini-stat__icon--amber"><ArrowUpRight size={18} /></span>
            <div>
              <span>FY {f.fy} spending</span>
              <strong>{formatINR(f.fy_spending_paise)}</strong>
              <small>{f.plan_utilization_pct}% of planned annual expenses</small>
            </div>
          </div>
          <div className="mini-stat">
            <span className={`mini-stat__icon ${f.fy_net_paise >= 0 ? 'mini-stat__icon--green' : 'mini-stat__icon--red'}`}>
              <Landmark size={18} />
            </span>
            <div>
              <span>Net position</span>
              <strong>{formatINR(f.fy_net_paise)}</strong>
              <small>{f.fy_net_paise >= 0 ? 'Surplus so far this year' : 'Spending exceeds receipts so far'}</small>
            </div>
          </div>
        </div>
      </section>

      <section className="kpi-grid" aria-label="Key figures">
        <div className="kpi">
          <span className="kpi__label">Collection rate</span>
          <strong className="kpi__value">{m.collection_rate_pct}%</strong>
          <ProgressBar value={m.collection_rate_pct} tone={m.collection_rate_pct >= 85 ? 'green' : m.collection_rate_pct >= 60 ? 'amber' : 'red'} />
          <span className="kpi__foot">Base billed {formatINR(m.base_billed_paise)}</span>
        </div>
        <div className="kpi">
          <span className="kpi__label">Late fines applied</span>
          <strong className="kpi__value">{formatINR(m.fines_paise)}</strong>
          <span className="kpi__foot">{m.defaulter_families} overdue · {formatINR(m.fine_collected_paise)} of fines collected</span>
        </div>
        <div className="kpi">
          <span className="kpi__label">Pending approvals</span>
          <strong className="kpi__value">{data.pending_approvals.total_items}</strong>
          <span className="kpi__foot">
            {data.pending_approvals.payment_requests} payment request{data.pending_approvals.payment_requests === 1 ? '' : 's'} (
            {formatCompactINR(data.pending_approvals.payment_requests_paise)}) · {data.pending_approvals.activities} activit
            {data.pending_approvals.activities === 1 ? 'y' : 'ies'}
          </span>
          {isChecker && data.pending_approvals.total_items > 0 ? (
            <Link to="/payments?status=PENDING_APPROVAL" className="kpi__link">
              Review queue <ArrowRight size={13} />
            </Link>
          ) : null}
        </div>
        <div className="kpi">
          <span className="kpi__label">Plan utilisation · FY {f.fy}</span>
          <strong className="kpi__value">{f.plan_utilization_pct}%</strong>
          <ProgressBar value={f.plan_utilization_pct} tone={f.plan_utilization_pct > 100 ? 'red' : 'amber'} />
          <span className="kpi__foot">Spent {formatINR(f.fy_spending_paise)} of {formatINR(f.planned_annual_paise)} planned</span>
        </div>
      </section>

      <section className="grid grid--2-1">
        <article className="card">
          <header className="card__head">
            <div>
              <h2>Inward vs outward cash flow</h2>
              <p>Maintenance collected against approved invoices paid, last six months.</p>
            </div>
            <div className="legend">
              <span><i className="legend__dot legend__dot--green" /> Collected</span>
              <span><i className="legend__dot legend__dot--amber" /> Spent</span>
            </div>
          </header>
          <div className="trend" role="img" aria-label="Six month cash flow chart">
            {data.trend.map((point) => (
              <div className="trend__col" key={point.period}>
                <div className="trend__bars">
                  <div
                    className="trend__bar trend__bar--green"
                    style={{ height: `${Math.max(3, (point.collected_paise / maxTrend) * 100)}%` }}
                    title={`Collected ${formatINR(point.collected_paise)}`}
                  />
                  <div
                    className="trend__bar trend__bar--amber"
                    style={{ height: `${Math.max(3, (point.spent_paise / maxTrend) * 100)}%` }}
                    title={`Spent ${formatINR(point.spent_paise)}`}
                  />
                </div>
                <div className="trend__values">
                  <span>{formatCompactINR(point.collected_paise)}</span>
                  <span>{formatCompactINR(point.spent_paise)}</span>
                </div>
                <span className="trend__label">{periodLabel(point.period)}</span>
              </div>
            ))}
          </div>
        </article>

        <article className="card">
          <header className="card__head">
            <div>
              <h2>Spending by category</h2>
              <p>Paid invoices in FY {f.fy}.</p>
            </div>
          </header>
          {data.spending_by_category.length === 0 ? (
            <EmptyState title="No spending yet" description="Paid invoices for this financial year will appear here by category." />
          ) : (
            <ul className="cat-list">
              {data.spending_by_category.slice(0, 7).map((cat, index) => (
                <li key={cat.category}>
                  <div className="cat-list__row">
                    <span className="cat-list__name">
                      <i style={{ background: CATEGORY_COLORS[index % CATEGORY_COLORS.length] }} />
                      {cat.category}
                    </span>
                    <strong>{formatCompactINR(cat.total_paise)}</strong>
                  </div>
                  <div className="cat-list__bar">
                    <span
                      style={{
                        width: `${Math.max(2, cat.share_pct)}%`,
                        background: CATEGORY_COLORS[index % CATEGORY_COLORS.length],
                      }}
                    />
                  </div>
                  <span className="cat-list__meta">
                    {cat.share_pct}% of spending · {cat.count} invoice{cat.count === 1 ? '' : 's'}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </article>
      </section>

      <section className="grid grid--2">
        <article className="card">
          <header className="card__head">
            <div>
              <h2>Top overdue families</h2>
              <p>Unpaid maintenance and fines for {data.period_label}.</p>
            </div>
            <Link to="/maintenance" className="btn btn--ghost btn--sm">
              View all <ArrowRight size={14} />
            </Link>
          </header>
          {data.top_defaulters.length === 0 ? (
            <EmptyState
              icon={<CheckCircle2 size={22} />}
              title="No overdue dues this month"
              description="Every family has cleared its maintenance for the selected month."
            />
          ) : (
            <ul className="dues-list">
              {data.top_defaulters.map((row) => (
                <li key={row.family_id}>
                  <div>
                    <strong>{row.unit_no}</strong>
                    <span>{row.family_name}</span>
                  </div>
                  <div className="dues-list__right">
                    <strong>{formatINR(row.balance_paise)}</strong>
                    <span>{row.days_overdue} day{row.days_overdue === 1 ? '' : 's'} overdue</span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </article>

        <article className="card">
          <header className="card__head">
            <div>
              <h2>Upcoming payables</h2>
              <p>Approved or pending invoices due within 45 days.</p>
            </div>
            <Link to="/payments" className="btn btn--ghost btn--sm">
              View all <ArrowRight size={14} />
            </Link>
          </header>
          {data.upcoming_payables.length === 0 ? (
            <EmptyState title="Nothing due soon" description="No approved or pending payment requests fall due in the next 45 days." />
          ) : (
            <ul className="dues-list">
              {data.upcoming_payables.map((row) => (
                <li key={row.id}>
                  <div>
                    <strong>{row.vendor_name}</strong>
                    <span>
                      {row.request_no} · {row.category} · due {formatDateShort(row.due_date)}
                    </span>
                  </div>
                  <div className="dues-list__right">
                    <strong>{formatINR(row.request_amount_paise)}</strong>
                    <Pill tone={STATUS_TONES[row.status] ?? 'grey'}>{STATUS_LABELS[row.status] ?? row.status}</Pill>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </article>
      </section>

      <section className="card">
        <header className="card__head">
          <div>
            <h2>Recent maintenance receipts</h2>
            <p>Latest payments recorded at the society office.</p>
          </div>
        </header>
        {data.recent_payments.length === 0 ? (
          <EmptyState title="No payments recorded yet" description="Receipts issued to families will show up here." />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Receipt</th>
                  <th>Family</th>
                  <th>For month</th>
                  <th>Paid on</th>
                  <th>Mode</th>
                  <th className="num">Amount</th>
                </tr>
              </thead>
              <tbody>
                {data.recent_payments.map((row) => (
                  <tr key={row.id}>
                    <td className="mono">{row.receipt_no}</td>
                    <td>
                      <strong>{row.unit_no}</strong> · {row.family_name}
                    </td>
                    <td>{periodLabel(row.period)}</td>
                    <td>{formatDate(row.paid_on)}</td>
                    <td>{capitalizeMode(row.mode)}</td>
                    <td className="num">
                      <strong>{formatINR(row.amount_paise)}</strong>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="facts-row">
        <div className="fact">
          <span className="fact__icon"><CalendarClock size={17} /></span>
          <div>
            <strong>Reminder window</strong>
            <p>Daily reminders run from the 5th to the 10th for unpaid dues, and every send is logged.</p>
          </div>
        </div>
        <div className="fact">
          <span className="fact__icon"><ClipboardCheck size={17} /></span>
          <div>
            <strong>Activities</strong>
            <p>
              {data.activities_summary.pending_approval} awaiting approval · {data.activities_summary.approved} approved ·{' '}
              {data.activities_summary.in_progress} in progress · {data.activities_summary.completed} completed.
            </p>
          </div>
        </div>
        <div className="fact">
          <span className="fact__icon"><IndianRupee size={17} /></span>
          <div>
            <strong>Data as on {formatDate(today)}</strong>
            <p>All figures are computed from recorded receipts, approved invoices and the ledger, in Indian Standard Time.</p>
          </div>
        </div>
      </section>

      <p className="page-footnote">
        Looking at an earlier month? Choose <Link to={`/maintenance?period=${minFuturePeriod}`}>Maintenance</Link> or{' '}
        <Link to="/reports">Reports</Link> for date-range and year-wise analysis.{' '}
        {f.fy_net_paise >= 0 ? <TrendingUp size={13} aria-hidden="true" /> : <TrendingDown size={13} aria-hidden="true" />}
      </p>
    </>
  );
}

function capitalizeMode(mode: string): string {
  if (mode === 'BANK_TRANSFER') return 'Bank transfer';
  if (mode === 'UPI') return 'UPI';
  return mode.charAt(0) + mode.slice(1).toLowerCase();
}
