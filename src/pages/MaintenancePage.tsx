import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  BellRing,
  CalendarDays,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Eye,
  IndianRupee,
  Mail,
  Printer,
  ReceiptIndianRupee,
  Search,
  Send,
  Wallet,
} from 'lucide-react';
import { api, ApiError } from '../lib/api';
import {
  addMonthsToPeriod,
  formatDate,
  formatDateTimeIST,
  formatINR,
  parseRupeesToPaise,
  paiseToRupeeInput,
  periodLabel,
  periodLongLabel,
} from '../lib/format';
import type {
  DueRow,
  DueStatus,
  MaintenanceResponse,
  RecordedPayment,
  ReminderRunResult,
  ReminderView,
  RemindersResponse,
} from '../types';
import { useAuth } from '../state/AuthContext';
import { useToast } from '../components/Toast';
import { Modal } from '../components/Modal';
import { EmptyState, ErrorState, LoadingState, PageHeader, Pill, ProgressBar, type PillTone } from '../components/ui';

const EARLIEST_PERIOD = '2020-04';
const MODES = [
  { value: 'UPI', label: 'UPI' },
  { value: 'BANK_TRANSFER', label: 'Bank transfer' },
  { value: 'CASH', label: 'Cash' },
  { value: 'CHEQUE', label: 'Cheque' },
  { value: 'CARD', label: 'Card' },
] as const;

type Mode = (typeof MODES)[number]['value'];

const STATUS_META: Record<DueStatus, { label: string; tone: PillTone }> = {
  PAID: { label: 'Paid', tone: 'green' },
  OVERDUE: { label: 'Overdue', tone: 'red' },
  PARTIAL: { label: 'Partially paid', tone: 'blue' },
  PENDING: { label: 'Pending', tone: 'amber' },
};

const REMINDER_TONES: Record<string, PillTone> = { SENT: 'green', LOGGED: 'blue', FAILED: 'red' };

function buildPeriods(currentPeriod: string): string[] {
  const out: string[] = [];
  let cursor = EARLIEST_PERIOD;
  let guard = 0;
  while (cursor <= currentPeriod && guard < 200) {
    out.push(cursor);
    cursor = addMonthsToPeriod(cursor, 1);
    guard += 1;
  }
  return out.reverse();
}

function modeLabel(mode: string): string {
  return MODES.find((m) => m.value === mode)?.label ?? mode;
}

export function MaintenancePage() {
  const { user, today } = useAuth();
  const toast = useToast();
  const canOperate = user?.role === 'ADMIN' || user?.role === 'MAKER';
  const [searchParams, setSearchParams] = useSearchParams();
  const currentPeriod = today.slice(0, 7);
  const periodOptions = useMemo(() => buildPeriods(currentPeriod), [currentPeriod]);
  const requestedPeriod = searchParams.get('period');
  const period = requestedPeriod && periodOptions.includes(requestedPeriod) ? requestedPeriod : currentPeriod;
  const tab = searchParams.get('tab') === 'reminders' ? 'reminders' : 'dues';

  const [data, setData] = useState<MaintenanceResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [reminders, setReminders] = useState<ReminderView[] | null>(null);
  const [remindersLoading, setRemindersLoading] = useState(false);
  const [remindersError, setRemindersError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [messageView, setMessageView] = useState<ReminderView | null>(null);

  const [statusFilter, setStatusFilter] = useState<'ALL' | DueStatus>('ALL');
  const [query, setQuery] = useState('');

  const [payTarget, setPayTarget] = useState<DueRow | null>(null);
  const [amountInput, setAmountInput] = useState('');
  const [paidOn, setPaidOn] = useState(today);
  const [mode, setMode] = useState<Mode>('UPI');
  const [reference, setReference] = useState('');
  const [notes, setNotes] = useState('');
  const [payError, setPayError] = useState<string | null>(null);
  const [paying, setPaying] = useState(false);
  const [receipt, setReceipt] = useState<RecordedPayment | null>(null);

  const setPeriod = (next: string) => {
    const params = new URLSearchParams(searchParams);
    if (next === currentPeriod) params.delete('period');
    else params.set('period', next);
    setSearchParams(params, { replace: true });
  };

  const setTab = (next: 'dues' | 'reminders') => {
    const params = new URLSearchParams(searchParams);
    if (next === 'dues') params.delete('tab');
    else params.set('tab', 'reminders');
    setSearchParams(params, { replace: true });
  };

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError(null);
      setData((prev) => (prev && prev.period !== period ? null : prev));
      try {
        const payload = await api.get<MaintenanceResponse>(`/maintenance?period=${encodeURIComponent(period)}`, signal);
        setData(payload);
      } catch (err) {
        if ((err as Error).name === 'AbortError') return;
        setError(err instanceof ApiError ? err.message : 'Unable to load maintenance dues.');
      } finally {
        setLoading(false);
      }
    },
    [period],
  );

  const loadReminders = useCallback(
    async (signal?: AbortSignal) => {
      setRemindersLoading(true);
      setRemindersError(null);
      try {
        const payload = await api.get<RemindersResponse>(`/maintenance/reminders?period=${encodeURIComponent(period)}`, signal);
        setReminders(payload.reminders);
      } catch (err) {
        if ((err as Error).name === 'AbortError') return;
        setRemindersError(err instanceof ApiError ? err.message : 'Unable to load the reminder outbox.');
      } finally {
        setRemindersLoading(false);
      }
    },
    [period],
  );

  useEffect(() => {
    document.title = 'Maintenance · eSociety';
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  useEffect(() => {
    setReminders(null);
    setStatusFilter('ALL');
    setQuery('');
  }, [period]);

  useEffect(() => {
    if (tab !== 'reminders') return;
    const controller = new AbortController();
    void loadReminders(controller.signal);
    return () => controller.abort();
  }, [tab, loadReminders, data]);

  const rows = data?.rows ?? [];
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows.filter((row) => {
      if (statusFilter !== 'ALL' && row.status !== statusFilter) return false;
      if (!q) return true;
      return `${row.unit_no} ${row.family_name} ${row.primary_contact}`.toLowerCase().includes(q);
    });
  }, [rows, statusFilter, query]);

  const openPayment = (row: DueRow) => {
    setPayTarget(row);
    setAmountInput(paiseToRupeeInput(row.balance_paise));
    setPaidOn(today);
    setMode('UPI');
    setReference('');
    setNotes('');
    setPayError(null);
  };

  const parsedAmount = parseRupeesToPaise(amountInput);
  const payPreview = useMemo(() => {
    if (!payTarget || parsedAmount === null) return null;
    const baseOutstanding = Math.max(0, payTarget.base_amount_paise - payTarget.base_paid_paise);
    const fineOutstanding = Math.max(0, payTarget.fine_paise - payTarget.fine_paid_paise);
    const baseComponent = Math.min(parsedAmount, baseOutstanding);
    return {
      baseOutstanding,
      fineOutstanding,
      baseComponent,
      fineComponent: Math.max(0, parsedAmount - baseComponent),
      after: payTarget.balance_paise - parsedAmount,
    };
  }, [payTarget, parsedAmount]);

  const quickFill = (kind: 'full' | 'base') => {
    if (!payTarget) return;
    if (kind === 'full') setAmountInput(paiseToRupeeInput(payTarget.balance_paise));
    else setAmountInput(paiseToRupeeInput(Math.max(0, payTarget.base_amount_paise - payTarget.base_paid_paise)));
  };

  const submitPayment = async (event: FormEvent) => {
    event.preventDefault();
    if (!payTarget) return;
    setPayError(null);
    if (parsedAmount === null || parsedAmount <= 0) {
      setPayError('Enter a valid payment amount greater than zero.');
      return;
    }
    if (parsedAmount > payTarget.balance_paise) {
      setPayError(`Amount cannot exceed the outstanding balance of ${formatINR(payTarget.balance_paise)}.`);
      return;
    }
    if (!paidOn) {
      setPayError('Select the payment date.');
      return;
    }
    if (paidOn > today) {
      setPayError('Payment date cannot be in the future.');
      return;
    }
    setPaying(true);
    try {
      const result = await api.post<{ payment: RecordedPayment; due: DueRow; message: string }>('/maintenance/payments', {
        family_id: payTarget.family_id,
        period: payTarget.period,
        amount_paise: parsedAmount,
        paid_on: paidOn,
        mode,
        reference: reference.trim() || null,
        notes: notes.trim() || null,
      });
      setPayTarget(null);
      setReceipt(result.payment);
      toast.success(result.message);
      await load();
      if (tab === 'reminders') void loadReminders();
    } catch (err) {
      setPayError(err instanceof ApiError ? err.message : 'Unable to record the payment.');
    } finally {
      setPaying(false);
    }
  };

  const runReminders = async () => {
    setRunning(true);
    try {
      const result = await api.post<{ result: ReminderRunResult; reminders: ReminderView[]; message: string }>(
        '/maintenance/reminders/run',
      );
      toast.success(result.message);
      await Promise.all([load(), loadReminders()]);
      if (tab !== 'reminders') setTab('reminders');
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Unable to run reminders.');
      void load();
    } finally {
      setRunning(false);
    }
  };

  const summary = data?.summary;
  const windowOpen = data?.reminder_window.openToday ?? false;

  return (
    <>
      <PageHeader
        eyebrow="Monthly billing"
        title="Maintenance"
        description={
          data ? (
            <>
              Dues for <strong>{periodLongLabel(data.period)}</strong> are payable by <strong>{formatDate(data.due_date)}</strong>. A flat
              late fine of <strong>{formatINR(data.fine_paise)}</strong> applies after the due date.
            </>
          ) : (
            'Track monthly maintenance dues, record payments and follow up on defaulters.'
          )
        }
        actions={
          canOperate ? (
            <button
              type="button"
              className="btn btn--primary"
              onClick={() => void runReminders()}
              disabled={running || !windowOpen || !data}
              title={windowOpen ? 'Generate and send reminders for today' : `Reminders can only be sent from the 5th to the 10th (today is the ${Number(today.slice(8, 10))}th)`}
            >
              <Send size={15} /> {running ? 'Running…' : windowOpen ? 'Run reminders now' : 'Reminders open 5th–10th'}
            </button>
          ) : null
        }
      />

      <section className="control-bar">
        <div className="period-picker">
          <label htmlFor="period-select" className="period-picker__label">
            <CalendarDays size={16} /> Billing month
          </label>
          <div className="period-picker__controls">
            <button
              type="button"
              className="icon-btn icon-btn--bordered"
              aria-label="Previous month"
              disabled={period <= EARLIEST_PERIOD}
              onClick={() => setPeriod(monthStep(period, -1))}
            >
              <ChevronLeft size={17} />
            </button>
            <select id="period-select" className="input period-picker__select" value={period} onChange={(event) => setPeriod(event.target.value)}>
              {periodOptions.map((option) => (
                <option key={option} value={option}>
                  {periodLongLabel(option)}
                  {option === currentPeriod ? ' · current' : ''}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="icon-btn icon-btn--bordered"
              aria-label="Next month"
              disabled={period >= currentPeriod}
              onClick={() => setPeriod(monthStep(period, 1))}
            >
              <ChevronRight size={17} />
            </button>
          </div>
        </div>

        {period !== currentPeriod ? (
          <button type="button" className="btn btn--secondary btn--sm" onClick={() => setPeriod(currentPeriod)}>
            Jump to current month
          </button>
        ) : null}

        <div className="tabs" role="tablist" aria-label="Maintenance views">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'dues'}
            className={tab === 'dues' ? 'tabs__btn tabs__btn--active' : 'tabs__btn'}
            onClick={() => setTab('dues')}
          >
            <ReceiptIndianRupee size={15} /> Dues register
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'reminders'}
            className={tab === 'reminders' ? 'tabs__btn tabs__btn--active' : 'tabs__btn'}
            onClick={() => setTab('reminders')}
          >
            <BellRing size={15} /> Reminders outbox
          </button>
        </div>
      </section>

      {tab === 'dues' ? (
        loading && !data ? (
          <LoadingState label="Loading maintenance register…" />
        ) : error && !data ? (
          <ErrorState message={error} onRetry={() => void load()} />
        ) : data && summary ? (
          <>
            <section className="kpi-grid kpi-grid--5">
              <div className="kpi">
                <span className="kpi__label">Collected</span>
                <strong className="kpi__value">{formatINR(summary.collected_paise)}</strong>
                <ProgressBar value={summary.collection_rate_pct} />
                <span className="kpi__foot">{summary.collection_rate_pct}% of {formatINR(summary.total_billed_paise)} billed</span>
              </div>
              <div className="kpi">
                <span className="kpi__label">Outstanding</span>
                <strong className={`kpi__value${summary.outstanding_paise > 0 ? ' kpi__value--red' : ''}`}>
                  {formatINR(summary.outstanding_paise)}
                </strong>
                <span className="kpi__foot">
                  Base {formatINR(summary.base_billed_paise - summary.base_collected_paise)} · fines{' '}
                  {formatINR(summary.fines_paise - summary.fine_collected_paise)}
                </span>
              </div>
              <div className="kpi">
                <span className="kpi__label">Paid in full</span>
                <strong className="kpi__value">{summary.paid_families}<small> / {summary.families}</small></strong>
                <span className="kpi__foot">Fines collected {formatINR(summary.fine_collected_paise)}</span>
              </div>
              <div className="kpi">
                <span className="kpi__label">Overdue</span>
                <strong className={`kpi__value${summary.defaulter_families > 0 ? ' kpi__value--red' : ''}`}>
                  {summary.defaulter_families}
                </strong>
                <span className="kpi__foot">Past the due date with a balance</span>
              </div>
              <div className="kpi">
                <span className="kpi__label">Awaiting payment</span>
                <strong className="kpi__value">{summary.partial_families + summary.pending_families}</strong>
                <span className="kpi__foot">
                  {summary.partial_families} partial · {summary.pending_families} not started
                </span>
              </div>
            </section>

            <section className="card">
              <div className="toolbar toolbar--wrap">
                <div className="filter-chips" role="group" aria-label="Filter dues by status">
                  {(['ALL', 'OVERDUE', 'PENDING', 'PARTIAL', 'PAID'] as const).map((option) => {
                    const count = option === 'ALL' ? rows.length : rows.filter((r) => r.status === option).length;
                    return (
                      <button
                        key={option}
                        type="button"
                        className={`filter-chip${statusFilter === option ? ' filter-chip--active' : ''}`}
                        onClick={() => setStatusFilter(option)}
                      >
                        {option === 'ALL' ? 'All' : STATUS_META[option].label}
                        <span>{count}</span>
                      </button>
                    );
                  })}
                </div>
                <div className="search-box">
                  <Search size={16} aria-hidden="true" />
                  <input
                    type="search"
                    className="input"
                    placeholder="Search unit, family or contact"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    aria-label="Search dues"
                  />
                </div>
              </div>

              {filtered.length === 0 ? (
                <EmptyState
                  icon={<Wallet size={22} />}
                  title={rows.length === 0 ? 'No dues raised for this month' : 'No families match your filters'}
                  description={
                    rows.length === 0
                      ? 'No active family was billable in this period. Dues are raised automatically for active families.'
                      : 'Try clearing the status filter or search term.'
                  }
                />
              ) : (
                <div className="table-wrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th>Unit &amp; family</th>
                        <th>Due date</th>
                        <th className="num">Base + fine</th>
                        <th className="num">Paid</th>
                        <th className="num">Balance</th>
                        <th>Status</th>
                        <th>Reminders</th>
                        {canOperate ? <th className="actions-col">Action</th> : null}
                      </tr>
                    </thead>
                    <tbody>
                      {filtered.map((row) => {
                        const meta = STATUS_META[row.status];
                        return (
                          <tr key={row.id} className={row.status === 'OVERDUE' ? 'row--overdue' : undefined}>
                            <td>
                              <strong>{row.unit_no}</strong> · {row.family_name}
                              <div className="cell-sub">{row.primary_contact}</div>
                            </td>
                            <td>
                              <div className="cell-stack">
                                <span>{formatDate(row.due_date)}</span>
                                {row.last_payment_date ? (
                                  <span className="cell-sub">Last paid {formatDate(row.last_payment_date)}</span>
                                ) : (
                                  <span className="cell-sub">No payment yet</span>
                                )}
                              </div>
                            </td>
                            <td className="num">
                              <div className="cell-stack cell-stack--right">
                                <strong>{formatINR(row.total_payable_paise)}</strong>
                                <span className="cell-sub">
                                  {formatINR(row.base_amount_paise)}
                                  {row.fine_paise > 0 ? ` + ${formatINR(row.fine_paise)} fine` : ''}
                                </span>
                              </div>
                            </td>
                            <td className="num">{formatINR(row.paid_paise)}</td>
                            <td className="num">
                              <strong className={row.balance_paise > 0 ? 'text-red' : 'text-green'}>{formatINR(row.balance_paise)}</strong>
                            </td>
                            <td>
                              <div className="cell-stack">
                                <Pill tone={meta.tone} dot>
                                  {meta.label}
                                </Pill>
                                {row.status === 'OVERDUE' && row.days_overdue > 0 ? (
                                  <span className="cell-sub">{row.days_overdue} day{row.days_overdue === 1 ? '' : 's'} overdue</span>
                                ) : null}
                              </div>
                            </td>
                            <td>
                              <span className="reminder-count">
                                <Mail size={13} aria-hidden="true" /> {row.reminders_sent}
                              </span>
                            </td>
                            {canOperate ? (
                              <td className="actions-col">
                                {row.balance_paise > 0 ? (
                                  <button type="button" className="btn btn--primary btn--sm" onClick={() => openPayment(row)}>
                                    <IndianRupee size={14} /> Record payment
                                  </button>
                                ) : (
                                  <span className="muted-inline">
                                    <CheckCircle2 size={14} /> Settled
                                  </span>
                                )}
                              </td>
                            ) : null}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              <p className="table-foot">
                Showing {filtered.length} of {rows.length} families for {periodLongLabel(data.period)}. Payments are allocated
                to base maintenance first, then to any late fine.
              </p>
            </section>
          </>
        ) : null
      ) : (
        <section className="card">
          <header className="card__head">
            <div>
              <h2>Reminder outbox · {periodLabel(period)}</h2>
              <p>
                Reminders are generated daily from the {data?.reminder_window.startDay ?? 5}th to the {data?.reminder_window.endDay ?? 10}th
                for families with an outstanding balance. Each day&apos;s reminder is sent once per family; recipient addresses are masked in the log.
              </p>
            </div>
            <Pill tone={windowOpen ? 'green' : 'grey'} dot>
              {windowOpen ? 'Window open today' : 'Window closed today'}
            </Pill>
          </header>

          {remindersLoading && !reminders ? (
            <LoadingState label="Loading reminder outbox…" />
          ) : remindersError && !reminders ? (
            <ErrorState message={remindersError} onRetry={() => void loadReminders()} />
          ) : reminders && reminders.length === 0 ? (
            <EmptyState
              icon={<BellRing size={22} />}
              title="No reminders generated for this month"
              description={
                windowOpen
                  ? 'Use “Run reminders now” to generate today’s reminders for unpaid dues.'
                  : 'Reminders are generated automatically each day between the 5th and the 10th for families with an unpaid balance.'
              }
            />
          ) : reminders ? (
            <>
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Reminder date</th>
                      <th>Family</th>
                      <th>Recipient (masked)</th>
                      <th>Status</th>
                      <th>Subject</th>
                      <th className="actions-col">Message</th>
                    </tr>
                  </thead>
                  <tbody>
                    {reminders.map((reminder) => (
                      <tr key={reminder.id}>
                        <td>{formatDate(reminder.reminder_date)}</td>
                        <td>
                          <strong>{reminder.unit_no}</strong> · {reminder.family_name}
                        </td>
                        <td className="mono">{reminder.recipient_masked}</td>
                        <td>
                          <Pill tone={REMINDER_TONES[reminder.status] ?? 'grey'} dot>
                            {reminder.status === 'SENT' ? 'Sent' : reminder.status === 'LOGGED' ? 'Logged (no mail server)' : 'Failed'}
                          </Pill>
                        </td>
                        <td className="cell-clip">{reminder.subject}</td>
                        <td className="actions-col">
                          <button type="button" className="btn btn--ghost btn--sm" onClick={() => setMessageView(reminder)}>
                            <Eye size={14} /> View
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="table-foot">
                {reminders.length} reminder{reminders.length === 1 ? '' : 's'} listed for {periodLongLabel(period)}. In demo mode
                (no SMTP configured) reminders are logged rather than emailed.
              </p>
            </>
          ) : null}
        </section>
      )}

      {/* Record payment modal */}
      <Modal
        open={payTarget !== null}
        title={payTarget ? `Record payment · ${payTarget.unit_no}` : 'Record payment'}
        subtitle={
          payTarget
            ? `${payTarget.family_name} · ${periodLongLabel(payTarget.period)} · due ${formatDate(payTarget.due_date)}`
            : undefined
        }
        onClose={() => !paying && setPayTarget(null)}
        size="md"
        footer={
          <>
            <button type="button" className="btn btn--secondary" onClick={() => setPayTarget(null)} disabled={paying}>
              Cancel
            </button>
            <button type="submit" form="payment-form" className="btn btn--primary" disabled={paying}>
              {paying ? 'Recording…' : 'Record payment & issue receipt'}
            </button>
          </>
        }
      >
        {payTarget ? (
          <form id="payment-form" className="form-stack" onSubmit={(event) => void submitPayment(event)}>
            {payError ? (
              <div className="inline-alert inline-alert--error" role="alert">
                {payError}
              </div>
            ) : null}

            <div className="pay-summary">
              <div>
                <span>Base outstanding</span>
                <strong>{formatINR(Math.max(0, payTarget.base_amount_paise - payTarget.base_paid_paise))}</strong>
              </div>
              <div>
                <span>Fine outstanding</span>
                <strong>{formatINR(Math.max(0, payTarget.fine_paise - payTarget.fine_paid_paise))}</strong>
              </div>
              <div className="pay-summary__total">
                <span>Total balance</span>
                <strong>{formatINR(payTarget.balance_paise)}</strong>
              </div>
            </div>

            <div className="field">
              <label className="field__label" htmlFor="payment-amount">
                Amount received (₹)
              </label>
              <div className="amount-row">
                <span className="amount-row__prefix">₹</span>
                <input
                  id="payment-amount"
                  className="input"
                  inputMode="decimal"
                  value={amountInput}
                  onChange={(event) => setAmountInput(event.target.value.replace(/[^\d.]/g, ''))}
                  placeholder="0"
                  autoComplete="off"
                  required
                />
              </div>
              <div className="quick-amounts">
                <button type="button" className="chip-btn" onClick={() => quickFill('full')}>
                  Full balance
                </button>
                <button
                  type="button"
                  className="chip-btn"
                  onClick={() => quickFill('base')}
                  disabled={payTarget.base_amount_paise - payTarget.base_paid_paise >= payTarget.balance_paise}
                >
                  Base maintenance only
                </button>
              </div>
              {payPreview && parsedAmount !== null && parsedAmount > 0 ? (
                <div className="alloc-preview">
                  <span>
                    Allocation: <strong>{formatINR(payPreview.baseComponent)}</strong> to maintenance
                    {payPreview.fineComponent > 0 ? (
                      <>
                        {' '}
                        + <strong>{formatINR(payPreview.fineComponent)}</strong> to fine
                      </>
                    ) : null}
                  </span>
                  <span>{payPreview.after > 0 ? `Balance after payment: ${formatINR(payPreview.after)}` : 'Clears the full balance'}</span>
                </div>
              ) : null}
            </div>

            <div className="form-grid">
              <label className="field">
                <span className="field__label">Payment date</span>
                <input
                  className="input"
                  type="date"
                  value={paidOn}
                  max={today}
                  onChange={(event) => setPaidOn(event.target.value)}
                  required
                />
                <span className="field__hint">Cannot be after today ({formatDate(today)}).</span>
              </label>
              <label className="field">
                <span className="field__label">Payment mode</span>
                <select className="input" value={mode} onChange={(event) => setMode(event.target.value as Mode)}>
                  {MODES.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field form-grid__full">
                <span className="field__label">Reference (optional)</span>
                <input
                  className="input"
                  value={reference}
                  onChange={(event) => setReference(event.target.value)}
                  placeholder={mode === 'CASH' ? 'Not applicable for cash' : 'UPI / NEFT / cheque reference'}
                  maxLength={100}
                />
              </label>
              <label className="field form-grid__full">
                <span className="field__label">Notes (optional)</span>
                <textarea
                  className="input textarea"
                  rows={2}
                  value={notes}
                  onChange={(event) => setNotes(event.target.value)}
                  placeholder="Anything the accounts team should know about this payment"
                  maxLength={500}
                />
              </label>
            </div>
          </form>
        ) : null}
      </Modal>

      {/* Receipt modal */}
      <Modal
        open={receipt !== null}
        title="Payment recorded"
        subtitle="The receipt has been saved to the ledger and the family's balance is updated."
        onClose={() => setReceipt(null)}
        size="sm"
        footer={
          <>
            <button type="button" className="btn btn--secondary" onClick={() => window.print()}>
              <Printer size={15} /> Print receipt
            </button>
            <button type="button" className="btn btn--primary" onClick={() => setReceipt(null)}>
              Done
            </button>
          </>
        }
      >
        {receipt ? (
          <div className="receipt" id="receipt-printable">
            <div className="receipt__head">
              <div>
                <p className="eyebrow">Payment receipt</p>
                <h3>{receipt.unit_no} · {receipt.family_name}</h3>
              </div>
              <CheckCircle2 size={28} className="text-green" aria-hidden="true" />
            </div>
            <dl className="receipt__grid">
              <div>
                <dt>Receipt number</dt>
                <dd className="mono">{receipt.receipt_no}</dd>
              </div>
              <div>
                <dt>Payment date</dt>
                <dd>{formatDate(receipt.paid_on)}</dd>
              </div>
              <div>
                <dt>For the month of</dt>
                <dd>{periodLongLabel(receipt.period)}</dd>
              </div>
              <div>
                <dt>Payment mode</dt>
                <dd>{modeLabel(receipt.mode)}</dd>
              </div>
              <div>
                <dt>Reference</dt>
                <dd>{receipt.reference || '—'}</dd>
              </div>
              <div>
                <dt>Recorded on</dt>
                <dd>{formatDateTimeIST(receipt.created_at)}</dd>
              </div>
            </dl>
            <div className="receipt__lines">
              <div>
                <span>Maintenance charges</span>
                <strong>{formatINR(receipt.base_component_paise)}</strong>
              </div>
              <div>
                <span>Late payment fine</span>
                <strong>{formatINR(receipt.fine_component_paise)}</strong>
              </div>
              <div className="receipt__total">
                <span>Total received</span>
                <strong>{formatINR(receipt.amount_paise)}</strong>
              </div>
            </div>
            <div className={`receipt__due receipt__due--${receipt.due.status.toLowerCase()}`}>
              {receipt.due.balance_paise > 0 ? (
                <>
                  <AlertTriangle size={15} /> Balance remaining: <strong>{formatINR(receipt.due.balance_paise)}</strong>
                </>
              ) : (
                <>
                  <CheckCircle2 size={15} /> Fully settled for {periodLongLabel(receipt.period)}
                </>
              )}
            </div>
            {receipt.notes ? <p className="receipt__notes">Note: {receipt.notes}</p> : null}
            <p className="receipt__thanks">Thank you. Please retain this receipt for your records.</p>
          </div>
        ) : null}
      </Modal>

      {/* Reminder message modal */}
      <Modal
        open={messageView !== null}
        title={messageView ? `Reminder · ${messageView.unit_no}` : 'Reminder'}
        subtitle={messageView ? `${formatDate(messageView.reminder_date)} · to ${messageView.recipient_masked}` : undefined}
        onClose={() => setMessageView(null)}
        size="md"
        footer={
          <button type="button" className="btn btn--primary" onClick={() => setMessageView(null)}>
            Close
          </button>
        }
      >
        {messageView ? (
          <div className="reminder-message">
            <div className="reminder-message__meta">
              <Pill tone={REMINDER_TONES[messageView.status] ?? 'grey'} dot>
                {messageView.status === 'SENT' ? 'Sent' : messageView.status === 'LOGGED' ? 'Logged (no mail server)' : 'Failed'}
              </Pill>
              <span className="cell-sub">
                <Clock3 size={12} aria-hidden="true" /> Generated {formatDateTimeIST(messageView.created_at)}
              </span>
            </div>
            <p className="reminder-message__subject">{messageView.subject}</p>
            <pre className="reminder-message__body">{messageView.body}</pre>
            {messageView.error ? <div className="inline-alert inline-alert--error">{messageView.error}</div> : null}
          </div>
        ) : null}
      </Modal>
    </>
  );
}

function monthStep(period: string, delta: number): string {
  return addMonthsToPeriod(period, delta);
}
