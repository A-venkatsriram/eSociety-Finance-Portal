import { useEffect, useState, type FormEvent } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  BadgeIndianRupee,
  BellRing,
  Eye,
  EyeOff,
  FileCheck2,
  Lock,
  ShieldCheck,
  UserRound,
} from 'lucide-react';
import { useAuth } from '../state/AuthContext';
import { useToast } from '../components/Toast';
import { ApiError } from '../lib/api';

const DEMO_ACCOUNTS = [
  { username: 'admin', password: 'Admin@123', label: 'Administrator', detail: 'Settings, users, budget & operations' },
  { username: 'maker', password: 'Maker@123', label: 'Maker', detail: 'Submits payment requests & records payments' },
  { username: 'checker', password: 'Checker@123', label: 'Checker', detail: 'Approves requests, activities & audits' },
];

export function LoginPage() {
  const { user, loading, login } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const location = useLocation();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const from = (location.state as { from?: string } | null)?.from ?? '/';

  useEffect(() => {
    document.title = 'Sign in · eSociety';
  }, []);

  if (!loading && user) {
    return <Navigate to={from} replace />;
  }

  const doLogin = async (userName: string, pass: string) => {
    setError(null);
    setBusy(true);
    try {
      const signedIn = await login(userName, pass);
      toast.success(`Welcome back, ${signedIn.full_name.split(' ')[0]}.`);
      navigate(from, { replace: true });
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('Unable to sign in right now. Please try again.');
      }
    } finally {
      setBusy(false);
    }
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    void doLogin(username.trim(), password);
  };

  const quickFill = (account: (typeof DEMO_ACCOUNTS)[number]) => {
    setUsername(account.username);
    setPassword(account.password);
    setError(null);
  };

  return (
    <div className="login">
      <section className="login__hero" aria-label="About eSociety">
        <div className="login__brand">
          <span className="brand__mark brand__mark--light" aria-hidden="true">
            <BadgeIndianRupee size={24} />
          </span>
          <span className="brand__name brand__name--light">eSociety</span>
        </div>

        <div className="login__hero-copy">
          <p className="eyebrow eyebrow--light">Housing society finance, simplified</p>
          <h1>
            Society finances,
            <br />
            in good order.
          </h1>
          <p className="login__lead">
            Maintenance collection, maker–checker approvals and clear reports for your committee — in one secure,
            mobile-ready portal.
          </p>

          <ul className="login__features">
            <li>
              <span className="login__feature-icon"><BellRing size={18} /></span>
              <div>
                <strong>Reminders that run themselves</strong>
                <p>Daily payment reminders from the 5th to the 10th, logged for every family.</p>
              </div>
            </li>
            <li>
              <span className="login__feature-icon"><FileCheck2 size={18} /></span>
              <div>
                <strong>Every payment checked</strong>
                <p>Makers submit invoices for checker approval — nobody approves their own work.</p>
              </div>
            </li>
            <li>
              <span className="login__feature-icon"><ShieldCheck size={18} /></span>
              <div>
                <strong>Built for accountability</strong>
                <p>Encrypted contact details, tamper-evident audit trail and role-based access.</p>
              </div>
            </li>
          </ul>
        </div>

        <div className="login__hero-foot">
          <div className="login__stat">
            <strong>5th – 10th</strong>
            <span>Reminder window each month</span>
          </div>
          <div className="login__stat">
            <strong>₹100</strong>
            <span>Flat late fine after the due date</span>
          </div>
          <div className="login__stat">
            <strong>3 roles</strong>
            <span>Admin, Maker &amp; Checker controls</span>
          </div>
        </div>
      </section>

      <section className="login__panel">
        <div className="login__form-wrap">
          <div className="login__mobile-brand">
            <span className="brand__mark" aria-hidden="true">
              <BadgeIndianRupee size={20} />
            </span>
            <span className="brand__name">eSociety</span>
          </div>

          <header className="login__head">
            <h2>Welcome back</h2>
            <p>Sign in with your society account to continue.</p>
          </header>

          <form className="login__form" onSubmit={onSubmit} noValidate={false}>
            {error ? (
              <div className="inline-alert inline-alert--error" role="alert">
                {error}
              </div>
            ) : null}

            <label className="field">
              <span className="field__label">Username</span>
              <span className="input-with-icon">
                <UserRound size={17} aria-hidden="true" />
                <input
                  className="input"
                  name="username"
                  autoComplete="username"
                  autoCapitalize="none"
                  spellCheck={false}
                  placeholder="e.g. admin"
                  value={username}
                  onChange={(event) => setUsername(event.target.value)}
                  required
                />
              </span>
            </label>

            <label className="field">
              <span className="field__label">Password</span>
              <span className="input-with-icon">
                <Lock size={17} aria-hidden="true" />
                <input
                  className="input"
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  placeholder="Enter your password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  required
                />
                <button
                  type="button"
                  className="input-with-icon__action"
                  onClick={() => setShowPassword((current) => !current)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                </button>
              </span>
            </label>

            <button type="submit" className="btn btn--primary btn--lg btn--block" disabled={busy}>
              {busy ? 'Signing in…' : 'Sign in'}
              {!busy ? <ArrowRight size={17} aria-hidden="true" /> : null}
            </button>
          </form>

          <div className="demo-box">
            <div className="demo-box__head">
              <strong>Explore with a demo account</strong>
              <span>Tap to fill credentials</span>
            </div>
            <div className="demo-box__list">
              {DEMO_ACCOUNTS.map((account) => (
                <button
                  key={account.username}
                  type="button"
                  className={`demo-card${username === account.username ? ' demo-card--active' : ''}`}
                  onClick={() => quickFill(account)}
                  disabled={busy}
                >
                  <span className="demo-card__role">{account.label}</span>
                  <span className="demo-card__creds">
                    {account.username} · {account.password}
                  </span>
                  <span className="demo-card__detail">{account.detail}</span>
                </button>
              ))}
            </div>
          </div>

          <p className="login__security">
            <ShieldCheck size={14} aria-hidden="true" /> Protected by role-based access, CSRF protection and
            encrypted personal data.
          </p>
        </div>
      </section>
    </div>
  );
}
