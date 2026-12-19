import { useEffect, useState, type FormEvent } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import {
  BadgeIndianRupee,
  Building2,
  ClipboardCheck,
  FileBarChart2,
  History,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Menu,
  ReceiptIndianRupee,
  Settings2,
  ShieldCheck,
  UsersRound,
  WalletCards,
  X,
} from 'lucide-react';
import { useAuth } from '../state/AuthContext';
import { useToast } from './Toast';
import { Modal } from './Modal';
import { initials, roleLabel } from '../lib/format';
import { api, ApiError } from '../lib/api';
import type { Role } from '../types';

interface NavItem {
  to: string;
  label: string;
  icon: typeof LayoutDashboard;
  roles?: Role[];
  end?: boolean;
}

interface NavGroup {
  label: string;
  items: NavItem[];
}

const NAV_GROUPS: NavGroup[] = [
  {
    label: 'Overview',
    items: [{ to: '/', label: 'Dashboard', icon: LayoutDashboard, end: true }],
  },
  {
    label: 'Operations',
    items: [
      { to: '/families', label: 'Families', icon: Building2 },
      { to: '/maintenance', label: 'Maintenance', icon: ReceiptIndianRupee },
      { to: '/activities', label: 'Activities', icon: ClipboardCheck },
      { to: '/payments', label: 'Payments', icon: WalletCards },
    ],
  },
  {
    label: 'Insights',
    items: [
      { to: '/reports', label: 'Reports', icon: FileBarChart2 },
      { to: '/audit', label: 'Audit Trail', icon: History, roles: ['ADMIN', 'CHECKER'] },
    ],
  },
  {
    label: 'Administration',
    items: [
      { to: '/settings', label: 'Budget & Settings', icon: Settings2, roles: ['ADMIN'] },
      { to: '/users', label: 'User Accounts', icon: UsersRound, roles: ['ADMIN'] },
    ],
  },
];

export function Layout() {
  const { user, logout } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const location = useLocation();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);

  useEffect(() => {
    setDrawerOpen(false);
  }, [location.pathname]);

  if (!user) return null;

  const groups = NAV_GROUPS.map((group) => ({
    ...group,
    items: group.items.filter((item) => !item.roles || item.roles.includes(user.role)),
  })).filter((group) => group.items.length > 0);

  const handleLogout = async () => {
    setSigningOut(true);
    await logout();
    toast.info('You have been signed out.');
    navigate('/login', { replace: true });
  };

  const sidebar = (
    <div className="sidebar__inner">
      <div className="brand">
        <div className="brand__mark" aria-hidden="true">
          <BadgeIndianRupee size={22} />
        </div>
        <div className="brand__text">
          <span className="brand__name">eSociety</span>
          <span className="brand__tag">Finance Portal</span>
        </div>
        <button type="button" className="icon-btn sidebar__close" onClick={() => setDrawerOpen(false)} aria-label="Close menu">
          <X size={18} />
        </button>
      </div>

      <nav className="nav" aria-label="Primary">
        {groups.map((group) => (
          <div className="nav__group" key={group.label}>
            <p className="nav__label">{group.label}</p>
            {group.items.map((item) => {
              const Icon = item.icon;
              return (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.end}
                  className={({ isActive }) => `nav__item${isActive ? ' nav__item--active' : ''}`}
                >
                  <Icon size={18} aria-hidden="true" />
                  <span>{item.label}</span>
                </NavLink>
              );
            })}
          </div>
        ))}
      </nav>

      <div className="sidebar__foot">
        <div className="user-card">
          <div className="avatar" aria-hidden="true">
            {initials(user.full_name)}
          </div>
          <div className="user-card__meta">
            <strong>{user.full_name}</strong>
            <span>
              <ShieldCheck size={12} aria-hidden="true" /> {roleLabel(user.role)} · @{user.username}
            </span>
          </div>
        </div>
        <div className="sidebar__actions">
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => setPasswordOpen(true)}>
            <KeyRound size={15} /> Change password
          </button>
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => void handleLogout()} disabled={signingOut}>
            <LogOut size={15} /> Sign out
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="app-shell">
      <aside className="sidebar" aria-label="Sidebar">
        {sidebar}
      </aside>

      {drawerOpen ? (
        <div className="drawer" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && setDrawerOpen(false)}>
          <div className="drawer__panel" role="dialog" aria-modal="true" aria-label="Navigation menu">
            {sidebar}
          </div>
        </div>
      ) : null}

      <div className="app-main">
        <header className="topbar">
          <button type="button" className="icon-btn" onClick={() => setDrawerOpen(true)} aria-label="Open menu">
            <Menu size={20} />
          </button>
          <div className="topbar__brand">
            <span className="brand__mark brand__mark--sm" aria-hidden="true">
              <BadgeIndianRupee size={16} />
            </span>
            <strong>eSociety</strong>
          </div>
          <span className="topbar__role">{roleLabel(user.role)}</span>
        </header>
        <main className="page" id="main-content">
          <Outlet />
        </main>
      </div>

      <ChangePasswordModal
        open={passwordOpen}
        onClose={() => setPasswordOpen(false)}
        onChanged={() => {
          setPasswordOpen(false);
          toast.success('Password changed. Please sign in again with your new password.');
          navigate('/login', { replace: true });
        }}
      />
    </div>
  );
}

function ChangePasswordModal({
  open,
  onClose,
  onChanged,
}: {
  open: boolean;
  onClose: () => void;
  onChanged: () => void;
}) {
  const { clearSession } = useAuth();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setCurrent('');
      setNext('');
      setConfirm('');
      setError(null);
    }
  }, [open]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    if (next !== confirm) {
      setError('The new password and confirmation do not match.');
      return;
    }
    setBusy(true);
    try {
      await api.post('/auth/change-password', { current_password: current, new_password: next });
      clearSession();
      onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to change your password right now.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      title="Change password"
      subtitle="For security, all active sessions are signed out after a password change."
      onClose={onClose}
      size="sm"
      footer={
        <>
          <button type="button" className="btn btn--secondary" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" form="change-password-form" className="btn btn--primary" disabled={busy}>
            {busy ? 'Updating…' : 'Update password'}
          </button>
        </>
      }
    >
      <form id="change-password-form" className="form-stack" onSubmit={(event) => void submit(event)}>
        {error ? (
          <div className="inline-alert inline-alert--error" role="alert">
            {error}
          </div>
        ) : null}
        <label className="field">
          <span className="field__label">Current password</span>
          <input
            className="input"
            type="password"
            autoComplete="current-password"
            value={current}
            onChange={(event) => setCurrent(event.target.value)}
            required
          />
        </label>
        <label className="field">
          <span className="field__label">New password</span>
          <input
            className="input"
            type="password"
            autoComplete="new-password"
            value={next}
            onChange={(event) => setNext(event.target.value)}
            required
          />
          <span className="field__hint">At least 8 characters with uppercase, lowercase, a number and a special character.</span>
        </label>
        <label className="field">
          <span className="field__label">Confirm new password</span>
          <input
            className="input"
            type="password"
            autoComplete="new-password"
            value={confirm}
            onChange={(event) => setConfirm(event.target.value)}
            required
          />
        </label>
      </form>
    </Modal>
  );
}
