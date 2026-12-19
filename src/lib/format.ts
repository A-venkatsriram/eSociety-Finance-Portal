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

export function formatINR(paise: number, options: { decimals?: boolean } = {}): string {
  const negative = paise < 0;
  const abs = Math.abs(Math.round(paise));
  const showDecimals = options.decimals ?? abs % 100 !== 0;
  const formatted = new Intl.NumberFormat('en-IN', {
    minimumFractionDigits: showDecimals ? 2 : 0,
    maximumFractionDigits: 2,
  }).format(abs / 100);
  return `${negative ? '−' : ''}₹${formatted}`;
}

/** Compact Indian-style figure for headline cards, e.g. ₹32.5L, ₹1.23Cr. */
export function formatCompactINR(paise: number): string {
  const negative = paise < 0;
  const rupees = Math.abs(paise) / 100;
  let body: string;
  if (rupees >= 1_00_00_000) body = `₹${(rupees / 1_00_00_000).toFixed(2)}Cr`;
  else if (rupees >= 1_00_000) body = `₹${(rupees / 1_00_000).toFixed(1)}L`;
  else if (rupees >= 1_000) body = `₹${(rupees / 1_000).toFixed(1)}K`;
  else body = `₹${rupees.toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
  return negative ? `−${body}` : body;
}

export function parseRupeesToPaise(value: string): number | null {
  const cleaned = value.replace(/[₹,\s]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  const number = Number(cleaned);
  if (!Number.isFinite(number)) return null;
  return Math.round(number * 100);
}

export function paiseToRupeeInput(paise: number): string {
  const rupees = paise / 100;
  return paise % 100 === 0 ? String(Math.round(rupees)) : rupees.toFixed(2);
}

export function formatRupeeInput(value: string): string {
  const cleaned = value.replace(/[^\d.]/g, '');
  const [whole, ...rest] = cleaned.split('.');
  const decimals = rest.join('').slice(0, 2);
  const grouped = whole.replace(/^0+(?=\d)/, '').replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return rest.length > 0 ? `${grouped || '0'}.${decimals}` : grouped;
}

function parseDateOnly(date: string): [number, number, number] | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function formatDate(date: string | null | undefined): string {
  if (!date) return '—';
  const parsed = parseDateOnly(date.slice(0, 10));
  if (!parsed) return date;
  const [y, m, d] = parsed;
  return `${d} ${MONTHS_SHORT[m - 1]} ${y}`;
}

export function formatDateShort(date: string | null | undefined): string {
  if (!date) return '—';
  const parsed = parseDateOnly(date.slice(0, 10));
  if (!parsed) return date;
  const [, m, d] = parsed;
  return `${d} ${MONTHS_SHORT[m - 1]}`;
}

export function formatWeekdayLong(date: string): string {
  const parsed = parseDateOnly(date);
  if (!parsed) return date;
  const [y, m, d] = parsed;
  const weekday = new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-IN', { weekday: 'long', timeZone: 'UTC' });
  return `${weekday}, ${d} ${MONTHS_LONG[m - 1]} ${y}`;
}

export function formatDateTimeIST(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(date);
}

export function formatTimeIST(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(date);
}

export function periodLabel(period: string): string {
  const [y, m] = period.split('-').map(Number);
  return `${MONTHS_SHORT[(m || 1) - 1]} ${y}`;
}

export function periodLongLabel(period: string): string {
  const [y, m] = period.split('-').map(Number);
  return `${MONTHS_LONG[(m || 1) - 1]} ${y}`;
}

export function todayIST(): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

export function currentPeriodIST(): string {
  return todayIST().slice(0, 7);
}

export function addMonthsToPeriod(period: string, delta: number): string {
  const [y, m] = period.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function recentPeriods(count: number, endPeriod = currentPeriodIST()): string[] {
  const out: string[] = [];
  for (let i = 0; i < count; i += 1) out.push(addMonthsToPeriod(endPeriod, -i));
  return out;
}

export interface FinancialYearInfo {
  startYear: number;
  label: string;
  startDate: string;
  endDate: string;
}

export function financialYearForDate(date: string): FinancialYearInfo {
  const [year, month] = date.split('-').map(Number);
  const startYear = month >= 4 ? year : year - 1;
  return {
    startYear,
    label: `${startYear}-${String((startYear + 1) % 100).padStart(2, '0')}`,
    startDate: `${startYear}-04-01`,
    endDate: `${startYear + 1}-03-31`,
  };
}

export function shiftYears(date: string, years: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const targetYear = y + years;
  const lastDay = new Date(Date.UTC(targetYear, m, 0)).getUTCDate();
  return `${targetYear}-${String(m).padStart(2, '0')}-${String(Math.min(d, lastDay)).padStart(2, '0')}`;
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function roleLabel(role: string): string {
  if (role === 'ADMIN') return 'Administrator';
  if (role === 'MAKER') return 'Maker';
  if (role === 'CHECKER') return 'Checker';
  return role;
}

export function pluralize(count: number, singular: string, plural?: string): string {
  return `${count} ${count === 1 ? singular : (plural ?? `${singular}s`)}`;
}

export function titleCase(value: string): string {
  return value
    .toLowerCase()
    .split(/[\s_]+/)
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join(' ');
}

export function csvEscape(value: string | number | null | undefined): string {
  const text = value === null || value === undefined ? '' : String(value);
  if (/[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

export function downloadCsv(filename: string, rows: Array<Array<string | number | null | undefined>>): void {
  const content = `\uFEFF${rows.map((row) => row.map(csvEscape).join(',')).join('\r\n')}`;
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function greetingForIST(): string {
  const hour = Number(
    new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', hour12: false }).format(new Date()),
  );
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
}
