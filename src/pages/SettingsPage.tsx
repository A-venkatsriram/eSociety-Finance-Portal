import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  BadgeIndianRupee,
  Building2,
  Calculator,
  CalendarClock,
  CheckCircle2,
  Info,
  Landmark,
  PiggyBank,
  Save,
  Sparkles,
  TrendingUp,
  Wallet,
} from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { formatINR, parseRupeesToPaise, paiseToRupeeInput, periodLongLabel } from '../lib/format';
import type { BudgetSnapshot, Settings } from '../types';
import { useAuth } from '../state/AuthContext';
import { useToast } from '../components/Toast';
import { ErrorState, LoadingState, PageHeader, Pill } from '../components/ui';

interface BudgetResponse {
  budget: BudgetSnapshot;
  settings: Settings;
}

export function SettingsPage() {
  const { today } = useAuth();
  const toast = useToast();
  const currentPeriod = today.slice(0, 7);

  const [budget, setBudget] = useState<BudgetSnapshot | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [corpusInput, setCorpusInput] = useState('');
  const [cashInput, setCashInput] = useState('');
  const [plannedInput, setPlannedInput] = useState('');
  const [budgetError, setBudgetError] = useState<string | null>(null);
  const [budgetSaving, setBudgetSaving] = useState(false);

  const [rateInput, setRateInput] = useState('');
  const [rateError, setRateError] = useState<string | null>(null);
  const [rateSaving, setRateSaving] = useState(false);

  const [nameInput, setNameInput] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);
  const [nameSaving, setNameSaving] = useState(false);

  const applyLoaded = useCallback((payload: BudgetResponse) => {
    setBudget(payload.budget);
    setSettings(payload.settings);
    setCorpusInput(paiseToRupeeInput(payload.budget.corpus_funds_paise));
    setCashInput(paiseToRupeeInput(payload.budget.cash_in_hand_paise));
    setPlannedInput(paiseToRupeeInput(payload.budget.planned_annual_expenses_paise));
    setRateInput(paiseToRupeeInput(payload.budget.current_monthly_paise));
    setNameInput(payload.settings.society_name);
  }, []);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError(null);
      try {
        const payload = await api.get<BudgetResponse>('/settings/budget', signal);
        applyLoaded(payload);
      } catch (err) {
        if ((err as Error).name === 'AbortError') return;
        setError(err instanceof ApiError ? err.message : 'Unable to load settings.');
      } finally {
        setLoading(false);
      }
    },
    [applyLoaded],
  );

  useEffect(() => {
    document.title = 'Budget & Settings · eSociety';
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  // Live preview of the suggested monthly maintenance while typing.
  const preview = useMemo(() => {
    if (!budget) return null;
    const corpus = parseRupeesToPaise(corpusInput);
    const cash = parseRupeesToPaise(cashInput);
    const planned = parseRupeesToPaise(plannedInput);
    if (corpus === null || cash === null || planned === null) return null;
    const available = corpus + cash;
    const gap = Math.max(0, planned - available);
    const monthly = gap / 12;
    const active = budget.active_families;
    const rawPerFamily = active > 0 ? monthly / active : 0;
    const suggested = rawPerFamily > 0 ? Math.ceil(rawPerFamily / 10_000) * 10_000 : 0;
    return {
      corpus,
      cash,
      planned,
      available,
      gap,
      monthly: Math.round(monthly),
      rawPerFamily: Math.round(rawPerFamily),
      suggested,
    };
  }, [budget, corpusInput, cashInput, plannedInput]);

  const saveBudget = async (event: FormEvent) => {
    event.preventDefault();
    setBudgetError(null);
    const corpus = parseRupeesToPaise(corpusInput);
    const cash = parseRupeesToPaise(cashInput);
    const planned = parseRupeesToPaise(plannedInput);
    if (corpus === null || cash === null || planned === null) {
      setBudgetError('Enter valid rupee amounts for all three fields (digits with up to two decimals).');
      return;
    }
    setBudgetSaving(true);
    try {
      const result = await api.put<BudgetResponse & { message: string }>('/settings/budget', {
        corpus_funds_paise: corpus,
        cash_in_hand_paise: cash,
        planned_annual_expenses_paise: planned,
      });
      setBudget(result.budget);
      setSettings(result.settings);
      applyLoaded({ budget: result.budget, settings: result.settings });
      toast.success(result.message);
    } catch (err) {
      setBudgetError(err instanceof ApiError ? err.message : 'Unable to save the budget assumptions.');
    } finally {
      setBudgetSaving(false);
    }
  };

  const applyRate = async (event: FormEvent) => {
    event.preventDefault();
    setRateError(null);
    const rate = parseRupeesToPaise(rateInput);
    if (rate === null || rate <= 0) {
      setRateError('Enter a valid monthly maintenance amount greater than zero.');
      return;
    }
    setRateSaving(true);
    try {
      const result = await api.post<{ budget: BudgetSnapshot; settings: Settings; updated_current_dues: number; message: string }>(
        '/settings/maintenance-rate',
        { monthly_maintenance_paise: rate },
      );
      setBudget(result.budget);
      setSettings(result.settings);
      setRateInput(paiseToRupeeInput(result.settings.monthly_maintenance_paise));
      toast.success(result.message);
    } catch (err) {
      setRateError(err instanceof ApiError ? err.message : 'Unable to apply the new maintenance rate.');
    } finally {
      setRateSaving(false);
    }
  };

  const saveName = async (event: FormEvent) => {
    event.preventDefault();
    setNameError(null);
    if (nameInput.trim().length < 2) {
      setNameError('Society name must be at least 2 characters.');
      return;
    }
    setNameSaving(true);
    try {
      const result = await api.put<{ settings: Settings; message: string }>('/settings/general', {
        society_name: nameInput.trim(),
      });
      setSettings(result.settings);
      setNameInput(result.settings.society_name);
      toast.success(result.message);
    } catch (err) {
      setNameError(err instanceof ApiError ? err.message : 'Unable to update the society profile.');
    } finally {
      setNameSaving(false);
    }
  };

  if (loading && !budget) return <LoadingState label="Loading budget settings…" />;
  if (error && !budget) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!budget || !settings) return null;

  const budgetDirty =
    preview !== null &&
    (preview.corpus !== budget.corpus_funds_paise ||
      preview.cash !== budget.cash_in_hand_paise ||
      preview.planned !== budget.planned_annual_expenses_paise);

  return (
    <>
      <PageHeader
        eyebrow="Administration"
        title="Budget &amp; settings"
        description="Maintain the society's budget assumptions, calculate a data-driven maintenance rate and manage what families see."
      />

      <div className="grid grid--2-1 settings-grid">
        <section className="card">
          <header className="card__head">
            <div>
              <h2>Annual budget assumptions</h2>
              <p>Update the society&apos;s corpus, cash in hand and planned annual expenses. Nothing changes until you save.</p>
            </div>
            <Pill tone="teal">
              <Calculator size={13} aria-hidden="true" /> {budget.active_families} active families
            </Pill>
          </header>
          <form className="form-stack" onSubmit={(event) => void saveBudget(event)}>
            {budgetError ? (
              <div className="inline-alert inline-alert--error" role="alert">
                {budgetError}
              </div>
            ) : null}
            <div className="form-grid form-grid--3">
              <label className="field">
                <span className="field__label">
                  <Landmark size={14} aria-hidden="true" /> Corpus funds (₹)
                </span>
                <input
                  className="input"
                  inputMode="decimal"
                  value={corpusInput}
                  onChange={(event) => setCorpusInput(event.target.value.replace(/[^\d.]/g, ''))}
                  required
                />
                <span className="field__hint">Reserve investments held by the society</span>
              </label>
              <label className="field">
                <span className="field__label">
                  <Wallet size={14} aria-hidden="true" /> Cash in hand (₹)
                </span>
                <input
                  className="input"
                  inputMode="decimal"
                  value={cashInput}
                  onChange={(event) => setCashInput(event.target.value.replace(/[^\d.]/g, ''))}
                  required
                />
                <span className="field__hint">Bank and cash balances available</span>
              </label>
              <label className="field">
                <span className="field__label">
                  <TrendingUp size={14} aria-hidden="true" /> Planned annual expenses (₹)
                </span>
                <input
                  className="input"
                  inputMode="decimal"
                  value={plannedInput}
                  onChange={(event) => setPlannedInput(event.target.value.replace(/[^\d.]/g, ''))}
                  required
                />
                <span className="field__hint">Total budgeted spend for the year</span>
              </label>
            </div>
            <div className="form-actions">
              <button type="submit" className="btn btn--primary" disabled={budgetSaving}>
                <Save size={16} /> {budgetSaving ? 'Saving…' : 'Save budget assumptions'}
              </button>
              {budgetDirty ? (
                <button
                  type="button"
                  className="btn btn--ghost"
                  onClick={() => {
                    setCorpusInput(paiseToRupeeInput(budget.corpus_funds_paise));
                    setCashInput(paiseToRupeeInput(budget.cash_in_hand_paise));
                    setPlannedInput(paiseToRupeeInput(budget.planned_annual_expenses_paise));
                    setBudgetError(null);
                  }}
                  disabled={budgetSaving}
                >
                  Discard unsaved edits
                </button>
              ) : null}
            </div>
          </form>

          <div className="formula-box">
            <div className="formula-box__head">
              <Info size={16} aria-hidden="true" />
              <strong>How the suggested maintenance is calculated</strong>
            </div>
            <p>
              Funding gap = max(0, planned annual expenses − (corpus funds + cash in hand)).<br />
              Suggested monthly maintenance per family = funding gap ÷ 12 ÷ active families, rounded <em>up</em> to the nearest ₹100.
            </p>
          </div>
        </section>

        <aside className="card card--highlight">
          <header className="card__head">
            <div>
              <h2>Suggested monthly maintenance</h2>
              <p>{budgetDirty ? 'Live preview — save the budget assumptions to store these figures.' : 'Based on the saved budget assumptions.'}</p>
            </div>
            <span className="suggest-badge" aria-hidden="true">
              <Sparkles size={18} />
            </span>
          </header>
          <div className="suggest-value">
            <span className="suggest-value__label">Per active family, per month</span>
            <strong>{preview ? formatINR(preview.suggested) : '—'}</strong>
            {preview ? (
              <span className="suggest-value__compare">
                Current rate: {formatINR(budget.current_monthly_paise)}
                {preview.suggested === budget.current_monthly_paise ? (
                  <Pill tone="green">Matches suggestion</Pill>
                ) : preview.suggested > budget.current_monthly_paise ? (
                  <Pill tone="amber">+{formatINR(preview.suggested - budget.current_monthly_paise)} vs current</Pill>
                ) : (
                  <Pill tone="blue">−{formatINR(budget.current_monthly_paise - preview.suggested)} vs current</Pill>
                )}
              </span>
            ) : (
              <span className="suggest-value__compare">Enter valid amounts to see the calculation.</span>
            )}
          </div>

          <dl className="calc-list">
            <div>
              <dt>Corpus funds + cash in hand</dt>
              <dd>{preview ? formatINR(preview.available) : '—'}</dd>
            </div>
            <div>
              <dt>Planned annual expenses</dt>
              <dd>{preview ? formatINR(preview.planned) : '—'}</dd>
            </div>
            <div className="calc-list__strong">
              <dt>Funding gap</dt>
              <dd>{preview ? formatINR(preview.gap) : '—'}</dd>
            </div>
            <div>
              <dt>Monthly requirement (gap ÷ 12)</dt>
              <dd>{preview ? formatINR(preview.monthly) : '—'}</dd>
            </div>
            <div>
              <dt>Per family before rounding (÷ {budget.active_families} families)</dt>
              <dd>{preview ? formatINR(preview.rawPerFamily) : '—'}</dd>
            </div>
          </dl>
          <p className="calc-note">
            {preview && preview.gap === 0
              ? 'Existing corpus and cash fully cover the planned annual expenses, so no increase is suggested.'
              : 'The suggested amount is rounded up to the nearest ₹100 per family per month.'}
          </p>
        </aside>
      </div>

      <div className="grid grid--2 settings-grid">
        <section className="card">
          <header className="card__head">
            <div>
              <h2>Monthly maintenance rate</h2>
              <p>
                Currently <strong>{formatINR(settings.monthly_maintenance_paise)}</strong> per family per month.
              </p>
            </div>
            <Pill tone="green" dot>
              Active
            </Pill>
          </header>
          <form className="form-stack" onSubmit={(event) => void applyRate(event)}>
            {rateError ? (
              <div className="inline-alert inline-alert--error" role="alert">
                {rateError}
              </div>
            ) : null}
            <label className="field">
              <span className="field__label">
                <BadgeIndianRupee size={14} aria-hidden="true" /> New monthly maintenance per family (₹)
              </span>
              <div className="rate-input-row">
                <input
                  className="input"
                  inputMode="decimal"
                  value={rateInput}
                  onChange={(event) => setRateInput(event.target.value.replace(/[^\d.]/g, ''))}
                  required
                />
                <button
                  type="button"
                  className="btn btn--secondary"
                  onClick={() => setRateInput(paiseToRupeeInput(preview?.suggested ?? budget.suggested_monthly_paise))}
                  disabled={!preview || preview.suggested <= 0}
                >
                  Use suggestion {preview ? formatINR(preview.suggested) : formatINR(budget.suggested_monthly_paise)}
                </button>
              </div>
              <span className="field__hint">
                {preview && parseRupeesToPaise(rateInput) !== null && parseRupeesToPaise(rateInput) !== budget.current_monthly_paise
                  ? `This changes the rate by ${formatINR((parseRupeesToPaise(rateInput) ?? 0) - budget.current_monthly_paise)} per family per month.`
                  : 'Enter the new per-family monthly amount and apply it.'}
              </span>
            </label>
            <div className="form-actions">
              <button
                type="submit"
                className="btn btn--primary"
                disabled={rateSaving || parseRupeesToPaise(rateInput) === budget.current_monthly_paise}
              >
                <CheckCircle2 size={16} /> {rateSaving ? 'Applying…' : 'Apply new rate'}
              </button>
            </div>
          </form>
          <ul className="help-list help-list--tight">
            <li>
              <strong>Current month ({periodLongLabel(currentPeriod)}):</strong> unpaid dues with no payment recorded yet are re-rated to the new amount immediately.
            </li>
            <li>
              <strong>Already paid or part-paid dues</strong> for the current month keep their original amount.
            </li>
            <li>
              <strong>Future months</strong> are billed at the new rate when their dues are generated. Earlier months are never changed.
            </li>
          </ul>
        </section>

        <section className="card">
          <header className="card__head">
            <div>
              <h2>Society profile</h2>
              <p>The society name appears on reminder emails, receipts and reports.</p>
            </div>
            <span className="suggest-badge suggest-badge--green" aria-hidden="true">
              <Building2 size={18} />
            </span>
          </header>
          <form className="form-stack" onSubmit={(event) => void saveName(event)}>
            {nameError ? (
              <div className="inline-alert inline-alert--error" role="alert">
                {nameError}
              </div>
            ) : null}
            <label className="field">
              <span className="field__label">Society name</span>
              <input
                className="input"
                value={nameInput}
                onChange={(event) => setNameInput(event.target.value)}
                maxLength={100}
                required
              />
            </label>
            <div className="form-actions">
              <button type="submit" className="btn btn--primary" disabled={nameSaving || nameInput.trim() === settings.society_name}>
                <Save size={16} /> {nameSaving ? 'Saving…' : 'Save society name'}
              </button>
            </div>
          </form>

          <dl className="policy-list">
            <div>
              <dt>
                <PiggyBank size={15} aria-hidden="true" /> Late payment fine
              </dt>
              <dd>
                {formatINR(settings.fine_paise)} flat, applied once when a due stays unpaid after the {settings.due_day}th
              </dd>
            </div>
            <div>
              <dt>
                <CalendarClock size={15} aria-hidden="true" /> Maintenance due day
              </dt>
              <dd>
                {settings.due_day}th of every month
              </dd>
            </div>
            <div>
              <dt>
                <BellIcon /> Reminder window
              </dt>
              <dd>
                Daily from the {settings.reminder_start_day}th to the {settings.reminder_end_day}th for unpaid dues
              </dd>
            </div>
            <div>
              <dt>
                <Landmark size={15} aria-hidden="true" /> Financial year
              </dt>
              <dd>
                Starts in month {settings.financial_year_start_month} (April) and ends in March
              </dd>
            </div>
          </dl>
        </section>
      </div>
    </>
  );
}

function BellIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
      <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
    </svg>
  );
}
