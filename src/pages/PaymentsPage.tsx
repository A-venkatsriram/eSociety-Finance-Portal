import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  BadgeCheck,
  Banknote,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleDollarSign,
  ClipboardList,
  Clock3,
  Eye,
  FileText,
  Landmark,
  Link2,
  Plus,
  Search,
  ShieldAlert,
  ThumbsDown,
  ThumbsUp,
  Wallet,
  X,
} from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { formatDate, formatINR, parseRupeesToPaise, paiseToRupeeInput, periodLabel } from '../lib/format';
import type { Activity, PaymentRequest, PaymentRequestStatus, PaymentRequestsResponse } from '../types';
import { useAuth } from '../state/AuthContext';
import { useToast } from '../components/Toast';
import { Modal } from '../components/Modal';
import { EmptyState, ErrorState, LoadingState, PageHeader, Pill, type PillTone } from '../components/ui';

const EXPENSE_CATEGORIES = [
  'Security Services',
  'Housekeeping',
  'Repairs & Maintenance',
  'Utilities',
  'Landscaping',
  'Professional Fees',
  'Community Events',
  'Compliance & Audit',
  'Insurance',
  'Staff Salaries',
  'Other',
] as const;

const PAYMENT_MODES = [
  { value: 'UPI', label: 'UPI' },
  { value: 'BANK_TRANSFER', label: 'Bank transfer' },
  { value: 'CASH', label: 'Cash' },
  { value: 'CHEQUE', label: 'Cheque' },
  { value: 'CARD', label: 'Card' },
] as const;

type PaymentMode = (typeof PAYMENT_MODES)[number]['value'];

const STATUS_META: Record<PaymentRequestStatus, { label: string; tone: PillTone }> = {
  PENDING_APPROVAL: { label: 'Pending approval', tone: 'amber' },
  APPROVED: { label: 'Approved · unpaid', tone: 'blue' },
  REJECTED: { label: 'Rejected', tone: 'red' },
  PAID: { label: 'Paid', tone: 'green' },
  CANCELLED: { label: 'Cancelled', tone: 'grey' },
};

const FILTERS: Array<{ value: StatusFilter; label: string }> = [
  { value: 'PENDING_APPROVAL', label: 'Pending approval' },
  { value: 'APPROVED', label: 'Approved · unpaid' },
  { value: 'PAID', label: 'Paid' },
  { value: 'REJECTED', label: 'Rejected' },
  { value: 'ALL', label: 'All requests' },
];

const PAGE_SIZE = 10;

type StatusFilter = PaymentRequestStatus | 'ALL';

function modeLabel(mode: string | null): string {
  if (!mode) return '—';
  return PAYMENT_MODES.find((m) => m.value === mode)?.label ?? mode;
}

interface CreateForm {
  vendor_name: string;
  invoice_no: string;
  invoice_date: string;
  invoice_amount: string;
  request_amount: string;
  category: string;
  due_date: string;
  activity_id: string;
  description: string;
}

function emptyCreateForm(today: string): CreateForm {
  return {
    vendor_name: '',
    invoice_no: '',
    invoice_date: today,
    invoice_amount: '',
    request_amount: '',
    category: 'Repairs & Maintenance',
    due_date: '',
    activity_id: '',
    description: '',
  };
}

export function PaymentsPage() {
  const { user, today } = useAuth();
  const toast = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const canSubmit = user?.role === 'ADMIN' || user?.role === 'MAKER';
  const isChecker = user?.role === 'CHECKER';

  const rawStatus = searchParams.get('status');
  const statusFilter: StatusFilter = (
    rawStatus && FILTERS.some((f) => f.value === rawStatus) ? rawStatus : 'PENDING_APPROVAL'
  ) as StatusFilter;

  const [requests, setRequests] = useState<PaymentRequest[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);

  const [activities, setActivities] = useState<Activity[]>([]);

  const [createOpen, setCreateOpen] = useState(false);
  const [form, setForm] = useState<CreateForm>(() => emptyCreateForm(today));
  const [requestTouched, setRequestTouched] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [decisionTarget, setDecisionTarget] = useState<PaymentRequest | null>(null);
  const [decision, setDecision] = useState<'APPROVE' | 'REJECT'>('APPROVE');
  const [decisionReason, setDecisionReason] = useState('');
  const [decisionError, setDecisionError] = useState<string | null>(null);
  const [decisionBusy, setDecisionBusy] = useState(false);

  const [payTarget, setPayTarget] = useState<PaymentRequest | null>(null);
  const [paidOn, setPaidOn] = useState(today);
  const [payMode, setPayMode] = useState<PaymentMode>('BANK_TRANSFER');
  const [payReference, setPayReference] = useState('');
  const [payError, setPayError] = useState<string | null>(null);
  const [payBusy, setPayBusy] = useState(false);

  const [detail, setDetail] = useState<PaymentRequest | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError(null);
    try {
      const payload = await api.get<PaymentRequestsResponse>('/payment-requests', signal);
      setRequests(payload.requests);
    } catch (err) {
      if ((err as Error).name === 'AbortError') return;
      setError(err instanceof ApiError ? err.message : 'Unable to load payment requests.');
    } finally {
      setLoading(false);
    }
  }, []);

  const loadActivities = useCallback(async () => {
    try {
      const payload = await api.get<{ activities: Activity[] }>('/activities');
      setActivities(payload.activities);
    } catch {
      // Non-critical: the activity dropdown simply stays empty.
    }
  }, []);

  const openCreate = useCallback(() => {
    setForm(emptyCreateForm(today));
    setRequestTouched(false);
    setFormError(null);
    setCreateOpen(true);
    void loadActivities();
  }, [today, loadActivities]);

  useEffect(() => {
    document.title = 'Payments · eSociety';
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  useEffect(() => {
    if (searchParams.get('new') === '1' && canSubmit) {
      openCreate();
      const params = new URLSearchParams(searchParams);
      params.delete('new');
      setSearchParams(params, { replace: true });
    }
  }, [searchParams, setSearchParams, canSubmit, openCreate]);

  useEffect(() => {
    setPage(1);
  }, [statusFilter, query]);

  const all = requests ?? [];
  const counts = useMemo(() => {
    const base: Record<string, number> = { ALL: all.length };
    for (const request of all) base[request.status] = (base[request.status] ?? 0) + 1;
    return base;
  }, [all]);

  const summary = useMemo(() => {
    let pendingCount = 0;
    let pendingTotal = 0;
    let approvedCount = 0;
    let approvedTotal = 0;
    for (const request of all) {
      if (request.status === 'PENDING_APPROVAL') {
        pendingCount += 1;
        pendingTotal += request.request_amount_paise;
      } else if (request.status === 'APPROVED') {
        approvedCount += 1;
        approvedTotal += request.request_amount_paise;
      }
    }
    return { pendingCount, pendingTotal, approvedCount, approvedTotal };
  }, [all]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return all.filter((request) => {
      if (statusFilter !== 'ALL' && request.status !== statusFilter) return false;
      if (!q) return true;
      return [
        request.request_no,
        request.vendor_name,
        request.invoice_no,
        request.category,
        request.description ?? '',
        request.activity_title ?? '',
        request.created_by_name ?? '',
      ]
        .join(' ')
        .toLowerCase()
        .includes(q);
    });
  }, [all, statusFilter, query]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const paged = filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  const setFilter = (value: string) => {
    const params = new URLSearchParams(searchParams);
    if (value === 'PENDING_APPROVAL') params.delete('status');
    else params.set('status', value);
    setSearchParams(params, { replace: true });
  };

  // ── Create request ─────────────────────────────────────────────────────
  const eligibleActivities = useMemo(
    () =>
      activities.filter(
        (activity) => activity.type === 'COST' && ['APPROVED', 'IN_PROGRESS', 'COMPLETED'].includes(activity.status),
      ),
    [activities],
  );

  const selectedActivity = eligibleActivities.find((activity) => String(activity.id) === form.activity_id) ?? null;
  const selectedAvailable = selectedActivity
    ? Math.max(0, selectedActivity.estimated_cost_paise - selectedActivity.committed_paise)
    : null;

  const updateInvoiceAmount = (value: string) => {
    const cleaned = value.replace(/[^\d.]/g, '');
    setForm((current) => ({
      ...current,
      invoice_amount: cleaned,
      request_amount: requestTouched ? current.request_amount : cleaned,
    }));
  };

  const submitCreate = async (event: FormEvent) => {
    event.preventDefault();
    setFormError(null);
    const invoiceAmount = parseRupeesToPaise(form.invoice_amount);
    const requestAmount = parseRupeesToPaise(form.request_amount);
    if (invoiceAmount === null || invoiceAmount <= 0) {
      setFormError('Enter a valid invoice amount greater than zero.');
      return;
    }
    if (requestAmount === null || requestAmount <= 0) {
      setFormError('Enter a valid request amount greater than zero.');
      return;
    }
    if (requestAmount > invoiceAmount) {
      setFormError('Request amount cannot exceed the invoice amount.');
      return;
    }
    if (form.due_date && form.due_date < form.invoice_date) {
      setFormError('Due date cannot be before the invoice date.');
      return;
    }
    if (selectedActivity && requestAmount > (selectedAvailable ?? 0)) {
      setFormError(
        `This request exceeds the remaining budget of “${selectedActivity.title}” (${formatINR(selectedAvailable ?? 0)} available).`,
      );
      return;
    }
    setSaving(true);
    try {
      const result = await api.post<{ request: PaymentRequest; message: string }>('/payment-requests', {
        vendor_name: form.vendor_name.trim(),
        invoice_no: form.invoice_no.trim(),
        invoice_date: form.invoice_date,
        invoice_amount_paise: invoiceAmount,
        request_amount_paise: requestAmount,
        category: form.category,
        due_date: form.due_date || null,
        activity_id: form.activity_id ? Number(form.activity_id) : null,
        description: form.description.trim() || null,
      });
      toast.success(result.message);
      setCreateOpen(false);
      if (statusFilter === 'ALL' || statusFilter === 'PENDING_APPROVAL') {
        // Keep the current view; the new request appears in the pending queue.
      } else {
        setFilter('PENDING_APPROVAL');
      }
      await load();
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : 'Unable to submit the payment request.');
    } finally {
      setSaving(false);
    }
  };

  // ── Checker decision ───────────────────────────────────────────────────
  const openDecision = (request: PaymentRequest, kind: 'APPROVE' | 'REJECT') => {
    setDecisionTarget(request);
    setDecision(kind);
    setDecisionReason('');
    setDecisionError(null);
  };

  const submitDecision = async () => {
    if (!decisionTarget) return;
    setDecisionError(null);
    if (decision === 'REJECT' && !decisionReason.trim()) {
      setDecisionError('Please give a reason for rejecting this request.');
      return;
    }
    setDecisionBusy(true);
    try {
      const result = await api.post<{ request: PaymentRequest; message: string }>(
        `/payment-requests/${decisionTarget.id}/decision`,
        { decision, reason: decisionReason.trim() || null },
      );
      toast.success(result.message);
      setDecisionTarget(null);
      await load();
    } catch (err) {
      setDecisionError(err instanceof ApiError ? err.message : 'Unable to record the decision.');
    } finally {
      setDecisionBusy(false);
    }
  };

  // ── Mark paid ──────────────────────────────────────────────────────────
  const openMarkPaid = (request: PaymentRequest) => {
    setPayTarget(request);
    setPaidOn(today);
    setPayMode('BANK_TRANSFER');
    setPayReference('');
    setPayError(null);
  };

  const submitMarkPaid = async (event: FormEvent) => {
    event.preventDefault();
    if (!payTarget) return;
    setPayError(null);
    if (!paidOn) {
      setPayError('Select the payment date.');
      return;
    }
    if (paidOn > today) {
      setPayError('Payment date cannot be in the future.');
      return;
    }
    if (paidOn < payTarget.invoice_date) {
      setPayError(`Payment date cannot be before the invoice date (${formatDate(payTarget.invoice_date)}).`);
      return;
    }
    if (payTarget.approved_at) {
      const approvalDate = istDateString(payTarget.approved_at);
      if (paidOn < approvalDate) {
        setPayError(`Payment date cannot be before the checker approval date (${formatDate(approvalDate)}).`);
        return;
      }
    }
    if (payReference.trim().length < 2) {
      setPayError('Enter the payment reference (UTR, cheque number or transaction ID).');
      return;
    }
    setPayBusy(true);
    try {
      const result = await api.post<{ request: PaymentRequest; message: string }>(
        `/payment-requests/${payTarget.id}/mark-paid`,
        { paid_on: paidOn, payment_reference: payReference.trim(), payment_mode: payMode },
      );
      toast.success(result.message);
      setPayTarget(null);
      await load();
    } catch (err) {
      setPayError(err instanceof ApiError ? err.message : 'Unable to mark this payment as paid.');
    } finally {
      setPayBusy(false);
    }
  };

  const pageNumbers = Array.from({ length: totalPages }, (_, index) => index + 1).filter(
    (n) => n === 1 || n === totalPages || Math.abs(n - safePage) <= 1,
  );

  return (
    <>
      <PageHeader
        eyebrow="Outward payments"
        title="Payments"
        description="Every vendor invoice follows maker–checker control: a maker submits, a checker approves, and only then can the payment be marked as paid."
        actions={
          canSubmit ? (
            <button type="button" className="btn btn--primary" onClick={openCreate}>
              <Plus size={16} /> New payment request
            </button>
          ) : null
        }
      />

      {loading && !requests ? (
        <LoadingState label="Loading payment requests…" />
      ) : error && !requests ? (
        <ErrorState message={error} onRetry={() => void load()} />
      ) : (
        <>
          <section className="summary-strip">
            <div className="summary-tile">
              <span>Awaiting checker approval</span>
              <strong>
                {summary.pendingCount} <small>· {formatINR(summary.pendingTotal)}</small>
              </strong>
            </div>
            <div className="summary-tile">
              <span>Approved, awaiting payment</span>
              <strong>
                {summary.approvedCount} <small>· {formatINR(summary.approvedTotal)}</small>
              </strong>
            </div>
            <div className="summary-tile">
              <span>Paid this financial year</span>
              <strong>{formatINR(fyPaidTotal(all, today))}</strong>
            </div>
            <div className="summary-tile summary-tile--note">
              <ShieldAlert size={17} />
              <span>Creators cannot approve their own requests, and approvers cannot mark them paid.</span>
            </div>
          </section>

          <section className="card">
            <div className="toolbar toolbar--wrap">
              <div className="filter-chips" role="group" aria-label="Filter payment requests">
                {FILTERS.map((filter) => (
                  <button
                    key={filter.value}
                    type="button"
                    className={`filter-chip${statusFilter === filter.value ? ' filter-chip--active' : ''}`}
                    onClick={() => setFilter(filter.value)}
                  >
                    {filter.label}
                    <span>{counts[filter.value] ?? 0}</span>
                  </button>
                ))}
              </div>
              <div className="search-box">
                <Search size={16} aria-hidden="true" />
                <input
                  type="search"
                  className="input"
                  placeholder="Search vendor, invoice, request no or activity"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  aria-label="Search payment requests"
                />
              </div>
            </div>

            {filtered.length === 0 ? (
              <EmptyState
                icon={<Wallet size={22} />}
                title={
                  all.length === 0
                    ? 'No payment requests yet'
                    : query
                      ? 'No requests match your search'
                      : statusFilter === 'PENDING_APPROVAL'
                        ? 'Nothing waiting for approval'
                        : 'No requests in this view'
                }
                description={
                  all.length === 0
                    ? 'Submit a vendor invoice to start the approval workflow.'
                    : query
                      ? 'Try a different vendor, invoice number or request number.'
                      : 'Pick another status filter to see more payment requests.'
                }
              />
            ) : (
              <>
                <div className="table-wrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th>Request &amp; invoice</th>
                        <th>Vendor &amp; category</th>
                        <th>Due date</th>
                        <th className="num">Amount</th>
                        <th>Status</th>
                        <th className="actions-col">Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {paged.map((request) => {
                        const meta = STATUS_META[request.status] ?? { label: request.status, tone: 'grey' as PillTone };
                        const isOwnRequest = request.created_by === user?.id;
                        const canDecide = isChecker && request.status === 'PENDING_APPROVAL' && !isOwnRequest;
                        const canMarkPaid = canSubmit && request.status === 'APPROVED';
                        const approverIsSelf = request.approved_by === user?.id && canMarkPaid;
                        return (
                          <tr key={request.id}>
                            <td>
                              <div className="cell-stack">
                                <strong className="mono">{request.request_no}</strong>
                                <span className="cell-sub">
                                  {request.invoice_no} · {formatDate(request.invoice_date)}
                                </span>
                                {request.activity_title ? (
                                  <span className="cell-link">
                                    <Link2 size={12} aria-hidden="true" /> {request.activity_title}
                                  </span>
                                ) : null}
                              </div>
                            </td>
                            <td>
                              <div className="cell-stack">
                                <strong>{request.vendor_name}</strong>
                                <span className="cell-sub">{request.category}</span>
                                {request.description ? <span className="cell-clip cell-sub">{request.description}</span> : null}
                              </div>
                            </td>
                            <td>
                              <span className={request.due_date && request.due_date < today && ['PENDING_APPROVAL', 'APPROVED'].includes(request.status) ? 'text-red' : ''}>
                                {formatDate(request.due_date)}
                              </span>
                              {request.paid_at ? <div className="cell-sub">Paid {formatDate(request.paid_at)}</div> : null}
                            </td>
                            <td className="num">
                              <div className="cell-stack cell-stack--right">
                                <strong>{formatINR(request.request_amount_paise)}</strong>
                                {request.invoice_amount_paise !== request.request_amount_paise ? (
                                  <span className="cell-sub">Invoice {formatINR(request.invoice_amount_paise)}</span>
                                ) : null}
                              </div>
                            </td>
                            <td>
                              <div className="cell-stack">
                                <Pill tone={meta.tone} dot>
                                  {meta.label}
                                </Pill>
                                <span className="cell-sub">
                                  {request.status === 'PENDING_APPROVAL'
                                    ? `By ${request.created_by_name ?? '—'}`
                                    : request.status === 'APPROVED'
                                      ? `Approved by ${request.approved_by_name ?? '—'}`
                                      : request.status === 'PAID'
                                        ? `Paid via ${modeLabel(request.payment_mode)}`
                                        : request.approved_by_name
                                          ? `Reviewed by ${request.approved_by_name}`
                                          : ''}
                                </span>
                              </div>
                            </td>
                            <td className="actions-col">
                              <div className="row-actions">
                                {canDecide ? (
                                  <>
                                    <button
                                      type="button"
                                      className="btn btn--primary btn--sm"
                                      onClick={() => openDecision(request, 'APPROVE')}
                                    >
                                      <Check size={14} /> Approve
                                    </button>
                                    <button
                                      type="button"
                                      className="btn btn--danger-outline btn--sm"
                                      onClick={() => openDecision(request, 'REJECT')}
                                    >
                                      <X size={14} /> Reject
                                    </button>
                                  </>
                                ) : null}
                                {canDecide ? (
                                  <button type="button" className="btn btn--ghost btn--sm" onClick={() => setDetail(request)}>
                                    <Eye size={14} /> Details
                                  </button>
                                ) : null}
                                {canMarkPaid ? (
                                  <button
                                    type="button"
                                    className="btn btn--primary btn--sm"
                                    onClick={() => openMarkPaid(request)}
                                    disabled={approverIsSelf}
                                    title={
                                      approverIsSelf
                                        ? 'You approved this request. Another maker or administrator must mark it paid.'
                                        : 'Record the payment against this approved request'
                                    }
                                  >
                                    <Banknote size={14} /> Mark paid
                                  </button>
                                ) : null}
                                {!canDecide && !canMarkPaid ? (
                                  <button type="button" className="btn btn--ghost btn--sm" onClick={() => setDetail(request)}>
                                    <Eye size={14} /> View
                                  </button>
                                ) : null}
                                {canMarkPaid && approverIsSelf ? (
                                  <button type="button" className="btn btn--ghost btn--sm" onClick={() => setDetail(request)}>
                                    <Eye size={14} /> View
                                  </button>
                                ) : null}
                              </div>
                              {isChecker && request.status === 'PENDING_APPROVAL' && isOwnRequest ? (
                                <span className="cell-sub">Submitted by you — another checker must decide.</span>
                              ) : null}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                <div className="pagination">
                  <span className="pagination__info">
                    Showing {(safePage - 1) * PAGE_SIZE + 1}–{Math.min(filtered.length, safePage * PAGE_SIZE)} of {filtered.length}{' '}
                    request{filtered.length === 1 ? '' : 's'}
                    {query ? ` matching “${query}”` : ''}
                  </span>
                  <div className="pagination__controls">
                    <button
                      type="button"
                      className="icon-btn icon-btn--bordered"
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                      disabled={safePage <= 1}
                      aria-label="Previous page"
                    >
                      <ChevronLeft size={16} />
                    </button>
                    {pageNumbers.map((n, idx) => (
                      <span key={n} className="pagination__pages">
                        {idx > 0 && n - pageNumbers[idx - 1] > 1 ? <span className="pagination__gap">…</span> : null}
                        <button
                          type="button"
                          className={`pagination__page${n === safePage ? ' pagination__page--active' : ''}`}
                          onClick={() => setPage(n)}
                          aria-current={n === safePage ? 'page' : undefined}
                        >
                          {n}
                        </button>
                      </span>
                    ))}
                    <button
                      type="button"
                      className="icon-btn icon-btn--bordered"
                      onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                      disabled={safePage >= totalPages}
                      aria-label="Next page"
                    >
                      <ChevronRight size={16} />
                    </button>
                  </div>
                </div>
              </>
            )}
          </section>
        </>
      )}

      {/* Create request modal */}
      <Modal
        open={createOpen}
        title="New payment request"
        subtitle="Submit a vendor invoice for checker approval. The same vendor and invoice number cannot be submitted twice."
        onClose={() => !saving && setCreateOpen(false)}
        size="lg"
        footer={
          <>
            <button type="button" className="btn btn--secondary" onClick={() => setCreateOpen(false)} disabled={saving}>
              Cancel
            </button>
            <button type="submit" form="payment-request-form" className="btn btn--primary" disabled={saving}>
              {saving ? 'Submitting…' : 'Submit for checker approval'}
            </button>
          </>
        }
      >
        <form id="payment-request-form" className="form-grid" onSubmit={(event) => void submitCreate(event)}>
          {formError ? (
            <div className="inline-alert inline-alert--error form-grid__full" role="alert">
              {formError}
            </div>
          ) : null}
          <label className="field">
            <span className="field__label">Vendor name</span>
            <input
              className="input"
              value={form.vendor_name}
              onChange={(event) => setForm({ ...form, vendor_name: event.target.value })}
              placeholder="e.g. Sentinel Security Services"
              maxLength={120}
              required
            />
          </label>
          <label className="field">
            <span className="field__label">Category</span>
            <select
              className="input"
              value={form.category}
              onChange={(event) => setForm({ ...form, category: event.target.value })}
            >
              {EXPENSE_CATEGORIES.map((category) => (
                <option key={category} value={category}>
                  {category}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field__label">Invoice number</span>
            <input
              className="input"
              value={form.invoice_no}
              onChange={(event) => setForm({ ...form, invoice_no: event.target.value })}
              placeholder="e.g. INV-202612-014"
              maxLength={50}
              required
            />
          </label>
          <label className="field">
            <span className="field__label">Invoice date</span>
            <input
              className="input"
              type="date"
              value={form.invoice_date}
              onChange={(event) => setForm({ ...form, invoice_date: event.target.value })}
              required
            />
          </label>
          <label className="field">
            <span className="field__label">Invoice amount (₹)</span>
            <input
              className="input"
              inputMode="decimal"
              value={form.invoice_amount}
              onChange={(event) => updateInvoiceAmount(event.target.value)}
              placeholder="0"
              required
            />
          </label>
          <label className="field">
            <span className="field__label">Amount to pay now (₹)</span>
            <input
              className="input"
              inputMode="decimal"
              value={form.request_amount}
              onChange={(event) => {
                setRequestTouched(true);
                setForm({ ...form, request_amount: event.target.value.replace(/[^\d.]/g, '') });
              }}
              placeholder="Defaults to the invoice amount"
              required
            />
            <span className="field__hint">Cannot exceed the invoice amount. Use this for part payments or advances.</span>
          </label>
          <label className="field">
            <span className="field__label">Due date (optional)</span>
            <input
              className="input"
              type="date"
              value={form.due_date}
              min={form.invoice_date || undefined}
              onChange={(event) => setForm({ ...form, due_date: event.target.value })}
            />
            <span className="field__hint">Used to place the payable in the monthly payables report.</span>
          </label>
          <label className="field form-grid__full">
            <span className="field__label">Link to an approved cost activity (optional)</span>
            <select
              className="input"
              value={form.activity_id}
              onChange={(event) => setForm({ ...form, activity_id: event.target.value })}
            >
              <option value="">Not linked to an activity</option>
              {eligibleActivities.map((activity) => {
                const available = Math.max(0, activity.estimated_cost_paise - activity.committed_paise);
                return (
                  <option key={activity.id} value={activity.id}>
                    {activity.title} · budget {formatINR(activity.estimated_cost_paise)} · available {formatINR(available)}
                  </option>
                );
              })}
            </select>
            <span className="field__hint">
              {selectedActivity
                ? `“${selectedActivity.title}” has ${formatINR(selectedAvailable ?? 0)} of uncommitted budget remaining. The request cannot exceed it.`
                : 'Only checker-approved cost activities appear here. Linking lets the report track spend against budget.'}
            </span>
          </label>
          <label className="field form-grid__full">
            <span className="field__label">Description (optional)</span>
            <textarea
              className="input textarea"
              rows={2}
              value={form.description}
              onChange={(event) => setForm({ ...form, description: event.target.value })}
              placeholder={`What is this payment for? e.g. Monthly security guard deployment — ${periodLabel(today.slice(0, 7))}`}
              maxLength={500}
            />
          </label>
        </form>
      </Modal>

      {/* Decision modal */}
      <Modal
        open={decisionTarget !== null}
        title={decision === 'APPROVE' ? 'Approve payment request' : 'Reject payment request'}
        subtitle={decisionTarget ? `${decisionTarget.request_no} · ${decisionTarget.vendor_name}` : undefined}
        onClose={() => !decisionBusy && setDecisionTarget(null)}
        size="md"
        footer={
          <>
            <button type="button" className="btn btn--secondary" onClick={() => setDecisionTarget(null)} disabled={decisionBusy}>
              Cancel
            </button>
            <button
              type="button"
              className={`btn ${decision === 'APPROVE' ? 'btn--primary' : 'btn--danger'}`}
              onClick={() => void submitDecision()}
              disabled={decisionBusy}
            >
              {decisionBusy ? 'Saving…' : decision === 'APPROVE' ? 'Approve request' : 'Reject request'}
            </button>
          </>
        }
      >
        <div className="form-stack">
          {decisionError ? (
            <div className="inline-alert inline-alert--error" role="alert">
              {decisionError}
            </div>
          ) : null}
          {decisionTarget ? (
            <div className="pay-summary">
              <div>
                <span>Vendor</span>
                <strong>{decisionTarget.vendor_name}</strong>
              </div>
              <div>
                <span>Invoice</span>
                <strong>
                  {decisionTarget.invoice_no} · {formatINR(decisionTarget.invoice_amount_paise)}
                </strong>
              </div>
              <div className="pay-summary__total">
                <span>Requested</span>
                <strong>{formatINR(decisionTarget.request_amount_paise)}</strong>
              </div>
            </div>
          ) : null}
          {decisionTarget ? (
            <dl className="detail-grid">
              <div>
                <dt>Category</dt>
                <dd>{decisionTarget.category}</dd>
              </div>
              <div>
                <dt>Invoice date</dt>
                <dd>{formatDate(decisionTarget.invoice_date)}</dd>
              </div>
              <div>
                <dt>Due date</dt>
                <dd>{formatDate(decisionTarget.due_date)}</dd>
              </div>
              <div>
                <dt>Submitted by</dt>
                <dd>{decisionTarget.created_by_name ?? '—'}</dd>
              </div>
              {decisionTarget.activity_title ? (
                <div className="detail-grid__full">
                  <dt>Linked activity</dt>
                  <dd>{decisionTarget.activity_title}</dd>
                </div>
              ) : null}
              {decisionTarget.description ? (
                <div className="detail-grid__full">
                  <dt>Description</dt>
                  <dd>{decisionTarget.description}</dd>
                </div>
              ) : null}
            </dl>
          ) : null}
          <label className="field">
            <span className="field__label">
              {decision === 'APPROVE' ? 'Approval note (optional)' : 'Reason for rejection'}
            </span>
            <textarea
              className="input textarea"
              rows={3}
              value={decisionReason}
              onChange={(event) => setDecisionReason(event.target.value)}
              placeholder={
                decision === 'APPROVE'
                  ? 'Any remarks for the maker and accounts team'
                  : 'Explain what is wrong with this request (required)'
              }
              maxLength={500}
              required={decision === 'REJECT'}
            />
          </label>
          <p className="modal-text modal-text--muted">
            {decision === 'APPROVE'
              ? 'Approved requests move to the payment queue. As approver you will not be able to mark this payment as paid yourself.'
              : 'Rejected requests are closed. The maker can submit a fresh request, using a new invoice reference if needed.'}
          </p>
        </div>
      </Modal>

      {/* Mark paid modal */}
      <Modal
        open={payTarget !== null}
        title="Mark payment as paid"
        subtitle={payTarget ? `${payTarget.request_no} · ${payTarget.vendor_name}` : undefined}
        onClose={() => !payBusy && setPayTarget(null)}
        size="md"
        footer={
          <>
            <button type="button" className="btn btn--secondary" onClick={() => setPayTarget(null)} disabled={payBusy}>
              Cancel
            </button>
            <button type="submit" form="mark-paid-form" className="btn btn--primary" disabled={payBusy}>
              {payBusy ? 'Recording…' : `Mark ${payTarget ? formatINR(payTarget.request_amount_paise) : ''} as paid`}
            </button>
          </>
        }
      >
        {payTarget ? (
          <form id="mark-paid-form" className="form-stack" onSubmit={(event) => void submitMarkPaid(event)}>
            {payError ? (
              <div className="inline-alert inline-alert--error" role="alert">
                {payError}
              </div>
            ) : null}
            <div className="pay-summary">
              <div>
                <span>Invoice</span>
                <strong>{payTarget.invoice_no}</strong>
              </div>
              <div>
                <span>Approved by</span>
                <strong>{payTarget.approved_by_name ?? '—'}</strong>
              </div>
              <div className="pay-summary__total">
                <span>Payable</span>
                <strong>{formatINR(payTarget.request_amount_paise)}</strong>
              </div>
            </div>
            <p className="modal-text modal-text--muted">
              Approved by <strong>{payTarget.approved_by_name ?? 'checker'}</strong>
              {payTarget.approved_at ? ` on ${formatDate(istDateString(payTarget.approved_at))}` : ''}. Record the actual payment
              details below — this flows into monthly payables, yearly spending and YoY reports.
            </p>
            <div className="form-grid">
              <label className="field">
                <span className="field__label">Payment date</span>
                <input
                  className="input"
                  type="date"
                  value={paidOn}
                  min={payTarget.approved_at ? maxDate(payTarget.invoice_date, istDateString(payTarget.approved_at)) : payTarget.invoice_date}
                  max={today}
                  onChange={(event) => setPaidOn(event.target.value)}
                  required
                />
              </label>
              <label className="field">
                <span className="field__label">Payment mode</span>
                <select className="input" value={payMode} onChange={(event) => setPayMode(event.target.value as PaymentMode)}>
                  {PAYMENT_MODES.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field form-grid__full">
                <span className="field__label">Payment reference</span>
                <input
                  className="input"
                  value={payReference}
                  onChange={(event) => setPayReference(event.target.value)}
                  placeholder="UTR / NEFT reference, cheque number or transaction ID"
                  maxLength={100}
                  required
                />
              </label>
            </div>
          </form>
        ) : null}
      </Modal>

      {/* Detail modal */}
      <Modal
        open={detail !== null}
        title={detail ? detail.request_no : 'Payment request'}
        subtitle={detail ? `${detail.vendor_name} · invoice ${detail.invoice_no}` : undefined}
        onClose={() => setDetail(null)}
        size="md"
        footer={
          <button type="button" className="btn btn--primary" onClick={() => setDetail(null)}>
            Close
          </button>
        }
      >
        {detail ? (
          <div className="form-stack">
            <div className="detail-head">
              <Pill tone={(STATUS_META[detail.status] ?? { label: detail.status, tone: 'grey' }).tone} dot>
                {(STATUS_META[detail.status] ?? { label: detail.status }).label}
              </Pill>
              <strong className="detail-head__amount">{formatINR(detail.request_amount_paise)}</strong>
            </div>
            <dl className="detail-grid">
              <div>
                <dt>Vendor</dt>
                <dd>{detail.vendor_name}</dd>
              </div>
              <div>
                <dt>Category</dt>
                <dd>{detail.category}</dd>
              </div>
              <div>
                <dt>Invoice number</dt>
                <dd>{detail.invoice_no}</dd>
              </div>
              <div>
                <dt>Invoice date</dt>
                <dd>{formatDate(detail.invoice_date)}</dd>
              </div>
              <div>
                <dt>Invoice amount</dt>
                <dd>{formatINR(detail.invoice_amount_paise)}</dd>
              </div>
              <div>
                <dt>Requested amount</dt>
                <dd>{formatINR(detail.request_amount_paise)}</dd>
              </div>
              <div>
                <dt>Due date</dt>
                <dd>{formatDate(detail.due_date)}</dd>
              </div>
              <div>
                <dt>Submitted by</dt>
                <dd>{detail.created_by_name ?? '—'}</dd>
              </div>
              {detail.activity_title ? (
                <div className="detail-grid__full">
                  <dt>Linked activity</dt>
                  <dd>
                    <ClipboardList size={14} aria-hidden="true" /> {detail.activity_title}
                  </dd>
                </div>
              ) : null}
              {detail.description ? (
                <div className="detail-grid__full">
                  <dt>Description</dt>
                  <dd>{detail.description}</dd>
                </div>
              ) : null}
            </dl>

            <div className="timeline">
              <div className="timeline__item timeline__item--done">
                <span className="timeline__dot"><FileText size={13} /></span>
                <div>
                  <strong>Request submitted</strong>
                  <p>
                    {detail.created_by_name ?? 'Maker'} · {formatDate(detail.created_at.slice(0, 10))}
                  </p>
                </div>
              </div>
              <div className={`timeline__item${detail.approved_at ? ' timeline__item--done' : ''}${detail.status === 'REJECTED' ? ' timeline__item--rejected' : ''}`}>
                <span className="timeline__dot">
                  {detail.status === 'REJECTED' ? <ThumbsDown size={13} /> : <BadgeCheck size={13} />}
                </span>
                <div>
                  <strong>
                    {detail.status === 'REJECTED'
                      ? 'Rejected by checker'
                      : detail.approved_at
                        ? 'Approved by checker'
                        : 'Awaiting checker approval'}
                  </strong>
                  {detail.approved_at ? (
                    <p>
                      {detail.approved_by_name ?? 'Checker'} · {formatDate(detail.approved_at.slice(0, 10))}
                    </p>
                  ) : (
                    <p>A checker must review this request before any payment can be made.</p>
                  )}
                  {detail.rejection_reason ? <p className="timeline__reason">“{detail.rejection_reason}”</p> : null}
                </div>
              </div>
              <div className={`timeline__item${detail.status === 'PAID' ? ' timeline__item--done' : ''}`}>
                <span className="timeline__dot">
                  {detail.status === 'PAID' ? <CircleDollarSign size={13} /> : <Clock3 size={13} />}
                </span>
                <div>
                  <strong>{detail.status === 'PAID' ? 'Payment made' : 'Payment pending'}</strong>
                  {detail.status === 'PAID' ? (
                    <p>
                      {detail.paid_by_name ?? 'Maker'} · {formatDate(detail.paid_at)} via {modeLabel(detail.payment_mode)} · Ref{' '}
                      {detail.payment_reference ?? '—'}
                    </p>
                  ) : (
                    <p>
                      {detail.approved_at
                        ? 'Approved and waiting to be marked paid by a maker or administrator.'
                        : 'Available once a checker approves the request.'}
                    </p>
                  )}
                </div>
              </div>
            </div>
          </div>
        ) : null}
      </Modal>
    </>
  );
}

function istDateString(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso.slice(0, 10);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(date);
}

function maxDate(a: string, b: string): string {
  return a > b ? a : b;
}

function fyStartFor(date: string): string {
  const [year, month] = date.split('-').map(Number);
  return month >= 4 ? `${year}-04-01` : `${year - 1}-04-01`;
}

function fyPaidTotal(requests: PaymentRequest[], today: string): number {
  const start = fyStartFor(today);
  const end = `${Number(start.slice(0, 4)) + 1}-03-31`;
  return requests
    .filter((request) => request.status === 'PAID' && request.paid_at && request.paid_at >= start && request.paid_at <= end)
    .reduce((sum, request) => sum + request.request_amount_paise, 0);
}
