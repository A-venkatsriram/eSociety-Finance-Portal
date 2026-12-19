import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  KeyRound,
  Pencil,
  Plus,
  ShieldCheck,
  UserCheck,
  UserPlus,
  UserX,
  UsersRound,
} from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { formatDateTimeIST, initials, roleLabel } from '../lib/format';
import type { Role, User } from '../types';
import { useAuth } from '../state/AuthContext';
import { useToast } from '../components/Toast';
import { Modal } from '../components/Modal';
import { EmptyState, ErrorState, LoadingState, PageHeader, Pill, type PillTone } from '../components/ui';

const ROLE_META: Record<Role, { tone: PillTone; blurb: string }> = {
  ADMIN: { tone: 'violet', blurb: 'Full access: users, budget, settings and all operations' },
  MAKER: { tone: 'blue', blurb: 'Records maintenance, onboards families, submits activities and payment requests' },
  CHECKER: { tone: 'teal', blurb: 'Approves or rejects activities and payment requests; views the audit trail' },
};

const PASSWORD_HINT = 'At least 8 characters with uppercase, lowercase, a number and a special character.';

interface CreateForm {
  username: string;
  full_name: string;
  email: string;
  role: Role;
  password: string;
}

const EMPTY_CREATE: CreateForm = { username: '', full_name: '', email: '', role: 'MAKER', password: '' };

export function UsersPage() {
  const { user: actor } = useAuth();
  const toast = useToast();
  const [users, setUsers] = useState<User[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [createForm, setCreateForm] = useState<CreateForm>(EMPTY_CREATE);
  const [createError, setCreateError] = useState<string | null>(null);
  const [createBusy, setCreateBusy] = useState(false);

  const [editTarget, setEditTarget] = useState<User | null>(null);
  const [editForm, setEditForm] = useState<{ full_name: string; email: string; role: Role }>({ full_name: '', email: '', role: 'MAKER' });
  const [editError, setEditError] = useState<string | null>(null);
  const [editBusy, setEditBusy] = useState(false);

  const [resetTarget, setResetTarget] = useState<User | null>(null);
  const [resetPassword, setResetPassword] = useState('');
  const [resetConfirm, setResetConfirm] = useState('');
  const [resetError, setResetError] = useState<string | null>(null);
  const [resetBusy, setResetBusy] = useState(false);

  const [statusTarget, setStatusTarget] = useState<User | null>(null);
  const [statusBusy, setStatusBusy] = useState(false);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError(null);
    try {
      const payload = await api.get<{ users: User[] }>('/users', signal);
      setUsers(payload.users);
    } catch (err) {
      if ((err as Error).name === 'AbortError') return;
      setError(err instanceof ApiError ? err.message : 'Unable to load user accounts.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    document.title = 'User Accounts · eSociety';
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const openEdit = (target: User) => {
    setEditTarget(target);
    setEditForm({ full_name: target.full_name, email: target.email, role: target.role });
    setEditError(null);
  };

  const submitCreate = async (event: FormEvent) => {
    event.preventDefault();
    setCreateError(null);
    setCreateBusy(true);
    try {
      const result = await api.post<{ user: User; message: string }>('/users', {
        username: createForm.username.trim(),
        full_name: createForm.full_name.trim(),
        email: createForm.email.trim(),
        role: createForm.role,
        password: createForm.password,
      });
      toast.success(result.message);
      setCreateOpen(false);
      setCreateForm(EMPTY_CREATE);
      await load();
    } catch (err) {
      setCreateError(err instanceof ApiError ? err.message : 'Unable to create the account.');
    } finally {
      setCreateBusy(false);
    }
  };

  const submitEdit = async (event: FormEvent) => {
    event.preventDefault();
    if (!editTarget) return;
    setEditError(null);
    setEditBusy(true);
    try {
      const result = await api.patch<{ user: User; message: string }>(`/users/${editTarget.id}`, {
        full_name: editForm.full_name.trim(),
        email: editForm.email.trim(),
        role: editForm.role,
      });
      toast.success(result.message);
      setEditTarget(null);
      await load();
    } catch (err) {
      setEditError(err instanceof ApiError ? err.message : 'Unable to update the account.');
    } finally {
      setEditBusy(false);
    }
  };

  const submitReset = async (event: FormEvent) => {
    event.preventDefault();
    if (!resetTarget) return;
    setResetError(null);
    if (resetPassword !== resetConfirm) {
      setResetError('The new password and confirmation do not match.');
      return;
    }
    setResetBusy(true);
    try {
      const result = await api.patch<{ user: User; message: string }>(`/users/${resetTarget.id}`, {
        password: resetPassword,
      });
      toast.success(`${result.user.full_name}'s password was reset. Their existing sessions are now invalid.`);
      setResetTarget(null);
      await load();
    } catch (err) {
      setResetError(err instanceof ApiError ? err.message : 'Unable to reset the password.');
    } finally {
      setResetBusy(false);
    }
  };

  const confirmStatus = async () => {
    if (!statusTarget) return;
    setStatusBusy(true);
    try {
      const result = await api.patch<{ user: User; message: string }>(`/users/${statusTarget.id}`, {
        is_active: !statusTarget.is_active,
      });
      toast.success(
        result.user.is_active
          ? `${result.user.full_name} can sign in again.`
          : `${result.user.full_name} was deactivated and signed out.`,
      );
      setStatusTarget(null);
      await load();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Unable to update the account status.');
    } finally {
      setStatusBusy(false);
    }
  };

  const list = users ?? [];
  const activeCount = list.filter((u) => u.is_active).length;

  return (
    <>
      <PageHeader
        eyebrow="Administration"
        title="User accounts"
        description="Create accounts for committee members and assign a role. Roles keep duties separate: makers submit, checkers approve, administrators manage."
        actions={
          <button
            type="button"
            className="btn btn--primary"
            onClick={() => {
              setCreateForm(EMPTY_CREATE);
              setCreateError(null);
              setCreateOpen(true);
            }}
          >
            <UserPlus size={16} /> Add user
          </button>
        }
      />

      {loading && !users ? (
        <LoadingState label="Loading user accounts…" />
      ) : error && !users ? (
        <ErrorState message={error} onRetry={() => void load()} />
      ) : (
        <>
          <section className="summary-strip">
            <div className="summary-tile">
              <span>Total accounts</span>
              <strong>{list.length}</strong>
            </div>
            <div className="summary-tile">
              <span>Active</span>
              <strong>{activeCount}</strong>
            </div>
            {(['ADMIN', 'MAKER', 'CHECKER'] as const).map((role) => (
              <div className="summary-tile" key={role}>
                <span>{roleLabel(role)}s</span>
                <strong>{list.filter((u) => u.role === role).length}</strong>
              </div>
            ))}
          </section>

          <section className="card">
            {list.length === 0 ? (
              <EmptyState icon={<UsersRound size={22} />} title="No user accounts yet" description="Add the first committee member account." />
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>User</th>
                      <th>Email</th>
                      <th>Role &amp; responsibilities</th>
                      <th>Status</th>
                      <th>Last sign-in</th>
                      <th className="actions-col">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {list.map((account) => {
                      const isSelf = account.id === actor?.id;
                      const meta = ROLE_META[account.role];
                      return (
                        <tr key={account.id}>
                          <td>
                            <div className="user-cell">
                              <span className="avatar avatar--sm" aria-hidden="true">
                                {initials(account.full_name)}
                              </span>
                              <div>
                                <strong>
                                  {account.full_name} {isSelf ? <span className="you-tag">You</span> : null}
                                </strong>
                                <div className="cell-sub mono">@{account.username}</div>
                              </div>
                            </div>
                          </td>
                          <td>{account.email}</td>
                          <td>
                            <div className="cell-stack">
                              <span>
                                <Pill tone={meta.tone}>{roleLabel(account.role)}</Pill>
                              </span>
                              <span className="cell-sub cell-wrap">{meta.blurb}</span>
                            </div>
                          </td>
                          <td>
                            <Pill tone={account.is_active ? 'green' : 'grey'} dot>
                              {account.is_active ? 'Active' : 'Deactivated'}
                            </Pill>
                          </td>
                          <td>{account.last_login_at ? formatDateTimeIST(account.last_login_at) : 'Never'}</td>
                          <td className="actions-col">
                            <div className="row-actions">
                              <button type="button" className="btn btn--ghost btn--sm" onClick={() => openEdit(account)}>
                                <Pencil size={14} /> Edit
                              </button>
                              <button
                                type="button"
                                className="btn btn--ghost btn--sm"
                                onClick={() => {
                                  setResetTarget(account);
                                  setResetPassword('');
                                  setResetConfirm('');
                                  setResetError(null);
                                }}
                              >
                                <KeyRound size={14} /> Reset password
                              </button>
                              <button
                                type="button"
                                className={`btn btn--sm ${account.is_active ? 'btn--ghost-danger' : 'btn--ghost'}`}
                                onClick={() => setStatusTarget(account)}
                                disabled={isSelf}
                                title={isSelf ? 'You cannot deactivate your own account' : undefined}
                              >
                                {account.is_active ? <UserX size={14} /> : <UserCheck size={14} />}
                                {account.is_active ? 'Deactivate' : 'Activate'}
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            <p className="table-foot">
              Deactivating an account revokes its active sessions immediately. Password resets also sign the user out everywhere.
              The audit trail records who changed what.
            </p>
          </section>
        </>
      )}

      {/* Add user */}
      <Modal
        open={createOpen}
        title="Add user account"
        subtitle="Choose the role carefully — each role has different permissions."
        onClose={() => !createBusy && setCreateOpen(false)}
        size="md"
        footer={
          <>
            <button type="button" className="btn btn--secondary" onClick={() => setCreateOpen(false)} disabled={createBusy}>
              Cancel
            </button>
            <button type="submit" form="create-user-form" className="btn btn--primary" disabled={createBusy}>
              {createBusy ? 'Creating…' : 'Create account'}
            </button>
          </>
        }
      >
        <form id="create-user-form" className="form-grid" onSubmit={(event) => void submitCreate(event)}>
          {createError ? (
            <div className="inline-alert inline-alert--error form-grid__full" role="alert">
              {createError}
            </div>
          ) : null}
          <label className="field">
            <span className="field__label">Username</span>
            <input
              className="input"
              value={createForm.username}
              onChange={(event) => setCreateForm({ ...createForm, username: event.target.value })}
              placeholder="e.g. treasurer"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={32}
              required
            />
            <span className="field__hint">Letters, numbers, dots, underscores or hyphens (3–32 characters).</span>
          </label>
          <label className="field">
            <span className="field__label">Role</span>
            <select
              className="input"
              value={createForm.role}
              onChange={(event) => setCreateForm({ ...createForm, role: event.target.value as Role })}
            >
              {(['ADMIN', 'MAKER', 'CHECKER'] as const).map((role) => (
                <option key={role} value={role}>
                  {roleLabel(role)}
                </option>
              ))}
            </select>
            <span className="field__hint">{ROLE_META[createForm.role].blurb}.</span>
          </label>
          <label className="field">
            <span className="field__label">Full name</span>
            <input
              className="input"
              value={createForm.full_name}
              onChange={(event) => setCreateForm({ ...createForm, full_name: event.target.value })}
              placeholder="e.g. Meera Krishnan"
              maxLength={100}
              required
            />
          </label>
          <label className="field">
            <span className="field__label">Email address</span>
            <input
              className="input"
              type="email"
              value={createForm.email}
              onChange={(event) => setCreateForm({ ...createForm, email: event.target.value })}
              placeholder="name@greenmeadows.in"
              autoComplete="off"
              required
            />
            <span className="field__hint">Stored encrypted at rest.</span>
          </label>
          <label className="field form-grid__full">
            <span className="field__label">Temporary password</span>
            <input
              className="input"
              type="password"
              value={createForm.password}
              onChange={(event) => setCreateForm({ ...createForm, password: event.target.value })}
              autoComplete="new-password"
              minLength={8}
              required
            />
            <span className="field__hint">{PASSWORD_HINT} Share it securely and ask them to change it after first sign-in.</span>
          </label>
        </form>
      </Modal>

      {/* Edit user */}
      <Modal
        open={editTarget !== null}
        title={`Edit ${editTarget?.full_name ?? 'user'}`}
        subtitle={editTarget ? `@${editTarget.username}` : undefined}
        onClose={() => !editBusy && setEditTarget(null)}
        size="md"
        footer={
          <>
            <button type="button" className="btn btn--secondary" onClick={() => setEditTarget(null)} disabled={editBusy}>
              Cancel
            </button>
            <button type="submit" form="edit-user-form" className="btn btn--primary" disabled={editBusy}>
              {editBusy ? 'Saving…' : 'Save changes'}
            </button>
          </>
        }
      >
        {editTarget ? (
          <form id="edit-user-form" className="form-grid" onSubmit={(event) => void submitEdit(event)}>
            {editError ? (
              <div className="inline-alert inline-alert--error form-grid__full" role="alert">
                {editError}
              </div>
            ) : null}
            <label className="field">
              <span className="field__label">Full name</span>
              <input
                className="input"
                value={editForm.full_name}
                onChange={(event) => setEditForm({ ...editForm, full_name: event.target.value })}
                maxLength={100}
                required
              />
            </label>
            <label className="field">
              <span className="field__label">Role</span>
              <select
                className="input"
                value={editForm.role}
                onChange={(event) => setEditForm({ ...editForm, role: event.target.value as Role })}
                disabled={editTarget.id === actor?.id}
              >
                {(['ADMIN', 'MAKER', 'CHECKER'] as const).map((role) => (
                  <option key={role} value={role}>
                    {roleLabel(role)}
                  </option>
                ))}
              </select>
              <span className="field__hint">
                {editTarget.id === actor?.id
                  ? 'You cannot change your own role. Ask another administrator.'
                  : ROLE_META[editForm.role].blurb + '.'}
              </span>
            </label>
            <label className="field form-grid__full">
              <span className="field__label">Email address</span>
              <input
                className="input"
                type="email"
                value={editForm.email}
                onChange={(event) => setEditForm({ ...editForm, email: event.target.value })}
                autoComplete="off"
                required
              />
            </label>
            <p className="modal-text modal-text--muted form-grid__full">
              <ShieldCheck size={14} aria-hidden="true" /> To change a password, use “Reset password” from the accounts list. Every change is
              written to the audit trail.
            </p>
          </form>
        ) : null}
      </Modal>

      {/* Reset password */}
      <Modal
        open={resetTarget !== null}
        title={`Reset password · ${resetTarget?.full_name ?? ''}`}
        subtitle={resetTarget ? `@${resetTarget.username} will be signed out of all sessions.` : undefined}
        onClose={() => !resetBusy && setResetTarget(null)}
        size="sm"
        footer={
          <>
            <button type="button" className="btn btn--secondary" onClick={() => setResetTarget(null)} disabled={resetBusy}>
              Cancel
            </button>
            <button type="submit" form="reset-password-form" className="btn btn--primary" disabled={resetBusy}>
              {resetBusy ? 'Resetting…' : 'Reset password'}
            </button>
          </>
        }
      >
        <form id="reset-password-form" className="form-stack" onSubmit={(event) => void submitReset(event)}>
          {resetError ? (
            <div className="inline-alert inline-alert--error" role="alert">
              {resetError}
            </div>
          ) : null}
          <label className="field">
            <span className="field__label">New password</span>
            <input
              className="input"
              type="password"
              value={resetPassword}
              onChange={(event) => setResetPassword(event.target.value)}
              autoComplete="new-password"
              minLength={8}
              required
            />
            <span className="field__hint">{PASSWORD_HINT}</span>
          </label>
          <label className="field">
            <span className="field__label">Confirm new password</span>
            <input
              className="input"
              type="password"
              value={resetConfirm}
              onChange={(event) => setResetConfirm(event.target.value)}
              autoComplete="new-password"
              minLength={8}
              required
            />
          </label>
        </form>
      </Modal>

      {/* Status confirm */}
      <Modal
        open={statusTarget !== null}
        title={statusTarget?.is_active ? `Deactivate ${statusTarget?.full_name}?` : `Activate ${statusTarget?.full_name}?`}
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
              onClick={() => void confirmStatus()}
              disabled={statusBusy}
            >
              {statusBusy ? 'Updating…' : statusTarget?.is_active ? 'Deactivate & sign out' : 'Activate account'}
            </button>
          </>
        }
      >
        {statusTarget?.is_active ? (
          <p className="modal-text">
            <strong>{statusTarget.full_name}</strong> (@{statusTarget.username}) will no longer be able to sign in, and any active session
            tokens are revoked immediately. Their past actions stay in the audit trail.
          </p>
        ) : (
          <p className="modal-text">
            <strong>{statusTarget?.full_name}</strong> (@{statusTarget?.username}) will be able to sign in again with their existing password.
            If the password may have been shared, reset it first.
          </p>
        )}
      </Modal>
    </>
  );
}
