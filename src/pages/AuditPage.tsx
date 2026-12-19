import { useCallback, useEffect, useState } from 'react';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  History,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { api, ApiError, toQuery } from '../lib/api';
import { formatDateTimeIST, titleCase } from '../lib/format';
import type { AuditLog, AuditResponse } from '../types';
import { EmptyState, ErrorState, LoadingState, PageHeader, Pill, type PillTone } from '../components/ui';

const ENTITY_TYPES = [
  'family',
  'maintenance_payment',
  'activity',
  'payment_request',
  'settings',
  'user',
  'reminder',
];

function actionTone(action: string): PillTone {
  if (/REJECTED|FAILED|DEACTIVATED|REVOKED/.test(action)) return 'red';
  if (/APPROVED|PAID|RECORDED|COMPLETED|REACTIVATED|CHANGED|SUCCESS/.test(action)) return 'green';
  if (/UPDATED|RUN|APPLIED|RESET/.test(action)) return 'amber';
  if (/SUBMITTED|CREATED|ONBOARDED|SUBMITTED/.test(action)) return 'teal';
  if (/LOGIN|LOGOUT/.test(action)) return 'blue';
  return 'grey';
}

function prettyJson(raw: string | null): string {
  if (!raw) return 'No additional details recorded.';
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

function actionLabel(action: string): string {
  return action
    .toLowerCase()
    .split('_')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

export function AuditPage() {
  const [action, setAction] = useState('');
  const [entityType, setEntityType] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [limit, setLimit] = useState(25);
  const [offset, setOffset] = useState(0);

  const [data, setData] = useState<AuditResponse | null>(null);
  const [actions, setActions] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const filtersInvalid = Boolean(from && to && from > to);

  useEffect(() => {
    setOffset(0);
  }, [action, entityType, from, to, limit]);

  useEffect(() => {
    if (filtersInvalid) return;
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    api
      .get<AuditResponse>(
        `/audit${toQuery({
          action: action || undefined,
          entity_type: entityType || undefined,
          from: from || undefined,
          to: to || undefined,
          limit,
          offset,
        })}`,
        controller.signal,
      )
      .then((payload) => {
        setData(payload);
        if (payload.actions.length > 0) setActions(payload.actions);
      })
      .catch((err) => {
        if ((err as Error).name === 'AbortError') return;
        setError(err instanceof ApiError ? err.message : 'Unable to load the audit trail.');
      })
      .finally(() => setLoading(false));
    return () => controller.abort();
  }, [action, entityType, from, to, limit, offset, filtersInvalid, reloadKey]);

  const resetFilters = useCallback(() => {
    setAction('');
    setEntityType('');
    setFrom('');
    setTo('');
  }, []);

  const hasFilters = Boolean(action || entityType || from || to);
  const logs = data?.logs ?? [];
  const total = data?.total ?? 0;
  const start = total === 0 ? 0 : offset + 1;
  const end = Math.min(total, offset + logs.length);
  const canPrev = offset > 0;
  const canNext = offset + limit < total;

  return (
    <>
      <PageHeader
        eyebrow="Accountability"
        title="Audit trail"
        description={
          <>
            Every sign-in, payment, approval and configuration change is recorded. Entries capture who did what, when (IST) and
            from which address — without storing personal contact details.
          </>
        }
        actions={
          <button type="button" className="btn btn--secondary" onClick={() => setReloadKey((k) => k + 1)} disabled={loading}>
            <RefreshCw size={15} className={loading ? 'spin' : undefined} /> Refresh
          </button>
        }
      />

      <section className="card card--flush">
        <div className="toolbar toolbar--wrap toolbar--padded">
          <div className="filters-inline">
            <label className="field field--inline field--compact">
              <span className="field__label">Action</span>
              <select
                className="input"
                value={action}
                onChange={(event) => setAction(event.target.value)}
                aria-label="Filter by action"
              >
                <option value="">All actions</option>
                {actions.map((item) => (
                  <option key={item} value={item}>
                    {actionLabel(item)}
                  </option>
                ))}
              </select>
            </label>
            <label className="field field--inline field--compact">
              <span className="field__label">Entity</span>
              <select
                className="input"
                value={entityType}
                onChange={(event) => setEntityType(event.target.value)}
                aria-label="Filter by entity type"
              >
                <option value="">All entities</option>
                {ENTITY_TYPES.map((item) => (
                  <option key={item} value={item}>
                    {titleCase(item)}
                  </option>
                ))}
              </select>
            </label>
            <label className="field field--inline field--compact">
              <span className="field__label">From</span>
              <input className="input" type="date" value={from} max={to || undefined} onChange={(event) => setFrom(event.target.value)} />
            </label>
            <label className="field field--inline field--compact">
              <span className="field__label">To</span>
              <input className="input" type="date" value={to} min={from || undefined} onChange={(event) => setTo(event.target.value)} />
            </label>
            {hasFilters ? (
              <button type="button" className="btn btn--ghost btn--sm" onClick={resetFilters}>
                Clear filters
              </button>
            ) : null}
          </div>
        </div>

        {filtersInvalid ? (
          <div className="card__body-padded">
            <div className="inline-alert inline-alert--error">The “From” date must be on or before the “To” date.</div>
          </div>
        ) : error ? (
          <ErrorState message={error} onRetry={() => setReloadKey((k) => k + 1)} />
        ) : loading && !data ? (
          <LoadingState label="Loading audit trail…" />
        ) : logs.length === 0 ? (
          <EmptyState
            icon={<History size={22} />}
            title="No audit entries found"
            description={hasFilters ? 'Try widening the dates or clearing one of the filters.' : 'Activity will appear here as users work in the portal.'}
            action={
              hasFilters ? (
                <button type="button" className="btn btn--secondary btn--sm" onClick={resetFilters}>
                  Clear filters
                </button>
              ) : undefined
            }
          />
        ) : (
          <>
            <div className="table-wrap">
              <table className="table table--audit">
                <thead>
                  <tr>
                    <th>When (IST)</th>
                    <th>User</th>
                    <th>Action</th>
                    <th>Entity</th>
                    <th>Summary</th>
                    <th className="actions-col">Details</th>
                  </tr>
                </thead>
                <tbody>
                  {logs.map((log) => {
                    const expanded = expandedId === log.id;
                    return (
                      <AuditRow
                        key={log.id}
                        log={log}
                        expanded={expanded}
                        onToggle={() => setExpandedId(expanded ? null : log.id)}
                      />
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="pagination">
              <span className="pagination__info">
                Showing {start}–{end} of {total} events
                {loading ? ' · refreshing…' : ''}
              </span>
              <div className="pagination__controls">
                <label className="field field--inline field--compact">
                  <span className="field__label">Rows</span>
                  <select className="input input--sm" value={limit} onChange={(event) => setLimit(Number(event.target.value))}>
                    {[25, 50, 100, 250].map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  type="button"
                  className="icon-btn icon-btn--bordered"
                  onClick={() => setOffset((current) => Math.max(0, current - limit))}
                  disabled={!canPrev || loading}
                  aria-label="Previous page"
                >
                  <ChevronLeft size={16} />
                </button>
                <button
                  type="button"
                  className="icon-btn icon-btn--bordered"
                  onClick={() => setOffset((current) => current + limit)}
                  disabled={!canNext || loading}
                  aria-label="Next page"
                >
                  <ChevronRight size={16} />
                </button>
              </div>
            </div>
          </>
        )}
      </section>

      <p className="page-footnote">
        <ShieldCheck size={13} aria-hidden="true" /> Audit entries are append-only from the application&apos;s perspective. Details are shown
        as structured data for the selected event.
      </p>
    </>
  );
}

function AuditRow({ log, expanded, onToggle }: { log: AuditLog; expanded: boolean; onToggle: () => void }) {
  return (
    <>
      <tr className={expanded ? 'row--expanded' : undefined}>
        <td className="nowrap">{formatDateTimeIST(log.created_at)}</td>
        <td>
          <strong>{log.full_name ?? log.username ?? 'System'}</strong>
          <div className="cell-sub">{log.username ? `@${log.username}` : 'system event'}</div>
        </td>
        <td>
          <Pill tone={actionTone(log.action)}>{actionLabel(log.action)}</Pill>
        </td>
        <td>
          {log.entity_type ? (
            <>
              <span className="entity-chip">{titleCase(log.entity_type)}</span>
              {log.entity_id ? <span className="cell-sub"> #{log.entity_id}</span> : null}
            </>
          ) : (
            '—'
          )}
        </td>
        <td>{log.summary ?? '—'}</td>
        <td className="actions-col">
          <button
            type="button"
            className="btn btn--ghost btn--sm"
            onClick={onToggle}
            aria-expanded={expanded}
            title={expanded ? 'Hide details' : 'Show details'}
          >
            {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />} {expanded ? 'Hide' : 'View'}
          </button>
        </td>
      </tr>
      {expanded ? (
        <tr className="audit-details">
          <td colSpan={6}>
            <div className="audit-details__grid">
              <div>
                <p className="audit-details__label">Event details</p>
                <pre>{prettyJson(log.details)}</pre>
              </div>
              <dl className="audit-details__meta">
                <div>
                  <dt>Event ID</dt>
                  <dd>#{log.id}</dd>
                </div>
                <div>
                  <dt>Action code</dt>
                  <dd className="mono">{log.action}</dd>
                </div>
                <div>
                  <dt>IP address</dt>
                  <dd className="mono">{log.ip_address ?? '—'}</dd>
                </div>
                <div>
                  <dt>Recorded at</dt>
                  <dd>{log.created_at}</dd>
                </div>
                <div>
                  <dt>User agent</dt>
                  <dd className="audit-details__ua">{log.user_agent ?? '—'}</dd>
                </div>
              </dl>
            </div>
          </td>
        </tr>
      ) : null}
    </>
  );
}
