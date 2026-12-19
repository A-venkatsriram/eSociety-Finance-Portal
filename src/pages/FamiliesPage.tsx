import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Building2, Pencil, Plus, Search, ShieldCheck, UserCheck, UserX } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { formatDate, periodLabel, titleCase } from '../lib/format';
import type { FamiliesResponse, Family } from '../types';
import { useAuth } from '../state/AuthContext';
import { useToast } from '../components/Toast';
import { Modal } from '../components/Modal';
import { EmptyState, ErrorState, LoadingState, PageHeader, Pill } from '../components/ui';

interface FamilyForm {
  unit_no: string;
  family_name: string;
  primary_contact: string;
  email: string;
  phone: string;
  members_count: string;
  occupancy: 'OWNER' | 'TENANT';
  move_in_date: string;
}

const EMPTY_FORM: FamilyForm = {
  unit_no: '',
  family_name: '',
  primary_contact: '',
  email: '',
  phone: '',
  members_count: '3',
  occupancy: 'OWNER',
  move_in_date: '',
};

function formFromFamily(family: Family): FamilyForm {
  return {
    unit_no: family.unit_no,
    family_name: family.family_name,
    primary_contact: family.primary_contact,
    email: family.email,
    phone: family.phone,
    members_count: String(family.members_count),
    occupancy: family.occupancy,
    move_in_date: family.move_in_date ?? '',
  };
}

export function FamiliesPage() {
  const { user } = useAuth();
  const toast = useToast();
  const canManage = user?.role === 'ADMIN' || user?.role === 'MAKER';

  const [data, setData] = useState<FamiliesResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive'>('all');

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Family | null>(null);
  const [form, setForm] = useState<FamilyForm>(EMPTY_FORM);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [statusTarget, setStatusTarget] = useState<Family | null>(null);
  const [statusBusy, setStatusBusy] = useState(false);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError(null);
    try {
      const payload = await api.get<FamiliesResponse>('/families', signal);
      setData(payload);
    } catch (err) {
      if ((err as Error).name === 'AbortError') return;
      setError(err instanceof ApiError ? err.message : 'Unable to load families.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    document.title = 'Families · eSociety';
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const families = data?.families ?? [];
  const activeCount = data?.active ?? 0;

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return families.filter((family) => {
      if (statusFilter === 'active' && !family.is_active) return false;
      if (statusFilter === 'inactive' && family.is_active) return false;
      if (!q) return true;
      return [family.unit_no, family.family_name, family.primary_contact, family.email, family.phone]
        .join(' ')
        .toLowerCase()
        .includes(q);
    });
  }, [families, query, statusFilter]);

  const openAdd = () => {
    setEditing(null);
    setForm(EMPTY_FORM);
    setFormError(null);
    setFormOpen(true);
  };

  const openEdit = (family: Family) => {
    setEditing(family);
    setForm(formFromFamily(family));
    setFormError(null);
    setFormOpen(true);
  };

  const updateField = <K extends keyof FamilyForm>(key: K, value: FamilyForm[K]) => {
    setForm((current) => ({ ...current, [key]: value }));
  };

  const submitForm = async (event: FormEvent) => {
    event.preventDefault();
    setFormError(null);
    const members = Number(form.members_count);
    if (!Number.isInteger(members) || members < 1 || members > 30) {
      setFormError('Members must be a whole number between 1 and 30.');
      return;
    }
    const payload = {
      unit_no: form.unit_no.trim(),
      family_name: form.family_name.trim(),
      primary_contact: form.primary_contact.trim(),
      email: form.email.trim(),
      phone: form.phone.trim(),
      members_count: members,
      occupancy: form.occupancy,
      move_in_date: form.move_in_date || null,
    };
    setSaving(true);
    try {
      if (editing) {
        const result = await api.put<{ family: Family; message: string }>(`/families/${editing.id}`, payload);
        toast.success(result.message);
      } else {
        const result = await api.post<{ family: Family; message: string }>('/families', payload);
        toast.success(result.message);
      }
      setFormOpen(false);
      await load();
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : 'Unable to save family details.');
    } finally {
      setSaving(false);
    }
  };

  const confirmStatusChange = async () => {
    if (!statusTarget) return;
    setStatusBusy(true);
    try {
      const result = await api.patch<{ family: Family; message: string }>(`/families/${statusTarget.id}/status`, {
        is_active: !statusTarget.is_active,
      });
      toast.success(result.message);
      setStatusTarget(null);
      await load();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Unable to update family status.');
    } finally {
      setStatusBusy(false);
    }
  };

  return (
    <>
      <PageHeader
        eyebrow="Residents"
        title="Families"
        description="Onboard families, keep contact details current and manage billing status. Email and phone numbers are encrypted at rest."
        actions={
          canManage ? (
            <button type="button" className="btn btn--primary" onClick={openAdd}>
              <Plus size={16} /> Onboard family
            </button>
          ) : null
        }
      />

      {loading && !data ? (
        <LoadingState label="Loading families…" />
      ) : error && !data ? (
        <ErrorState message={error} onRetry={() => void load()} />
      ) : (
        <>
          <section className="summary-strip">
            <div className="summary-tile">
              <span>Total units</span>
              <strong>{data?.total ?? 0}</strong>
            </div>
            <div className="summary-tile">
              <span>Active</span>
              <strong>{activeCount}</strong>
            </div>
            <div className="summary-tile">
              <span>Inactive</span>
              <strong>{(data?.total ?? 0) - activeCount}</strong>
            </div>
            <div className="summary-tile summary-tile--note">
              <ShieldCheck size={17} />
              <span>Personal contact details are stored using AES-256-GCM encryption.</span>
            </div>
          </section>

          <section className="card">
            <div className="toolbar">
              <div className="search-box">
                <Search size={16} aria-hidden="true" />
                <input
                  type="search"
                  className="input"
                  placeholder="Search by unit, family, contact, email or phone"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  aria-label="Search families"
                />
              </div>
              <div className="segmented" role="group" aria-label="Filter by status">
                {(['all', 'active', 'inactive'] as const).map((option) => (
                  <button
                    key={option}
                    type="button"
                    className={statusFilter === option ? 'segmented__btn segmented__btn--active' : 'segmented__btn'}
                    onClick={() => setStatusFilter(option)}
                  >
                    {option === 'all' ? 'All' : option === 'active' ? 'Active' : 'Inactive'}
                  </button>
                ))}
              </div>
            </div>

            {filtered.length === 0 ? (
              <EmptyState
                icon={<Building2 size={22} />}
                title={families.length === 0 ? 'No families onboarded yet' : 'No families match your filters'}
                description={
                  families.length === 0
                    ? 'Onboard the first family to start raising monthly maintenance.'
                    : 'Try a different search term or status filter.'
                }
                action={
                  canManage && families.length === 0 ? (
                    <button type="button" className="btn btn--primary" onClick={openAdd}>
                      <Plus size={16} /> Onboard family
                    </button>
                  ) : undefined
                }
              />
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Unit</th>
                      <th>Family &amp; primary contact</th>
                      <th>Contact details</th>
                      <th>Household</th>
                      <th>Billing started</th>
                      <th>Status</th>
                      {canManage ? <th className="actions-col">Actions</th> : null}
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.map((family) => (
                      <tr key={family.id}>
                        <td>
                          <span className="unit-badge">{family.unit_no}</span>
                        </td>
                        <td>
                          <strong>{family.family_name}</strong>
                          <div className="cell-sub">{family.primary_contact}</div>
                        </td>
                        <td>
                          <div className="cell-stack">
                            <span>{family.email}</span>
                            <span className="cell-sub">{family.phone}</span>
                          </div>
                        </td>
                        <td>
                          <div className="cell-stack">
                            <span>{family.members_count} member{family.members_count === 1 ? '' : 's'}</span>
                            <span className="cell-sub">
                              {titleCase(family.occupancy)}
                              {family.move_in_date ? ` · since ${formatDate(family.move_in_date)}` : ''}
                            </span>
                          </div>
                        </td>
                        <td>
                          <div className="cell-stack">
                            <span>{periodLabel(family.billing_start_period)}</span>
                            <span className="cell-sub">Period {family.billing_start_period}</span>
                          </div>
                        </td>
                        <td>
                          <Pill tone={family.is_active ? 'green' : 'grey'} dot>
                            {family.is_active ? 'Active' : 'Inactive'}
                          </Pill>
                        </td>
                        {canManage ? (
                          <td className="actions-col">
                            <div className="row-actions">
                              <button type="button" className="btn btn--ghost btn--sm" onClick={() => openEdit(family)}>
                                <Pencil size={14} /> Edit
                              </button>
                              <button
                                type="button"
                                className={`btn btn--sm ${family.is_active ? 'btn--ghost-danger' : 'btn--ghost'}`}
                                onClick={() => setStatusTarget(family)}
                              >
                                {family.is_active ? <UserX size={14} /> : <UserCheck size={14} />}
                                {family.is_active ? 'Deactivate' : 'Reactivate'}
                              </button>
                            </div>
                          </td>
                        ) : null}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {filtered.length > 0 ? (
              <p className="table-foot">Showing {filtered.length} of {families.length} families</p>
            ) : null}
          </section>
        </>
      )}

      <Modal
        open={formOpen}
        title={editing ? `Edit ${editing.unit_no}` : 'Onboard a family'}
        subtitle={
          editing
            ? 'Update household and contact details. Billing start period stays unchanged.'
            : 'New families are billed from this month if onboarded on or before the 10th; otherwise from next month.'
        }
        onClose={() => !saving && setFormOpen(false)}
        size="lg"
        footer={
          <>
            <button type="button" className="btn btn--secondary" onClick={() => setFormOpen(false)} disabled={saving}>
              Cancel
            </button>
            <button type="submit" form="family-form" className="btn btn--primary" disabled={saving}>
              {saving ? 'Saving…' : editing ? 'Save changes' : 'Onboard family'}
            </button>
          </>
        }
      >
        <form id="family-form" className="form-grid" onSubmit={(event) => void submitForm(event)}>
          {formError ? (
            <div className="inline-alert inline-alert--error form-grid__full" role="alert">
              {formError}
            </div>
          ) : null}
          <label className="field">
            <span className="field__label">Unit number</span>
            <input
              className="input"
              value={form.unit_no}
              onChange={(event) => updateField('unit_no', event.target.value)}
              placeholder="e.g. D-101"
              maxLength={20}
              required
            />
          </label>
          <label className="field">
            <span className="field__label">Occupancy</span>
            <select
              className="input"
              value={form.occupancy}
              onChange={(event) => updateField('occupancy', event.target.value as 'OWNER' | 'TENANT')}
            >
              <option value="OWNER">Owner occupied</option>
              <option value="TENANT">Tenant occupied</option>
            </select>
          </label>
          <label className="field">
            <span className="field__label">Family name</span>
            <input
              className="input"
              value={form.family_name}
              onChange={(event) => updateField('family_name', event.target.value)}
              placeholder="e.g. Kapoor Family"
              maxLength={120}
              required
            />
          </label>
          <label className="field">
            <span className="field__label">Primary contact</span>
            <input
              className="input"
              value={form.primary_contact}
              onChange={(event) => updateField('primary_contact', event.target.value)}
              placeholder="Full name of the primary contact"
              maxLength={120}
              required
            />
          </label>
          <label className="field">
            <span className="field__label">Email address</span>
            <input
              className="input"
              type="email"
              value={form.email}
              onChange={(event) => updateField('email', event.target.value)}
              placeholder="name@example.com"
              autoComplete="off"
              required
            />
            <span className="field__hint">Used for payment reminders. Stored encrypted.</span>
          </label>
          <label className="field">
            <span className="field__label">Phone number</span>
            <input
              className="input"
              type="tel"
              value={form.phone}
              onChange={(event) => updateField('phone', event.target.value)}
              placeholder="+91 98765 43210"
              required
            />
            <span className="field__hint">Stored encrypted.</span>
          </label>
          <label className="field">
            <span className="field__label">Members in household</span>
            <input
              className="input"
              type="number"
              min={1}
              max={30}
              value={form.members_count}
              onChange={(event) => updateField('members_count', event.target.value)}
              required
            />
          </label>
          <label className="field">
            <span className="field__label">Move-in date (optional)</span>
            <input
              className="input"
              type="date"
              value={form.move_in_date}
              onChange={(event) => updateField('move_in_date', event.target.value)}
            />
          </label>
        </form>
      </Modal>

      <Modal
        open={statusTarget !== null}
        title={statusTarget?.is_active ? `Deactivate ${statusTarget?.unit_no}?` : `Reactivate ${statusTarget?.unit_no}?`}
        onClose={() => !statusBusy && setStatusTarget(null)}
        size="sm"
        footer={
          <>
            <button type="button" className="btn btn--secondary" onClick={() => setStatusTarget(null)} disabled={statusBusy}>
              Cancel
            </button>
            <button
              type="button"
              className={`btn ${statusTarget?.is_active ? 'btn--danger' : 'btn--primary'}`}
              onClick={() => void confirmStatusChange()}
              disabled={statusBusy}
            >
              {statusBusy ? 'Updating…' : statusTarget?.is_active ? 'Deactivate family' : 'Reactivate family'}
            </button>
          </>
        }
      >
        {statusTarget?.is_active ? (
          <p className="modal-text">
            Deactivating <strong>{statusTarget.unit_no}</strong> stops future maintenance dues for this family. Existing dues,
            payments and receipts are preserved and stay visible in reports.
          </p>
        ) : (
          <p className="modal-text">
            Reactivating <strong>{statusTarget?.unit_no}</strong> resumes billing from the next applicable cycle. Inactive
            months are never back-billed, so no arrears are created for the period the family was inactive.
          </p>
        )}
      </Modal>
    </>
  );
}
