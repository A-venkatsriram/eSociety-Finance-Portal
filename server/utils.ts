import type { NextFunction, Request, Response } from 'express';
import type { z } from 'zod';
import { IST_TIMEZONE } from './config.js';

export class HttpError extends Error {
  status: number;
  code: string;
  details?: unknown;

  constructor(status: number, message: string, code = 'ERROR', details?: unknown) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>,
): (req: Request, res: Response, next: NextFunction) => void {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

export function parseWith<T>(schema: z.ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw new HttpError(
      400,
      'Please check the submitted details and try again.',
      'VALIDATION_ERROR',
      result.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    );
  }
  return result.data;
}

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;
const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export function isValidDateOnly(value: string): boolean {
  if (!DATE_ONLY_RE.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function isValidPeriod(value: string): boolean {
  return PERIOD_RE.test(value);
}

/** Today's date in the society's operating timezone (IST), as YYYY-MM-DD. */
export function istDate(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: IST_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

function toUtcMs(dateOnly: string): number {
  const [y, m, d] = dateOnly.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

function fromUtcMs(ms: number): string {
  const dt = new Date(ms);
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDays(dateOnly: string, days: number): string {
  return fromUtcMs(toUtcMs(dateOnly) + days * 86_400_000);
}

/** Whole days between two YYYY-MM-DD dates (b - a). */
export function diffDays(a: string, b: string): number {
  return Math.round((toUtcMs(b) - toUtcMs(a)) / 86_400_000);
}

/** Shift a date by whole years, clamping 29 Feb to 28 Feb. */
export function shiftYears(dateOnly: string, years: number): string {
  const [y, m, d] = dateOnly.split('-').map(Number);
  const targetYear = y + years;
  const lastDay = new Date(Date.UTC(targetYear, m, 0)).getUTCDate();
  return `${targetYear}-${String(m).padStart(2, '0')}-${String(Math.min(d, lastDay)).padStart(2, '0')}`;
}

export function periodOf(dateOnly: string): string {
  return dateOnly.slice(0, 7);
}

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_LONG = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

export function monthLabel(period: string): string {
  const [y, m] = period.split('-').map(Number);
  return `${MONTHS_SHORT[m - 1]} ${y}`;
}

export function monthLongLabel(period: string): string {
  const [y, m] = period.split('-').map(Number);
  return `${MONTHS_LONG[m - 1]} ${y}`;
}

export function formatDateLong(dateOnly: string): string {
  if (!isValidDateOnly(dateOnly)) return dateOnly;
  const [y, m, d] = dateOnly.split('-').map(Number);
  return `${d} ${MONTHS_SHORT[m - 1]} ${y}`;
}

export function addMonthsToPeriod(period: string, delta: number): string {
  const [y, m] = period.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function daysInPeriod(period: string): number {
  const [y, m] = period.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export function periodDueDate(period: string, dueDay: number): string {
  const day = Math.min(Math.max(1, dueDay), daysInPeriod(period));
  return `${period}-${String(day).padStart(2, '0')}`;
}

export function periodStartDate(period: string): string {
  return `${period}-01`;
}

export function periodEndDate(period: string): string {
  return `${period}-${String(daysInPeriod(period)).padStart(2, '0')}`;
}

export function daysBetweenPeriods(from: string, to: string): string[] {
  const out: string[] = [];
  let cursor = from;
  let guard = 0;
  while (cursor <= to && guard < 1200) {
    out.push(cursor);
    cursor = addMonthsToPeriod(cursor, 1);
    guard += 1;
  }
  return out;
}

export interface FinancialYear {
  startYear: number;
  label: string;
  startDate: string;
  endDate: string;
}

export function financialYearForDate(dateOnly: string): FinancialYear {
  const [year, month] = dateOnly.split('-').map(Number);
  const startYear = month >= 4 ? year : year - 1;
  return {
    startYear,
    label: `${startYear}-${String((startYear + 1) % 100).padStart(2, '0')}`,
    startDate: `${startYear}-04-01`,
    endDate: `${startYear + 1}-03-31`,
  };
}

export function parseFinancialYear(label: string): FinancialYear {
  const match = /^(\d{4})-(\d{2})$/.exec(label);
  if (!match) throw new HttpError(400, 'Financial year must look like 2026-27.', 'VALIDATION_ERROR');
  const startYear = Number(match[1]);
  const endSuffix = Number(match[2]);
  if ((startYear + 1) % 100 !== endSuffix) {
    throw new HttpError(400, 'Financial year end does not match its start year.', 'VALIDATION_ERROR');
  }
  return {
    startYear,
    label,
    startDate: `${startYear}-04-01`,
    endDate: `${startYear + 1}-03-31`,
  };
}

export function formatFinancialYear(fy: FinancialYear): string {
  return `FY ${fy.label}`;
}

/** First billing period for a family joining today: next month if this month's due date has passed. */
export function firstBillingPeriod(today: string, dueDay: number): string {
  const current = periodOf(today);
  const day = Number(today.slice(8, 10));
  return day > dueDay ? addMonthsToPeriod(current, 1) : current;
}

export function roundToHundredRupees(paise: number): number {
  return Math.ceil(paise / 10_000) * 10_000;
}

export function formatINR(paise: number): string {
  const negative = paise < 0;
  const abs = Math.abs(paise);
  const hasPaise = abs % 100 !== 0;
  const formatted = new Intl.NumberFormat('en-IN', {
    minimumFractionDigits: hasPaise ? 2 : 0,
    maximumFractionDigits: 2,
  }).format(abs / 100);
  return `${negative ? '−' : ''}₹${formatted}`;
}

export function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  if (!domain) return '***';
  const visible = local.slice(0, Math.min(2, local.length));
  return `${visible}${'*'.repeat(Math.max(2, local.length - visible.length))}@${domain}`;
}

export function pageLimit(value: unknown, fallback = 100, max = 500): number {
  const n = Number(value ?? fallback);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(1, Math.trunc(n)));
}

export function parseId(value: unknown, label = 'id'): number {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) {
    throw new HttpError(400, `Invalid ${label}.`, 'INVALID_ID');
  }
  return id;
}

export function parseJson<T>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}
