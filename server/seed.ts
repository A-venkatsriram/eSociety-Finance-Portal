import type { AppConfig } from './config.js';
import { ensureDefaultSettings, setSetting } from './context.js';
import { DEFAULT_SETTINGS } from './constants.js';
import type { Db } from './db.js';
import { createPiiCipher, hashPassword, type Role } from './security.js';
import {
  addDays,
  addMonthsToPeriod,
  daysInPeriod,
  financialYearForDate,
  formatINR,
  istDate,
  maskEmail,
  monthLongLabel,
  periodDueDate,
  periodOf,
} from './utils.js';

export interface SeedResult {
  seeded: boolean;
  reason?: string;
  counts?: Record<string, number>;
  as_of?: string;
}

const SEED_START_PERIOD = '2020-04';
const CURRENT_FY_START_YEAR = 2026; // Demo data is anchored to FY 2026-27 (today: 18 Dec 2026).

const FY_MAINTENANCE_RATE: Record<number, number> = {
  2020: 700_000,
  2021: 750_000,
  2022: 800_000,
  2023: 880_000,
  2024: 960_000,
  2025: 1_050_000,
  2026: 1_130_000,
};

const FY_EXPENSE_FACTOR: Record<number, number> = {
  2020: 0.74,
  2021: 0.79,
  2022: 0.85,
  2023: 0.91,
  2024: 0.97,
  2025: 1.03,
  2026: 1.1,
};

interface FamilySeed {
  unit_no: string;
  family_name: string;
  primary_contact: string;
  email: string;
  members_count: number;
  occupancy: 'OWNER' | 'TENANT';
  move_in_date: string;
}

const FAMILIES: Array<[string, string, string, string, number, 'OWNER' | 'TENANT', string]> = [
  ['A-101', 'Agarwal Family', 'Rajesh Agarwal', 'rajesh.agarwal', 4, 'OWNER', '2016-06-12'],
  ['A-102', 'Iyer Family', 'Lakshmi Iyer', 'lakshmi.iyer', 3, 'OWNER', '2017-02-18'],
  ['A-103', 'Khan Family', 'Imran Khan', 'imran.khan', 5, 'OWNER', '2015-11-03'],
  ['A-104', 'Deshpande Family', 'Sunita Deshpande', 'sunita.deshpande', 2, 'OWNER', '2018-08-21'],
  ['A-105', 'Menon Family', 'Arun Menon', 'arun.menon', 4, 'TENANT', '2023-04-01'],
  ['A-106', 'Gupta Family', 'Neha Gupta', 'neha.gupta', 3, 'OWNER', '2016-09-15'],
  ['A-107', 'Reddy Family', 'Karthik Reddy', 'karthik.reddy', 4, 'OWNER', '2019-01-10'],
  ['A-108', 'Joshi Family', 'Meera Joshi', 'meera.joshi', 2, 'OWNER', '2017-07-28'],
  ['B-101', 'Bose Family', 'Sourav Bose', 'sourav.bose', 3, 'OWNER', '2015-05-22'],
  ['B-102', 'Patel Family', 'Hetal Patel', 'hetal.patel', 4, 'OWNER', '2016-12-05'],
  ['B-103', 'Kulkarni Family', 'Vikram Kulkarni', 'vikram.kulkarni', 3, 'OWNER', '2018-03-19'],
  ['B-104', 'Fernandes Family', 'Maria Fernandes', 'maria.fernandes', 2, 'OWNER', '2019-06-08'],
  ['B-105', 'Sharma Family', 'Deepak Sharma', 'deepak.sharma', 5, 'TENANT', '2022-11-01'],
  ['B-106', 'Rao Family', 'Sneha Rao', 'sneha.rao', 3, 'OWNER', '2017-10-12'],
  ['B-107', 'Nair Family', 'Suresh Nair', 'suresh.nair', 4, 'OWNER', '2016-04-25'],
  ['B-108', 'Chopra Family', 'Kavita Chopra', 'kavita.chopra', 2, 'OWNER', '2020-01-17'],
  ['C-101', 'Verma Family', 'Amit Verma', 'amit.verma', 3, 'OWNER', '2018-09-29'],
  ['C-102', 'Pillai Family', 'Divya Pillai', 'divya.pillai', 4, 'OWNER', '2019-12-14'],
  ['C-103', 'Malhotra Family', 'Rahul Malhotra', 'rahul.malhotra', 3, 'OWNER', '2016-07-02'],
  ['C-104', 'Mehta Family', 'Pooja Mehta', 'pooja.mehta', 2, 'OWNER', '2017-03-11'],
  ['C-105', 'Singh Family', 'Harpreet Singh', 'harpreet.singh', 4, 'OWNER', '2015-08-30'],
  ['C-106', 'Banerjee Family', 'Anirban Banerjee', 'anirban.banerjee', 3, 'OWNER', '2018-05-07'],
  ['C-107', 'Sethi Family', 'Manish Sethi', 'manish.sethi', 2, 'OWNER', '2019-09-23'],
  ['C-108', 'Bhattacharya Family', 'Rituparna Bhattacharya', 'rituparna.bhattacharya', 3, 'TENANT', '2023-02-15'],
];

function familySeeds(): FamilySeed[] {
  return FAMILIES.map(([unit, family, contact, local, members, occupancy, moveIn], idx) => ({
    unit_no: unit,
    family_name: family,
    primary_contact: contact,
    email: `${local}@example.com`,
    members_count: members,
    occupancy,
    move_in_date: moveIn,
  }));
}

/** Deterministic PRNG so every seed produces the same demo ledger. */
function hash01(seed: number): number {
  let t = (seed + 0x6d2b79f5) >>> 0;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

function roundHundredPaise(paise: number): number {
  return Math.round(paise / 10_000) * 10_000;
}

function fyStartYearOf(period: string): number {
  const [year, month] = period.split('-').map(Number);
  return month >= 4 ? year : year - 1;
}

function fyMaintenanceRate(period: string): number {
  const startYear = fyStartYearOf(period);
  if (FY_MAINTENANCE_RATE[startYear]) return FY_MAINTENANCE_RATE[startYear];
  if (startYear < 2020) return 700_000;
  return 1_130_000;
}

function fyExpenseFactor(period: string): number {
  const startYear = fyStartYearOf(period);
  if (FY_EXPENSE_FACTOR[startYear]) return FY_EXPENSE_FACTOR[startYear];
  return startYear < 2020 ? 0.74 : 1.1;
}

function periodsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  let cursor = from;
  while (cursor <= to && out.length < 240) {
    out.push(cursor);
    cursor = addMonthsToPeriod(cursor, 1);
  }
  return out;
}

interface Template {
  vendor: string;
  category: string;
  basePaise: number;
  dueDay: number;
  months?: number[];
  description: string;
  currentMonthStatus?: 'PAID' | 'APPROVED' | 'PENDING_APPROVAL';
}

const RECURRING_TEMPLATES: Template[] = [
  {
    vendor: 'Sentinel Security Services',
    category: 'Security Services',
    basePaise: 8_400_000,
    dueDay: 25,
    description: 'Monthly security guard deployment — 4 guards per shift across A, B & C towers',
    currentMonthStatus: 'PENDING_APPROVAL',
  },
  {
    vendor: 'Sparsh Facility Care',
    category: 'Housekeeping',
    basePaise: 3_500_000,
    dueDay: 28,
    description: 'Monthly housekeeping and common-area cleaning contract',
    currentMonthStatus: 'PENDING_APPROVAL',
  },
  {
    vendor: 'Elevate Lifts & Maintenance',
    category: 'Repairs & Maintenance',
    basePaise: 2_000_000,
    dueDay: 15,
    description: 'Comprehensive lift AMC — 6 lifts across three towers',
    currentMonthStatus: 'PAID',
  },
  {
    vendor: 'Metro Water & Power Services',
    category: 'Utilities',
    basePaise: 2_200_000,
    dueDay: 18,
    description: 'Common-area electricity, water tanker refills and pumping charges',
    currentMonthStatus: 'APPROVED',
  },
  {
    vendor: 'GreenLeaf Landscaping',
    category: 'Landscaping',
    basePaise: 650_000,
    dueDay: 20,
    description: 'Monthly garden maintenance, lawn care and seasonal planting',
    currentMonthStatus: 'APPROVED',
  },
  {
    vendor: 'Society Office Staff Payroll',
    category: 'Staff Salaries',
    basePaise: 2_500_000,
    dueDay: 5,
    description: 'Salaries for society manager, accounts assistant and office attendant',
    currentMonthStatus: 'PAID',
  },
  {
    vendor: 'R. K. Associates, Chartered Accountants',
    category: 'Compliance & Audit',
    basePaise: 2_800_000,
    dueDay: 20,
    months: [6, 9, 12, 3],
    description: 'Quarterly book-keeping review, GST filings and statutory audit support',
    currentMonthStatus: 'PENDING_APPROVAL',
  },
  {
    vendor: 'New India Assurance',
    category: 'Insurance',
    basePaise: 5_800_000,
    dueDay: 12,
    months: [6],
    description: 'Annual society property, lift and common-area insurance premium',
  },
  {
    vendor: 'Green Meadows Events Committee',
    category: 'Community Events',
    basePaise: 1_200_000,
    dueDay: 16,
    months: [10, 11],
    description: 'Festival and community engagement expenses (reimbursement)',
  },
];

interface OneTimeProject {
  vendor: string;
  category: string;
  invoiceNo: string;
  invoiceDate: string;
  dueDate: string;
  paidDate: string;
  amountPaise: number;
  description: string;
  activityIndex?: number;
}

const ONE_TIME_PROJECTS: OneTimeProject[] = [
  {
    vendor: 'ColourCraft Painters',
    category: 'Repairs & Maintenance',
    invoiceNo: 'CC-2020-118',
    invoiceDate: '2020-09-10',
    dueDate: '2020-09-25',
    paidDate: '2020-09-22',
    amountPaise: 22_000_000,
    description: 'Lobby and staircase painting — Towers A & B',
  },
  {
    vendor: 'AquaFlow Pumps',
    category: 'Repairs & Maintenance',
    invoiceNo: 'AF-2021-073',
    invoiceDate: '2021-07-05',
    dueDate: '2021-07-20',
    paidDate: '2021-07-17',
    amountPaise: 28_000_000,
    description: 'Replacement of main borewell pump and pressure booster',
  },
  {
    vendor: 'PlaySafe Surfaces',
    category: 'Repairs & Maintenance',
    invoiceNo: 'PS-2022-201',
    invoiceDate: '2022-08-12',
    dueDate: '2022-08-26',
    paidDate: '2022-08-25',
    amountPaise: 42_000_000,
    description: "Children's park play equipment and safety surfacing",
  },
  {
    vendor: 'PowerGen Services',
    category: 'Repairs & Maintenance',
    invoiceNo: 'PG-2023-415',
    invoiceDate: '2023-09-01',
    dueDate: '2023-09-16',
    paidDate: '2023-09-18',
    amountPaise: 50_000_000,
    description: 'Diesel generator overhaul and AMF panel servicing',
  },
  {
    vendor: 'SecureVision Systems',
    category: 'Security Services',
    invoiceNo: 'SV-2024-039',
    invoiceDate: '2024-06-10',
    dueDate: '2024-06-22',
    paidDate: '2024-06-22',
    amountPaise: 38_000_000,
    description: 'Video door phone and intercom system upgrade',
  },
  {
    vendor: 'BuildCare Waterproofing',
    category: 'Repairs & Maintenance',
    invoiceNo: 'BC-2025-007',
    invoiceDate: '2025-01-10',
    dueDate: '2025-01-24',
    paidDate: '2025-01-24',
    amountPaise: 46_000_000,
    description: 'Terrace waterproofing — Tower A',
  },
  {
    vendor: 'Interior Kraft',
    category: 'Repairs & Maintenance',
    invoiceNo: 'IK-2025-311',
    invoiceDate: '2025-09-05',
    dueDate: '2025-09-22',
    paidDate: '2025-09-20',
    amountPaise: 85_000_000,
    description: 'Clubhouse renovation — flooring, false ceiling and furniture',
  },
  {
    vendor: 'FitPro Equipment',
    category: 'Other',
    invoiceNo: 'FP-2025-086',
    invoiceDate: '2025-12-02',
    dueDate: '2025-12-18',
    paidDate: '2025-12-16',
    amountPaise: 32_000_000,
    description: 'Gym equipment upgrade — treadmills and strength station',
  },
  {
    vendor: 'Schindler India',
    category: 'Repairs & Maintenance',
    invoiceNo: 'SCH-2026-0412',
    invoiceDate: '2026-09-22',
    dueDate: '2026-10-05',
    paidDate: '2026-10-01',
    amountPaise: 85_000_000,
    description: 'Final milestone payment for lift modernisation — Tower B',
    activityIndex: 0,
  },
  {
    vendor: 'SecureVision Systems',
    category: 'Security Services',
    invoiceNo: 'SV-2026-1187',
    invoiceDate: '2026-08-10',
    dueDate: '2026-08-22',
    paidDate: '2026-08-20',
    amountPaise: 32_000_000,
    description: 'CCTV upgrade — 24 perimeter and basement cameras with NVR',
    activityIndex: 1,
  },
  {
    vendor: 'Shubh Events',
    category: 'Community Events',
    invoiceNo: 'SE-2610-078',
    invoiceDate: '2026-10-28',
    dueDate: '2026-11-06',
    paidDate: '2026-11-03',
    amountPaise: 21_000_000,
    description: 'Diwali 2026 festival lighting, stage and sound',
    activityIndex: 3,
  },
  {
    vendor: 'FireSafe Auditors',
    category: 'Compliance & Audit',
    invoiceNo: 'FSA-2026-339',
    invoiceDate: '2026-11-12',
    dueDate: '2026-11-20',
    paidDate: '2026-11-18',
    amountPaise: 6_250_000,
    description: 'Advance for annual fire safety audit and extinguisher refill',
    activityIndex: 2,
  },
  {
    vendor: 'SunGrid Consulting',
    category: 'Professional Fees',
    invoiceNo: 'SG-2026-092',
    invoiceDate: '2026-11-26',
    dueDate: '2026-12-04',
    paidDate: '2026-12-02',
    amountPaise: 6_250_000,
    description: '50% advance for solar rooftop feasibility study',
    activityIndex: 8,
  },
];

interface ActivitySeed {
  title: string;
  description: string;
  category: string;
  type: 'COST' | 'NON_COST';
  estimatedPaise: number;
  actualPaise: number;
  vendor: string | null;
  plannedStart: string;
  plannedEnd: string;
  status: 'PENDING_APPROVAL' | 'APPROVED' | 'IN_PROGRESS' | 'COMPLETED' | 'REJECTED';
  progressNote: string | null;
  rejectionReason?: string;
  createdDate: string;
  approvedDate?: string;
}

const ACTIVITIES: ActivitySeed[] = [
  {
    title: 'Lift modernisation — Tower B',
    description: 'Replacement of controller, traction machine and cabin interiors for the two Tower B lifts.',
    category: 'Repairs & Maintenance',
    type: 'COST',
    estimatedPaise: 85_000_000,
    actualPaise: 85_000_000,
    vendor: 'Schindler India',
    plannedStart: '2026-05-10',
    plannedEnd: '2026-09-30',
    status: 'COMPLETED',
    progressNote: 'Both lifts commissioned and handed over; warranty valid until September 2027.',
    createdDate: '2026-04-20',
    approvedDate: '2026-04-28',
  },
  {
    title: 'CCTV upgrade — perimeter & basement',
    description: 'Install 24 high-resolution cameras, NVR with 30-day retention and gate ANPR.',
    category: 'Security',
    type: 'COST',
    estimatedPaise: 32_000_000,
    actualPaise: 32_000_000,
    vendor: 'SecureVision Systems',
    plannedStart: '2026-06-01',
    plannedEnd: '2026-08-15',
    status: 'COMPLETED',
    progressNote: 'Installation complete, 30-day footage retention verified.',
    createdDate: '2026-05-18',
    approvedDate: '2026-05-24',
  },
  {
    title: 'Annual fire safety audit & extinguisher refill',
    description: 'Statutory fire audit, refilling of 86 extinguishers and evacuation drill.',
    category: 'Compliance',
    type: 'COST',
    estimatedPaise: 14_500_000,
    actualPaise: 0,
    vendor: 'FireSafe Auditors',
    plannedStart: '2026-11-15',
    plannedEnd: '2026-12-31',
    status: 'IN_PROGRESS',
    progressNote: 'Extinguisher refills completed for A and B wings; C wing and drill scheduled next week.',
    createdDate: '2026-11-02',
    approvedDate: '2026-11-06',
  },
  {
    title: 'Festival lighting & stage — Diwali 2026',
    description: 'Decorations, stage, sound and lighting for the society Diwali celebration.',
    category: 'Community Events',
    type: 'COST',
    estimatedPaise: 22_500_000,
    actualPaise: 21_000_000,
    vendor: 'Shubh Events',
    plannedStart: '2026-10-20',
    plannedEnd: '2026-11-10',
    status: 'COMPLETED',
    progressNote: 'Event held on 7 November; final invoice settled within approved budget.',
    createdDate: '2026-10-05',
    approvedDate: '2026-10-10',
  },
  {
    title: "Children's play area rubber flooring",
    description: 'Replace worn-out sand pit with EPDM rubber safety flooring and new swing set.',
    category: 'Amenities',
    type: 'COST',
    estimatedPaise: 42_000_000,
    actualPaise: 0,
    vendor: 'PlaySafe Surfaces',
    plannedStart: '2027-01-10',
    plannedEnd: '2027-02-05',
    status: 'PENDING_APPROVAL',
    progressNote: null,
    createdDate: '2026-12-15',
  },
  {
    title: 'Waterproofing — Terrace, Tower C',
    description: 'Elastomeric waterproofing and drainage correction for the Tower C terrace.',
    category: 'Repairs & Maintenance',
    type: 'COST',
    estimatedPaise: 97_500_000,
    actualPaise: 0,
    vendor: 'BuildCare Waterproofing',
    plannedStart: '2027-01-15',
    plannedEnd: '2027-03-20',
    status: 'PENDING_APPROVAL',
    progressNote: null,
    createdDate: '2026-12-16',
  },
  {
    title: 'Annual health check-up camp',
    description: 'Free preventive health screening for residents — BP, sugar, ECG, eye and dental.',
    category: 'Community Events',
    type: 'NON_COST',
    estimatedPaise: 0,
    actualPaise: 0,
    vendor: 'CityCare Clinic',
    plannedStart: '2026-11-22',
    plannedEnd: '2026-11-22',
    status: 'COMPLETED',
    progressNote: '112 residents participated; 14 referrals for follow-up shared confidentially.',
    createdDate: '2026-11-05',
    approvedDate: '2026-11-08',
  },
  {
    title: "Residents' general body meeting — Q3",
    description: 'Quarterly general body meeting in the community hall to review finances and upcoming works.',
    category: 'Community Events',
    type: 'NON_COST',
    estimatedPaise: 0,
    actualPaise: 0,
    vendor: null,
    plannedStart: '2026-12-20',
    plannedEnd: '2026-12-20',
    status: 'APPROVED',
    progressNote: null,
    createdDate: '2026-12-08',
    approvedDate: '2026-12-11',
  },
  {
    title: 'Solar rooftop feasibility study',
    description: 'Structural, shadow and tariff analysis for a 60 kW rooftop solar plant on Tower C.',
    category: 'Utilities',
    type: 'COST',
    estimatedPaise: 12_500_000,
    actualPaise: 0,
    vendor: 'SunGrid Consulting',
    plannedStart: '2026-12-10',
    plannedEnd: '2027-01-10',
    status: 'IN_PROGRESS',
    progressNote: 'Site survey completed; shadow analysis report awaited.',
    createdDate: '2026-11-20',
    approvedDate: '2026-11-25',
  },
  {
    title: 'Logo redesign for society newsletter',
    description: 'Explore a refreshed visual identity for the monthly residents newsletter.',
    category: 'Other',
    type: 'COST',
    estimatedPaise: 3_500_000,
    actualPaise: 0,
    vendor: 'Freelance Designer',
    plannedStart: '2026-11-01',
    plannedEnd: '2026-11-30',
    status: 'REJECTED',
    progressNote: null,
    rejectionReason: 'Not essential this financial year. Revisit during the next budget cycle.',
    createdDate: '2026-10-12',
    approvedDate: '2026-10-14',
  },
  {
    title: 'Yoga classes for residents',
    description: 'Twice-weekly morning yoga sessions at the community hall lawn.',
    category: 'Community Events',
    type: 'NON_COST',
    estimatedPaise: 0,
    actualPaise: 0,
    vendor: 'Resident volunteer — Mrs. Lakshmi Iyer',
    plannedStart: '2027-01-05',
    plannedEnd: '2027-03-31',
    status: 'APPROVED',
    progressNote: null,
    createdDate: '2026-12-10',
    approvedDate: '2026-12-12',
  },
];

function cashMode(hash: number): 'UPI' | 'BANK_TRANSFER' | 'CHEQUE' | 'CARD' | 'CASH' {
  if (hash < 0.55) return 'UPI';
  if (hash < 0.85) return 'BANK_TRANSFER';
  if (hash < 0.93) return 'CHEQUE';
  if (hash < 0.97) return 'CARD';
  return 'CASH';
}

function paymentReference(mode: string, date: string, hash: number): string | null {
  if (mode === 'CASH') return null;
  const compact = date.replace(/-/g, '');
  const digits = String(100000 + Math.floor(hash * 899999));
  if (mode === 'UPI') return `UPI/${compact}/${digits}`;
  if (mode === 'BANK_TRANSFER') return `NEFT${digits}${compact.slice(2)}`;
  if (mode === 'CHEQUE') return `CHQ-${digits.slice(0, 6)}`;
  return `CARD-${compact.slice(2)}-${digits.slice(0, 4)}`;
}

export function seedDatabase(db: Db, config: AppConfig, options: { today?: string } = {}): SeedResult {
  const existing = db.prepare('SELECT COUNT(*) AS count FROM users').get() as { count: number };
  if (existing.count > 0) {
    return { seeded: false, reason: 'Database already contains users; seed skipped.' };
  }

  const asOf = options.today ?? istDate(config.now());
  const timestampsNow = config.now().toISOString();
  const currentPeriod = periodOf(asOf);
  const asOfDay = Number(asOf.slice(8, 10));
  const cipher = createPiiCipher(config.piiKey);

  ensureDefaultSettings(db, timestampsNow);
  setSetting(db, 'society_name', 'Green Meadows Residency', timestampsNow);
  setSetting(db, 'monthly_maintenance_paise', String(DEFAULT_SETTINGS.monthly_maintenance_paise), timestampsNow);
  setSetting(db, 'corpus_funds_paise', String(DEFAULT_SETTINGS.corpus_funds_paise), timestampsNow);
  setSetting(db, 'cash_in_hand_paise', String(DEFAULT_SETTINGS.cash_in_hand_paise), timestampsNow);
  setSetting(db, 'planned_annual_expenses_paise', String(DEFAULT_SETTINGS.planned_annual_expenses_paise), timestampsNow);
  setSetting(db, 'fine_paise', String(DEFAULT_SETTINGS.fine_paise), timestampsNow);

  const passwordRounds = config.bcryptRounds;
  const adminHash = hashPassword('Admin@123', passwordRounds);
  const makerHash = hashPassword('Maker@123', passwordRounds);
  const checkerHash = hashPassword('Checker@123', passwordRounds);

  const counts: Record<string, number> = {};
  const periods = periodsBetween(SEED_START_PERIOD, currentPeriod);

  const seedTx = db.transaction(() => {
    // ── Users ───────────────────────────────────────────────────────────────
    const insertUser = db.prepare(
      `INSERT INTO users (username, password_hash, full_name, email_enc, role, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
    );
    const adminId = Number(
      insertUser.run(
        'admin',
        adminHash,
        'Ananya Rao',
        cipher.encrypt('ananya.rao@greenmeadows.in'),
        'ADMIN' satisfies Role,
        '2020-03-20T09:00:00.000Z',
        '2020-03-20T09:00:00.000Z',
      ).lastInsertRowid,
    );
    const makerId = Number(
      insertUser.run(
        'maker',
        makerHash,
        'Rohan Mehta',
        cipher.encrypt('rohan.mehta@greenmeadows.in'),
        'MAKER' satisfies Role,
        '2020-03-20T09:05:00.000Z',
        '2020-03-20T09:05:00.000Z',
      ).lastInsertRowid,
    );
    const checkerId = Number(
      insertUser.run(
        'checker',
        checkerHash,
        'Priya Nair',
        cipher.encrypt('priya.nair@greenmeadows.in'),
        'CHECKER' satisfies Role,
        '2020-03-20T09:10:00.000Z',
        '2020-03-20T09:10:00.000Z',
      ).lastInsertRowid,
    );
    counts.users = 3;

    const auditStmt = db.prepare(
      `INSERT INTO audit_logs (user_id, username, action, entity_type, entity_id, summary, details, ip_address, user_agent, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, '127.0.0.1', 'eSociety seed', ?)`,
    );
    const audit = (
      user: { id: number; username: string } | null,
      action: string,
      entityType: string,
      entityId: string | number,
      summary: string,
      details: Record<string, unknown>,
      createdAt: string,
    ) => {
      auditStmt.run(
        user?.id ?? null,
        user?.username ?? 'system',
        action,
        entityType,
        String(entityId),
        summary,
        JSON.stringify(details),
        createdAt,
      );
    };
    const adminUser = { id: adminId, username: 'admin' };
    const makerUser = { id: makerId, username: 'maker' };
    const checkerUser = { id: checkerId, username: 'checker' };

    // ── Families ────────────────────────────────────────────────────────────
    const insertFamily = db.prepare(
      `INSERT INTO families
        (unit_no, family_name, primary_contact, email_enc, phone_enc, members_count, occupancy,
         move_in_date, billing_start_period, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    );
    const families: Array<{ id: number; seed: FamilySeed; email: string }> = [];
    familySeeds().forEach((seed, idx) => {
      const phone = `+91 98${String(40_000_000 + idx * 137_113).slice(0, 8)}`;
      const createdAt = `${seed.move_in_date}T09:00:00.000Z`;
      const id = Number(
        insertFamily.run(
          seed.unit_no,
          seed.family_name,
          seed.primary_contact,
          cipher.encrypt(seed.email),
          cipher.encrypt(phone),
          seed.members_count,
          seed.occupancy,
          seed.move_in_date,
          SEED_START_PERIOD,
          createdAt,
          createdAt,
        ).lastInsertRowid,
      );
      families.push({ id, seed, email: seed.email });
    });
    counts.families = families.length;

    // ── Maintenance dues + payments ─────────────────────────────────────────
    const insertDue = db.prepare(
      `INSERT INTO maintenance_dues (family_id, period, base_amount_paise, due_date, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    );
    const updateFine = db.prepare(
      'UPDATE maintenance_dues SET fine_paise = ?, fine_applied_at = ? WHERE id = ?',
    );
    const insertMaintenancePayment = db.prepare(
      `INSERT INTO maintenance_payments
        (receipt_no, due_id, family_id, amount_paise, base_component_paise, fine_component_paise,
         paid_on, mode, reference, notes, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const receiptCounters = new Map<string, number>();
    let maintenancePayments = 0;

    const dueIds = new Map<string, { id: number; base: number; fine: number; paidOn: string | null }>();

    // Insert all dues first so payments can reference them.
    for (const period of periods) {
      const base = fyMaintenanceRate(period);
      const dueDate = periodDueDate(period, 10);
      for (const family of families) {
        const id = Number(
          insertDue.run(family.id, period, base, dueDate, `${period}-01T06:00:00.000Z`).lastInsertRowid,
        );
        dueIds.set(`${family.id}:${period}`, { id, base, fine: 0, paidOn: null });
      }
    }
    counts.maintenance_dues = dueIds.size;

    const agedUnpaidPeriod = new Map<number, string>([
      [22, addMonthsToPeriod(currentPeriod, -2)],
      [23, addMonthsToPeriod(currentPeriod, -1)],
    ]);

    const recordSeedPayment = (
      familyIdx: number,
      period: string,
      payDay: number,
      seedBase: number,
    ) => {
      const family = families[familyIdx];
      const due = dueIds.get(`${family.id}:${period}`);
      if (!due) return;
      const dueDay = 10;
      const paidOn = `${period}-${String(payDay).padStart(2, '0')}`;
      const late = payDay > dueDay;
      const fine = late ? 10_000 : 0;
      if (fine > 0) {
        updateFine.run(fine, `${paidOn}T10:00:00.000Z`, due.id);
      }
      const mode = cashMode(hash01(seedBase + 4));
      const reference = paymentReference(mode, paidOn, hash01(seedBase + 5));
      const monthKey = paidOn.slice(0, 7);
      const seq = (receiptCounters.get(monthKey) ?? 0) + 1;
      receiptCounters.set(monthKey, seq);
      const receiptNo = `RCPT-${monthKey.replace('-', '')}-${String(seq).padStart(4, '0')}`;
      const createdAt = `${paidOn}T10:15:00.000Z`;
      insertMaintenancePayment.run(
        receiptNo,
        due.id,
        family.id,
        due.base + fine,
        due.base,
        fine,
        paidOn,
        mode,
        reference,
        late ? 'Included late payment fine' : null,
        makerId,
        createdAt,
      );
      due.fine = fine;
      due.paidOn = paidOn;
      maintenancePayments += 1;
      audit(
        makerUser,
        'PAYMENT_RECORDED',
        'maintenance_payment',
        maintenancePayments,
        `Receipt ${receiptNo} · ${family.seed.unit_no} · ${monthLongLabel(period)}`,
        {
          receipt_no: receiptNo,
          unit_no: family.seed.unit_no,
          period,
          amount_paise: due.base + fine,
          base_component_paise: due.base,
          fine_component_paise: fine,
          mode,
          paid_on: paidOn,
        },
        createdAt,
      );
    };

    periods.forEach((period, monthIndex) => {
      const isCurrent = period === currentPeriod;
      families.forEach((family, familyIdx) => {
        const seedBase = (familyIdx + 1) * 1_000_003 + monthIndex * 7_919;
        const profile: 'prompt' | 'occasional' | 'chronic' =
          familyIdx >= 22 ? 'chronic' : familyIdx >= 17 ? 'occasional' : 'prompt';

        if (!isCurrent && agedUnpaidPeriod.get(familyIdx) === period) {
          return; // Leave one aged due unpaid for each chronic family.
        }

        const delayProb = profile === 'prompt' ? 0.05 : profile === 'occasional' ? 0.22 : 0.62;
        const unpaidProb = profile === 'prompt' ? 0.04 : profile === 'occasional' ? 0.24 : 0.82;
        const delayed = hash01(seedBase + 1) < delayProb;
        const payDay = delayed
          ? 11 + Math.floor(hash01(seedBase + 2) * (profile === 'chronic' ? 13 : 6))
          : 2 + Math.floor(hash01(seedBase + 2) * 8); // 2..9

        if (isCurrent) {
          const willBeUnpaid = hash01(seedBase + 3) < unpaidProb;
          if (willBeUnpaid || payDay > asOfDay) return;
        }
        recordSeedPayment(familyIdx, period, payDay, seedBase);
      });
    });
    counts.maintenance_payments = maintenancePayments;

    // Apply the flat late fine to every due still unpaid after its due date.
    db.prepare(
      `UPDATE maintenance_dues SET fine_paise = 10000, fine_applied_at = ?
       WHERE fine_paise = 0 AND due_date < ?
         AND (SELECT COALESCE(SUM(p.amount_paise), 0) FROM maintenance_payments p WHERE p.due_id = maintenance_dues.id) < base_amount_paise`,
    ).run(`${asOf}T03:00:00.000Z`, asOf);

    // ── Reminder outbox for the current month's 5th–10th window ────────────
    const reminderStart = Number(DEFAULT_SETTINGS.reminder_start_day);
    const reminderEnd = Number(DEFAULT_SETTINGS.reminder_end_day);
    const finePaise = Number(DEFAULT_SETTINGS.fine_paise);
    const societyName = DEFAULT_SETTINGS.society_name;
    const insertReminder = db.prepare(
      `INSERT OR IGNORE INTO reminders
        (due_id, family_id, period, reminder_date, recipient_masked, channel, status, subject, body, error, created_at)
       VALUES (?, ?, ?, ?, ?, 'EMAIL', 'LOGGED', ?, ?, NULL, ?)`,
    );
    const paidByStmt = db.prepare(
      'SELECT COALESCE(SUM(amount_paise), 0) AS total FROM maintenance_payments WHERE due_id = ? AND paid_on <= ?',
    );
    const lastReminderDay = Math.min(reminderEnd, asOfDay);
    let reminders = 0;
    if (asOfDay >= reminderStart) {
      for (const family of families) {
        const due = dueIds.get(`${family.id}:${currentPeriod}`);
        if (!due) continue;
        const masked = maskEmail(family.email);
        for (let day = reminderStart; day <= lastReminderDay; day += 1) {
          const date = `${currentPeriod}-${String(day).padStart(2, '0')}`;
          const paid = (paidByStmt.get(due.id, date) as { total: number }).total;
          const dueDate = periodDueDate(currentPeriod, 10);
          const fineAsOf = date > dueDate ? finePaise : 0;
          if (paid >= due.base + due.fine + fineAsOf) continue;
          const balance = due.base + due.fine + fineAsOf - paid;
          const subject = `Maintenance reminder · ${family.seed.unit_no} · ${monthLongLabel(currentPeriod)}`;
          const body = [
            `Dear ${family.seed.primary_contact},`,
            '',
            `This is a gentle reminder that the monthly maintenance for ${family.seed.unit_no} (${family.seed.family_name}) for ${monthLongLabel(currentPeriod)} is due by 10 ${monthLongLabel(currentPeriod)}.`,
            '',
            `Outstanding amount: ${formatINR(balance)}`,
            `Late fine: ${formatINR(finePaise)} if payment is received after the due date.`,
            '',
            'You can pay through UPI, bank transfer, cheque or cash at the society office. Please quote your unit number as the payment reference.',
            '',
            'If you have already paid, kindly share the receipt with the society office so our records can be updated.',
            '',
            'Regards,',
            `${societyName} Accounts Team`,
          ].join('\n');
          insertReminder.run(
            due.id,
            family.id,
            currentPeriod,
            date,
            masked,
            subject,
            body,
            `${date}T02:30:00.000Z`,
          );
          reminders += 1;
        }
      }
    }
    counts.reminders = reminders;

    // ── Activities ──────────────────────────────────────────────────────────
    const insertActivity = db.prepare(
      `INSERT INTO activities
        (title, description, category, type, estimated_cost_paise, actual_cost_paise, vendor,
         planned_start, planned_end, status, progress_note, created_by, approved_by, approved_at,
         rejection_reason, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const activityIds: number[] = [];
    ACTIVITIES.forEach((a) => {
      const createdAt = `${a.createdDate}T08:30:00.000Z`;
      const approvedAt = a.approvedDate ? `${a.approvedDate}T10:00:00.000Z` : null;
      const reviewed = a.status !== 'PENDING_APPROVAL';
      const updatedAt = a.status === 'COMPLETED' || a.status === 'IN_PROGRESS' ? `${a.plannedStart}T12:00:00.000Z` : (approvedAt ?? createdAt);
      const id = Number(
        insertActivity.run(
          a.title,
          a.description,
          a.category,
          a.type,
          a.estimatedPaise,
          a.actualPaise,
          a.vendor,
          a.plannedStart,
          a.plannedEnd,
          a.status,
          a.progressNote,
          makerId,
          reviewed ? checkerId : null,
          approvedAt,
          a.rejectionReason ?? null,
          createdAt,
          updatedAt,
        ).lastInsertRowid,
      );
      activityIds.push(id);
      audit(
        makerUser,
        'ACTIVITY_SUBMITTED',
        'activity',
        id,
        `Submitted activity “${a.title}” for checker approval`,
        { title: a.title, type: a.type, category: a.category, estimated_cost_paise: a.estimatedPaise },
        createdAt,
      );
      if (reviewed) {
        audit(
          checkerUser,
          a.status === 'REJECTED' ? 'ACTIVITY_REJECTED' : 'ACTIVITY_APPROVED',
          'activity',
          id,
          `${a.status === 'REJECTED' ? 'Rejected' : 'Approved'} activity “${a.title}”`,
          {
            title: a.title,
            decision: a.status === 'REJECTED' ? 'REJECT' : 'APPROVE',
            reason: a.rejectionReason ?? null,
            submitted_by: makerId,
          },
          approvedAt!,
        );
      }
      if (a.status === 'IN_PROGRESS' || a.status === 'COMPLETED') {
        audit(
          makerUser,
          'ACTIVITY_UPDATED',
          'activity',
          id,
          `Activity “${a.title}” moved to ${a.status}`,
          { title: a.title, new_status: a.status, progress_note: a.progressNote },
          updatedAt,
        );
      }
    });
    counts.activities = activityIds.length;

    // ── Payment requests ────────────────────────────────────────────────────
    const insertPaymentRequest = db.prepare(
      `INSERT INTO payment_requests
        (request_no, activity_id, vendor_name, invoice_no, invoice_date, invoice_amount_paise,
         request_amount_paise, category, description, due_date, status, created_by, approved_by,
         approved_at, rejection_reason, paid_by, paid_at, payment_reference, payment_mode,
         created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const requestPrefixCounts = new Map<string, number>();
    let paymentRequestCount = 0;

    const addPaymentRequest = (input: {
      vendor: string;
      category: string;
      invoiceNo: string;
      invoiceDate: string;
      dueDate: string;
      amount: number;
      description: string;
      createdDate: string;
      approvedDate?: string | null;
      paidDate?: string | null;
      status: 'PENDING_APPROVAL' | 'APPROVED' | 'PAID';
      activityId?: number | null;
      mode?: string;
    }) => {
      const monthPrefix = input.createdDate.slice(0, 7).replace('-', '');
      const seq = (requestPrefixCounts.get(monthPrefix) ?? 0) + 1;
      requestPrefixCounts.set(monthPrefix, seq);
      const requestNo = `PAY-${monthPrefix}-${String(seq).padStart(4, '0')}`;
      const createdAt = `${input.createdDate}T08:00:00.000Z`;
      const approvedAt = input.approvedDate ? `${input.approvedDate}T09:30:00.000Z` : null;
      const paidDate = input.paidDate ?? null;
      const mode = input.status === 'PAID' ? (input.mode ?? 'BANK_TRANSFER') : null;
      const reference = paidDate ? `NEFT-${requestNo.replace('PAY-', '')}` : null;
      const updatedAt = paidDate ? `${paidDate}T10:20:00.000Z` : (approvedAt ?? createdAt);
      const id = Number(
        insertPaymentRequest.run(
          requestNo,
          input.activityId ?? null,
          input.vendor,
          input.invoiceNo,
          input.invoiceDate,
          input.amount,
          input.amount,
          input.category,
          input.description,
          input.dueDate,
          input.status,
          makerId,
          input.status === 'PENDING_APPROVAL' ? null : checkerId,
          approvedAt,
          null,
          input.status === 'PAID' ? makerId : null,
          paidDate,
          reference,
          mode,
          createdAt,
          updatedAt,
        ).lastInsertRowid,
      );
      paymentRequestCount += 1;

      audit(
        makerUser,
        'PAYMENT_REQUEST_SUBMITTED',
        'payment_request',
        id,
        `Submitted ${requestNo} · ${input.vendor} for checker approval`,
        {
          request_no: requestNo,
          vendor_name: input.vendor,
          invoice_no: input.invoiceNo,
          request_amount_paise: input.amount,
          category: input.category,
          activity_id: input.activityId ?? null,
        },
        createdAt,
      );
      if (approvedAt) {
        audit(
          checkerUser,
          'PAYMENT_REQUEST_APPROVED',
          'payment_request',
          id,
          `Approved ${requestNo} · ${input.vendor}`,
          {
            request_no: requestNo,
            decision: 'APPROVE',
            request_amount_paise: input.amount,
            submitted_by: makerId,
          },
          approvedAt,
        );
      }
      if (paidDate) {
        audit(
          makerUser,
          'PAYMENT_MARKED_PAID',
          'payment_request',
          id,
          `Marked ${requestNo} paid to ${input.vendor}`,
          {
            request_no: requestNo,
            vendor_name: input.vendor,
            request_amount_paise: input.amount,
            paid_on: paidDate,
            payment_mode: mode,
            payment_reference: reference,
          },
          `${paidDate}T10:20:00.000Z`,
        );
      }
      return id;
    };

    const invoiceSeq = new Map<string, number>();

    for (const period of periods) {
      const factor = fyExpenseFactor(period);
      const [year, month] = period.split('-').map(Number);
      const isCurrentMonth = period === currentPeriod;
      const monthCompact = period.replace('-', '');

      for (const template of RECURRING_TEMPLATES) {
        if (template.months && !template.months.includes(month)) continue;
        const dueDate = periodDueDate(period, template.dueDay);
        const amount = roundHundredPaise(template.basePaise * factor);
        const suffix = String((invoiceSeq.get(monthCompact) ?? 0) + 1).padStart(3, '0');
        invoiceSeq.set(monthCompact, (invoiceSeq.get(monthCompact) ?? 0) + 1);
        const invoiceNo = `INV-${monthCompact}-${suffix}`;

        let status: 'PAID' | 'APPROVED' | 'PENDING_APPROVAL' = 'PAID';
        if (isCurrentMonth) {
          status = template.currentMonthStatus ?? 'PENDING_APPROVAL';
          const servicePaidDate = addDays(dueDate, -2);
          if (status === 'PAID' && servicePaidDate > asOf) {
            status = 'PENDING_APPROVAL';
          }
        }

        let invoiceDate = addDays(dueDate, -4);
        let createdDate = addDays(dueDate, -6);
        let approvedDate: string | null = addDays(dueDate, -3);
        let paidDate: string | null = addDays(dueDate, -2);

        if (status !== 'PAID') {
          invoiceDate = addDays(dueDate, -4) > asOf ? asOf : addDays(dueDate, -4);
          createdDate = status === 'APPROVED' ? addDays(dueDate, -6) : invoiceDate;
          approvedDate = status === 'APPROVED' ? (addDays(dueDate, -3) > asOf ? asOf : addDays(dueDate, -3)) : null;
          paidDate = null;
        }
        if (createdDate > asOf) createdDate = asOf;

        addPaymentRequest({
          vendor: template.vendor,
          category: template.category,
          invoiceNo,
          invoiceDate,
          dueDate,
          amount,
          description: `${template.description} — ${monthLongLabel(period)}`,
          createdDate,
          approvedDate,
          paidDate,
          status,
        });
      }
    }

    // One-time / capital projects with invoices and checker approval history.
    for (const project of ONE_TIME_PROJECTS) {
      const approvedDate = addDays(project.invoiceDate, 1);
      if (addDays(approvedDate, 1) > project.paidDate) {
        throw new Error(`Seed project ${project.invoiceNo} must be approved before payment.`);
      }
      addPaymentRequest({
        vendor: project.vendor,
        category: project.category,
        invoiceNo: project.invoiceNo,
        invoiceDate: project.invoiceDate,
        dueDate: project.dueDate,
        amount: project.amountPaise,
        description: project.description,
        createdDate: project.invoiceDate,
        approvedDate,
        paidDate: project.paidDate,
        status: 'PAID',
        activityId: project.activityIndex !== undefined ? activityIds[project.activityIndex] : null,
        mode: project.amountPaise >= 500_000 ? 'BANK_TRANSFER' : 'UPI',
      });
    }
    counts.payment_requests = paymentRequestCount;

    // A small record of configuration history for the audit trail.
    audit(
      adminUser,
      'BUDGET_UPDATED',
      'settings',
      'budget',
      'Updated annual budget assumptions for FY 2026-27',
      {
        corpus_funds_paise: Number(DEFAULT_SETTINGS.corpus_funds_paise),
        cash_in_hand_paise: Number(DEFAULT_SETTINGS.cash_in_hand_paise),
        planned_annual_expenses_paise: Number(DEFAULT_SETTINGS.planned_annual_expenses_paise),
        suggested_monthly_paise: 1_130_000,
      },
      '2026-03-28T09:00:00.000Z',
    );
    audit(
      adminUser,
      'MAINTENANCE_RATE_APPLIED',
      'settings',
      'monthly_maintenance_paise',
      `Monthly maintenance set to ${formatINR(1_130_000)} from 2026-04`,
      { monthly_maintenance_paise: 1_130_000, updated_current_dues: 0 },
      '2026-03-28T09:05:00.000Z',
    );
  });

  seedTx();
  return { seeded: true, counts, as_of: asOf };
}

/** Bootstrap a single administrator when demo seeding is disabled. */
export function createBootstrapAdmin(
  db: Db,
  config: AppConfig,
  credentials: { username: string; password: string; fullName: string; email: string },
): void {
  const existing = db.prepare('SELECT COUNT(*) AS count FROM users').get() as { count: number };
  if (existing.count > 0) return;
  const cipher = createPiiCipher(config.piiKey);
  const timestamp = config.now().toISOString();
  db.prepare(
    `INSERT INTO users (username, password_hash, full_name, email_enc, role, is_active, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'ADMIN', 1, ?, ?)`,
  ).run(
    credentials.username,
    hashPassword(credentials.password, config.bcryptRounds),
    credentials.fullName,
    cipher.encrypt(credentials.email),
    timestamp,
    timestamp,
  );
}

/** Used by the CLI seed script to print the upcoming fixture summary. */
export function seedFixtureMetadata(asOf: string) {
  const fy = financialYearForDate(asOf);
  return {
    as_of: asOf,
    current_period: periodOf(asOf),
    financial_year: fy.label,
    current_fy_start_year: CURRENT_FY_START_YEAR,
    days_in_current_period: daysInPeriod(periodOf(asOf)),
  };
}
