import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Ban,
  CalendarRange,
  Check,
  CheckCircle2,
  ClipboardCheck,
  Clock3,
  PauseCircle,
  Play,
  Plus,
  Sparkles,
  UserRound,
  Wallet,
  X,
} from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { formatDate, formatINR, parseRupeesToPaise, periodLabel, titleCase } from '../lib/format';
import type { Activity, ActivityStatus } from '../types';
import { useAuth } from '../state/AuthContext';
import { useToast } from '../components/Toast';
import { Modal } from '../components/Modal';
import { EmptyState, ErrorState, LoadingState, PageHeader, Pill, type PillTone } from '../components/ui';

const ACTIVITY_CATEGORIES = [
  'Repairs & Maintenance',
  'Security',
  'Housekeeping',
  'Landscaping',
  'Community Events',
  'Compliance',
  'Utilities',
  'Amenities',
  'Other',
] as const;

const STATUS_META: Record<ActivityStatus, { label: string; tone: PillTone }> = {
  PENDING_APPROVAL: { label: 'Pending approval', tone: 'amber' },
  APPROVED: { label: 'Approved', tone: 'blue' },
  IN_PROGRESS: { label: 'In progress', tone: 'teal' },
  COMPLETED: { label: 'Completed', tone: 'green' },
  REJECTED: { label: 'Rejected', tone: 'red' },
  CANCELLED: { label: 'Cancelled', tone: 'grey' },
};

const FILTERS: Array<{ value: 'ALL' | ActivityStatus; label: string }> = [
  { value: 'ALL', label: 'All' },
  { value: 'PENDING_APPROVAL', label: 'Pending approval' },
  { value: 'APPROVED', label: 'Approved' },
  { value: 'IN_PROGRESS', label: 'In progress' },
  { value: 'COMPLETED', label: 'Completed' },
  { value: 'REJECTED', label: 'Rejected' },
  { value: 'CANCELLED', label: 'Cancelled' },
];

interface ActivityForm {
  title: string;
  description: string;
  category: string;
  type: 'COST' | 'NON_COST';
  estimated_cost: string;
  vendor: string;
  planned_start: string;
  planned_end: string;
}

const EMPTY_FORM: ActivityForm = {
  title: '',
  description: '',
  category: 'Repairs & Maintenance',
  type: 'COST',
  estimated_cost: '',
  vendor: '',
  planned_start: '',
  planned_end: '',
};

export function ActivitiesPage() {
  const { user } = useAuth();
  const toast = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const canSubmit = user?.role === 'ADMIN' || user?.role === 'MAKER';
  const isChecker = user?.role === 'CHECKER';

  const rawStatus = searchParams.get('status');
  const statusFilter: 'ALL' | ActivityStatus =
    rawStatus && FILTERS.some((f) => f.value === rawStatus) ? (rawStatus as ActivityStatus) : 'ALL';
  const typeFilter = searchParams.get('type') === 'NON_COST' ? 'NON_COST' : searchParams.get('type') === 'COST' ? 'COST' : 'ALL';

  const [activities, setActivities] = useState<Activity[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [form, setForm] = useState<ActivityForm>(EMPTY_FORM);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [decisionTarget, setDecisionTarget] = useState<Activity | null>(null);
  const [decision, setDecision] = useState<'APPROVE' | 'REJECT'>('APPROVE');
  const [decisionReason, setDecisionReason] = useState('');
  const [decisionError, setDecisionError] = useState<string | null>(null);

  const [progressTarget, setProgressTarget] = useState<{ activity: Activity; next: 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED' } | null>(null);
  const [progressNote, setProgressNote] = useState('');
  const [actualCost, setActualCost] = useState('');
  const [progressError, setProgressError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError(null);
    try {
      const payload = await api.get<{ activities: Activity[] }>('/activities', signal);
      setActivities(payload.activities);
    } catch (err) {
      if ((err as Error).name === 'AbortError') return;
      setError(err instanceof ApiError ? err.message : 'Unable to load activities.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    document.title = 'Activities · eSociety';
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const setFilter = (key: 'status' | 'type', value: string) => {
    const params = new URLSearchParams(searchParams);
    if (value === 'ALL') params.delete(key);
    else params.set(key, value);
    setSearchParams(params, { replace: true });
  };

  const all = activities ?? [];
  const counts = useMemo(() => {
    const base: Record<string, number> = { ALL: all.length };
    for (const activity of all) base[activity.status] = (base[activity.status] ?? 0) + 1;
    return base;
  }, [all]);

  const filtered = useMemo(
    () =>
      all.filter((activity) => {
        if (statusFilter !== 'ALL' && activity.status !== statusFilter) return false;
        if (typeFilter !== 'ALL' && activity.type !== typeFilter) return false;
        return true;
      }),
    [all, statusFilter, typeFilter],
  );

  const openCreate = () => {
    setForm(EMPTY_FORM);
    setFormError(null);
    setCreateOpen(true);
  };

  const submitCreate = async (event: FormEvent) => {
    event.preventDefault();
    setFormError(null);
    let estimated = 0;
    if (form.type === 'COST') {
      const parsed = parseRupeesToPaise(form.estimated_cost);
      if (parsed === null || parsed <= 0) {
        setFormError('Enter a valid estimated cost greater than zero for a cost activity.');
        return;
      }
      estimated = parsed;
    }
    if (form.planned_start && form.planned_end && form.planned_start > form.planned_end) {
      setFormError('Planned end date cannot be before the planned start date.');
      return;
    }
    setSaving(true);
    try {
      const result = await api.post<{ activity: Activity; message: string }>('/activities', {
        title: form.title.trim(),
        description: form.description.trim() || null,
        category: form.category,
        type: form.type,
        estimated_cost_paise: estimated,
        vendor: form.vendor.trim() || null,
        planned_start: form.planned_start || null,
        planned_end: form.planned_end || null,
      });
      toast.success(result.message);
      setCreateOpen(false);
      await load();
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : 'Unable to submit the activity.');
    } finally {
      setSaving(false);
    }
  };

  const openDecision = (activity: Activity, kind: 'APPROVE' | 'REJECT') => {
    setDecisionTarget(activity);
    setDecision(kind);
    setDecisionReason('');
    setDecisionError(null);
  };

  const submitDecision = async () => {
    if (!decisionTarget) return;
    setDecisionError(null);
    if (decision === 'REJECT' && !decisionReason.trim()) {
      setDecisionError('Please give a reason for rejecting this activity.');
      return;
    }
    setBusyId(decisionTarget.id);
    try {
      const result = await api.post<{ activity: Activity; message: string }>(`/activities/${decisionTarget.id}/decision`, {
        decision,
        reason: decisionReason.trim() || null,
      });
      toast.success(result.message);
      setDecisionTarget(null);
      await load();
    } catch (err) {
      setDecisionError(err instanceof ApiError ? err.message : 'Unable to record the decision.');
    } finally {
      setBusyId(null);
    }
  };

  const openProgress = (activity: Activity, next: 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED') => {
    setProgressTarget({ activity, next });
    setProgressNote('');
    setActualCost(
      activity.type === 'COST'
        ? activity.actual_cost_paise > 0
          ? String(activity.actual_cost_paise / 100)
          : String(activity.estimated_cost_paise / 100)
        : '',
    );
    setProgressError(null);
  };

  const submitProgress = async () => {
    if (!progressTarget) return;
    setProgressError(null);
    if (progressTarget.next === 'CANCELLED' && !progressNote.trim()) {
      setProgressError('Please add a note explaining why this activity is being cancelled.');
      return;
    }
    const payload: Record<string, unknown> = {
      status: progressTarget.next,
      progress_note: progressNote.trim() || null,
    };
    if (progressTarget.activity.type === 'COST' && progressTarget.next === 'COMPLETED') {
      if (actualCost.trim() !== '') {
        const parsed = parseRupeesToPaise(actualCost);
        if (parsed === null) {
          setProgressError('Enter a valid actual cost, or leave it blank to keep the current value.');
          return;
        }
        payload.actual_cost_paise = parsed;
      }
    }
    setBusyId(progressTarget.activity.id);
    try {
      const result = await api.patch<{ activity: Activity; message: string }>(
        `/activities/${progressTarget.activity.id}/status`,
        payload,
      );
      toast.success(result.message);
      setProgressTarget(null);
      await load();
    } catch (err) {
      setProgressError(err instanceof ApiError ? err.message : 'Unable to update the activity.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <>
      <PageHeader
        eyebrow="Projects & events"
        title="Activities"
        description="Track society projects, events and non-cost initiatives from submission through checker approval to completion."
        actions={
          canSubmit ? (
            <button type="button" className="btn btn--primary" onClick={openCreate}>
              <Plus size={16} /> Submit activity
            </button>
          ) : null
        }
      />

      {loading && !activities ? (
        <LoadingState label="Loading activities…" />
      ) : error && !activities ? (
        <ErrorState message={error} onRetry={() => void load()} />
      ) : (
        <>
          <section className="summary-strip">
            <div className="summary-tile">
              <span>Pending approval</span>
              <strong>{counts.PENDING_APPROVAL ?? 0}</strong>
            </div>
            <div className="summary-tile">
              <span>Approved</span>
              <strong>{counts.APPROVED ?? 0}</strong>
            </div>
            <div className="summary-tile">
              <span>In progress</span>
              <strong>{counts.IN_PROGRESS ?? 0}</strong>
            </div>
            <div className="summary-tile">
              <span>Completed</span>
              <strong>{counts.COMPLETED ?? 0}</strong>
            </div>
            <div className="summary-tile">
              <span>Rejected / cancelled</span>
              <strong>{(counts.REJECTED ?? 0) + (counts.CANCELLED ?? 0)}</strong>
            </div>
          </section>

          <section className="card card--flush">
            <div className="toolbar toolbar--wrap toolbar--padded">
              <div className="filter-chips" role="group" aria-label="Filter activities by status">
                {FILTERS.map((filter) => (
                  <button
                    key={filter.value}
                    type="button"
                    className={`filter-chip${statusFilter === filter.value ? ' filter-chip--active' : ''}`}
                    onClick={() => setFilter('status', filter.value)}
                  >
                    {filter.label}
                    <span>{counts[filter.value] ?? 0}</span>
                  </button>
                ))}
              </div>
              <div className="segmented" role="group" aria-label="Filter by cost type">
                {(['ALL', 'COST', 'NON_COST'] as const).map((option) => (
                  <button
                    key={option}
                    type="button"
                    className={typeFilter === option ? 'segmented__btn segmented__btn--active' : 'segmented__btn'}
                    onClick={() => setFilter('type', option)}
                  >
                    {option === 'ALL' ? 'All types' : option === 'COST' ? 'Cost' : 'Non-cost'}
                  </button>
                ))}
              </div>
            </div>

            {filtered.length === 0 ? (
              <EmptyState
                icon={<ClipboardCheck size={22} />}
                title={all.length === 0 ? 'No activities yet' : 'No activities match these filters'}
                description={
                  all.length === 0
                    ? 'Submit a project or event for checker approval to get started.'
                    : 'Try a different status or cost type.'
                }
              />
            ) : (
              <div className="activity-grid">
                {filtered.map((activity) => {
                  const meta = STATUS_META[activity.status];
                  const isCost = activity.type === 'COST';
                  const remaining = Math.max(0, activity.estimated_cost_paise - activity.committed_paise);
                  return (
                    <article key={activity.id} className={`activity activity--${activity.status.toLowerCase()}`}>
                      <header className="activity__head">
                        <div className="activity__tags">
                          <Pill tone={meta.tone} dot>
                            {meta.label}
                          </Pill>
                          <Pill tone={isCost ? 'amber' : 'teal'}>{isCost ? 'Cost activity' : 'Non-cost activity'}</Pill>
                        </div>
                        <span className="activity__category">{activity.category}</span>
                      </header>

                      <div className="activity__body">
                        <h3>{activity.title}</h3>
                        {activity.description ? <p className="activity__desc">{activity.description}</p> : null}

                        <dl className="activity__facts">
                          <div>
                            <dt><Wallet size={13} /> Budget</dt>
                            <dd>{isCost ? formatINR(activity.estimated_cost_paise) : 'No cost'}</dd>
                          </div>
                          <div>
                            <dt><Sparkles size={13} /> Committed</dt>
                            <dd>{isCost ? formatINR(activity.committed_paise) : '—'}</dd>
                          </div>
                          <div>
                            <dt><CheckCircle2 size={13} /> Paid</dt>
                            <dd>{isCost ? formatINR(activity.paid_paise) : '—'}</dd>
                          </div>
                          <div>
                            <dt><CalendarRange size={13} /> Schedule</dt>
                            <dd>
                              {activity.planned_start ? formatDate(activity.planned_start) : 'Not set'}
                              {activity.planned_end ? ` → ${formatDate(activity.planned_end)}` : ''}
                            </dd>
                          </div>
                        </dl>

                        {isCost && ['APPROVED', 'IN_PROGRESS', 'COMPLETED'].includes(activity.status) ? (
                          <div className="activity__budget">
                            <div className="activity__budget-row">
                              <span>Uncommitted budget</span>
                              <strong>{formatINR(remaining)}</strong>
                            </div>
                            <div className="activity__budget-bar">
                              <span
                                style={{
                                  width: `${Math.min(100, activity.estimated_cost_paise > 0 ? (activity.committed_paise / activity.estimated_cost_paise) * 100 : 0)}%`,
                                }}
                              />
                            </div>
                          </div>
                        ) : null}

                        {activity.vendor ? (
                          <p className="activity__vendor">
                            <UserRound size={14} aria-hidden="true" /> Vendor: <strong>{activity.vendor}</strong>
                          </p>
                        ) : null}

                        {activity.progress_note ? (
                          <div className="activity__note activity__note--progress">
                            <strong>Progress note</strong>
                            <p>{activity.progress_note}</p>
                          </div>
                        ) : null}

                        {activity.rejection_reason ? (
                          <div className="activity__note activity__note--reject">
                            <strong>Rejection reason</strong>
                            <p>{activity.rejection_reason}</p>
                          </div>
                        ) : null}

                        <div className="activity__meta">
                          <span>
                            Submitted by <strong>{activity.created_by_name ?? '—'}</strong>
                            {activity.created_at ? ` · ${periodLabel(activity.created_at.slice(0, 7))}` : ''}
                          </span>
                          {activity.approved_by_name ? (
                            <span>
                              {activity.status === 'REJECTED' ? 'Reviewed' : 'Approved'} by <strong>{activity.approved_by_name}</strong>
                              {activity.approved_at ? ` · ${formatDate(activity.approved_at.slice(0, 10))}` : ''}
                            </span>
                          ) : (
                            <span>
                              <Clock3 size={12} aria-hidden="true" /> Awaiting checker review
                            </span>
                          )}
                        </div>
                      </div>

                      {((isChecker && activity.status === 'PENDING_APPROVAL' && activity.created_by !== user?.id) ||
                        (canSubmit && ['APPROVED', 'IN_PROGRESS'].includes(activity.status))) ? (
                        <footer className="activity__foot">
                          {isChecker && activity.status === 'PENDING_APPROVAL' && activity.created_by !== user?.id ? (
                            <>
                              <button
                                type="button"
                                className="btn btn--danger btn--sm"
                                onClick={() => openDecision(activity, 'REJECT')}
                                disabled={busyId === activity.id}
                              >
                                <X size={14} /> Reject
                              </button>
                              <button
                                type="button"
                                className="btn btn--primary btn--sm"
                                onClick={() => openDecision(activity, 'APPROVE')}
                                disabled={busyId === activity.id}
                              >
                                <Check size={14} /> Approve activity
                              </button>
                            </>
                          ) : null}
                          {canSubmit && activity.status === 'APPROVED' ? (
                            <button
                              type="button"
                              className="btn btn--primary btn--sm"
                              onClick={() => openProgress(activity, 'IN_PROGRESS')}
                              disabled={busyId === activity.id}
                            >
                              <Play size={14} /> Start activity
                            </button>
                          ) : null}
                          {canSubmit && activity.status === 'IN_PROGRESS' ? (
                            <button
                              type="button"
                              className="btn btn--primary btn--sm"
                              onClick={() => openProgress(activity, 'COMPLETED')}
                              disabled={busyId === activity.id}
                            >
                              <CheckCircle2 size={14} /> Mark completed
                            </button>
                          ) : null}
                          {canSubmit && ['APPROVED', 'IN_PROGRESS'].includes(activity.status) ? (
                            <button
                              type="button"
                              className="btn btn--ghost-danger btn--sm"
                              onClick={() => openProgress(activity, 'CANCELLED')}
                              disabled={busyId === activity.id}
                            >
                              <Ban size={14} /> Cancel
                            </button>
                          ) : null}
                        </footer>
                      ) : null}
                    </article>
                  );
                })}
              </div>
            )}
          </section>

          {isChecker ? (
            <p className="page-footnote">
              <PauseCircle size={13} aria-hidden="true" /> As a checker you can approve or reject submitted activities. Cost activities can only
              be paid after approval, and linked payment requests cannot exceed the approved activity budget.
            </p>
          ) : null}
        </>
      )}

      {/* Create modal */}
      <Modal
        open={createOpen}
        title="Submit an activity"
        subtitle="Activities are reviewed by a checker before work begins. Cost activities carry a budget that payment requests are checked against."
        onClose={() => !saving && setCreateOpen(false)}
        size="lg"
        footer={
          <>
            <button type="button" className="btn btn--secondary" onClick={() => setCreateOpen(false)} disabled={saving}>
              Cancel
            </button>
            <button type="submit" form="activity-form" className="btn btn--primary" disabled={saving}>
              {saving ? 'Submitting…' : 'Submit for approval'}
            </button>
          </>
        }
      >
        <form id="activity-form" className="form-grid" onSubmit={(event) => void submitCreate(event)}>
          {formError ? (
            <div className="inline-alert inline-alert--error form-grid__full" role="alert">
              {formError}
            </div>
          ) : null}
          <label className="field form-grid__full">
            <span className="field__label">Activity title</span>
            <input
              className="input"
              value={form.title}
              onChange={(event) => setForm({ ...form, title: event.target.value })}
              placeholder="e.g. Repainting of Tower C lobby"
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
              {ACTIVITY_CATEGORIES.map((category) => (
                <option key={category} value={category}>
                  {category}
                </option>
              ))}
            </select>
          </label>
          <div className="field">
            <span className="field__label">Activity type</span>
            <div className="segmented segmented--full" role="group" aria-label="Activity type">
              <button
                type="button"
                className={form.type === 'COST' ? 'segmented__btn segmented__btn--active' : 'segmented__btn'}
                onClick={() => setForm({ ...form, type: 'COST' })}
              >
                Cost activity
              </button>
              <button
                type="button"
                className={form.type === 'NON_COST' ? 'segmented__btn segmented__btn--active' : 'segmented__btn'}
                onClick={() => setForm({ ...form, type: 'NON_COST' })}
              >
                Non-cost activity
              </button>
            </div>
          </div>
          <label className="field">
            <span className="field__label">Estimated cost (₹)</span>
            <input
              className="input"
              inputMode="decimal"
              value={form.estimated_cost}
              onChange={(event) => setForm({ ...form, estimated_cost: event.target.value.replace(/[^\d.]/g, '') })}
              placeholder={form.type === 'COST' ? 'e.g. 250000' : 'Not applicable for non-cost activities'}
              disabled={form.type === 'NON_COST'}
              required={form.type === 'COST'}
            />
            <span className="field__hint">
              {form.type === 'COST' ? 'Payment requests linked to this activity cannot exceed this budget.' : 'Non-cost activities are tracked for progress only.'}
            </span>
          </label>
          <label className="field">
            <span className="field__label">Vendor or organiser (optional)</span>
            <input
              className="input"
              value={form.vendor}
              onChange={(event) => setForm({ ...form, vendor: event.target.value })}
              placeholder="e.g. Shubh Events"
              maxLength={120}
            />
          </label>
          <label className="field">
            <span className="field__label">Planned start (optional)</span>
            <input
              className="input"
              type="date"
              value={form.planned_start}
              onChange={(event) => setForm({ ...form, planned_start: event.target.value })}
            />
          </label>
          <label className="field">
            <span className="field__label">Planned end (optional)</span>
            <input
              className="input"
              type="date"
              value={form.planned_end}
              onChange={(event) => setForm({ ...form, planned_end: event.target.value })}
            />
          </label>
          <label className="field form-grid__full">
            <span className="field__label">Description (optional)</span>
            <textarea
              className="input textarea"
              rows={3}
              value={form.description}
              onChange={(event) => setForm({ ...form, description: event.target.value })}
              placeholder="Scope of work, why it is needed and any quotations received"
              maxLength={1000}
            />
          </label>
        </form>
      </Modal>

      {/* Checker decision modal */}
      <Modal
        open={decisionTarget !== null}
        title={decision === 'APPROVE' ? 'Approve activity' : 'Reject activity'}
        subtitle={decisionTarget?.title}
        onClose={() => !busyId && setDecisionTarget(null)}
        size="sm"
        footer={
          <>
            <button type="button" className="btn btn--secondary" onClick={() => setDecisionTarget(null)} disabled={busyId !== null}>
              Cancel
            </button>
            <button
              type="button"
              className={`btn ${decision === 'APPROVE' ? 'btn--primary' : 'btn--danger'}`}
              onClick={() => void submitDecision()}
              disabled={busyId !== null}
            >
              {busyId ? 'Saving…' : decision === 'APPROVE' ? 'Approve activity' : 'Reject activity'}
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
                <span>Type</span>
                <strong>{decisionTarget.type === 'COST' ? 'Cost activity' : 'Non-cost activity'}</strong>
              </div>
              <div>
                <span>Estimated cost</span>
                <strong>{decisionTarget.type === 'COST' ? formatINR(decisionTarget.estimated_cost_paise) : '—'}</strong>
              </div>
              <div className="pay-summary__total">
                <span>Submitted by</span>
                <strong>{decisionTarget.created_by_name ?? '—'}</strong>
              </div>
            </div>
          ) : null}
          <label className="field">
            <span className="field__label">
              {decision === 'APPROVE' ? 'Review note (optional)' : 'Reason for rejection'}
            </span>
            <textarea
              className="input textarea"
              rows={3}
              value={decisionReason}
              onChange={(event) => setDecisionReason(event.target.value)}
              placeholder={
                decision === 'APPROVE'
                  ? 'Any conditions or remarks for the maker'
                  : 'Explain what needs to change before this can be approved'
              }
              maxLength={500}
              required={decision === 'REJECT'}
            />
          </label>
          <p className="modal-text modal-text--muted">
            {decision === 'APPROVE'
              ? 'Approving allows the maker to start the activity and raise payment requests against its budget.'
              : 'Rejected activities are closed and cannot be paid against.'}
          </p>
        </div>
      </Modal>

      {/* Progress modal */}
      <Modal
        open={progressTarget !== null}
        title={
          progressTarget?.next === 'IN_PROGRESS'
            ? 'Start activity'
            : progressTarget?.next === 'COMPLETED'
              ? 'Mark activity completed'
              : 'Cancel activity'
        }
        subtitle={progressTarget?.activity.title}
        onClose={() => !busyId && setProgressTarget(null)}
        size="sm"
        footer={
          <>
            <button type="button" className="btn btn--secondary" onClick={() => setProgressTarget(null)} disabled={busyId !== null}>
              Close
            </button>
            <button
              type="button"
              className={`btn ${progressTarget?.next === 'CANCELLED' ? 'btn--danger' : 'btn--primary'}`}
              onClick={() => void submitProgress()}
              disabled={busyId !== null}
            >
              {busyId ? 'Saving…' : progressTarget?.next === 'IN_PROGRESS' ? 'Start activity' : progressTarget?.next === 'COMPLETED' ? 'Mark completed' : 'Cancel activity'}
            </button>
          </>
        }
      >
        <div className="form-stack">
          {progressError ? (
            <div className="inline-alert inline-alert--error" role="alert">
              {progressError}
            </div>
          ) : null}
          {progressTarget?.activity.type === 'COST' && progressTarget.next === 'COMPLETED' ? (
            <label className="field">
              <span className="field__label">Actual cost (₹)</span>
              <input
                className="input"
                inputMode="decimal"
                value={actualCost}
                onChange={(event) => setActualCost(event.target.value.replace(/[^\d.]/g, ''))}
                placeholder={String(progressTarget.activity.estimated_cost_paise / 100)}
              />
              <span className="field__hint">Final spend recorded for reporting. Leave blank to keep the current value.</span>
            </label>
          ) : null}
          <label className="field">
            <span className="field__label">
              {progressTarget?.next === 'CANCELLED' ? 'Reason for cancelling' : 'Progress note (optional)'}
            </span>
            <textarea
              className="input textarea"
              rows={3}
              value={progressNote}
              onChange={(event) => setProgressNote(event.target.value)}
              placeholder={
                progressTarget?.next === 'CANCELLED'
                  ? 'Why is this activity being cancelled?'
                  : 'What is the latest update on this activity?'
              }
              maxLength={500}
              required={progressTarget?.next === 'CANCELLED'}
            />
          </label>
          <p className="modal-text modal-text--muted">
            {progressTarget?.next === 'IN_PROGRESS'
              ? 'The activity moves to “In progress”. Payment requests can be raised against its remaining budget.'
              : progressTarget?.next === 'COMPLETED'
                ? 'The activity is closed as completed. Its actual cost is included in yearly spending and YoY reports.'
                : 'Cancelled activities stop accepting new payment requests. Any existing requests still need separate review.'}
          </p>
        </div>
      </Modal>
    </>
  );
}
