import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

export type Db = Database.Database;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  password_changed_at TEXT,
  full_name TEXT NOT NULL,
  email_enc TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('ADMIN', 'MAKER', 'CHECKER')),
  is_active INTEGER NOT NULL DEFAULT 1,
  last_login_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS families (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  unit_no TEXT NOT NULL UNIQUE COLLATE NOCASE,
  family_name TEXT NOT NULL,
  primary_contact TEXT NOT NULL,
  email_enc TEXT NOT NULL,
  phone_enc TEXT NOT NULL,
  members_count INTEGER NOT NULL DEFAULT 1 CHECK (members_count >= 1 AND members_count <= 30),
  occupancy TEXT NOT NULL DEFAULT 'OWNER' CHECK (occupancy IN ('OWNER', 'TENANT')),
  move_in_date TEXT,
  billing_start_period TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS maintenance_dues (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  family_id INTEGER NOT NULL REFERENCES families(id),
  period TEXT NOT NULL,
  base_amount_paise INTEGER NOT NULL CHECK (base_amount_paise >= 0),
  due_date TEXT NOT NULL,
  fine_paise INTEGER NOT NULL DEFAULT 0 CHECK (fine_paise >= 0),
  fine_applied_at TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (family_id, period)
);
CREATE INDEX IF NOT EXISTS idx_dues_period ON maintenance_dues(period);
CREATE INDEX IF NOT EXISTS idx_dues_due_date ON maintenance_dues(due_date);
CREATE INDEX IF NOT EXISTS idx_dues_family ON maintenance_dues(family_id);

CREATE TABLE IF NOT EXISTS maintenance_payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  receipt_no TEXT NOT NULL UNIQUE,
  due_id INTEGER NOT NULL REFERENCES maintenance_dues(id),
  family_id INTEGER NOT NULL REFERENCES families(id),
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  base_component_paise INTEGER NOT NULL DEFAULT 0 CHECK (base_component_paise >= 0),
  fine_component_paise INTEGER NOT NULL DEFAULT 0 CHECK (fine_component_paise >= 0),
  paid_on TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('UPI', 'BANK_TRANSFER', 'CASH', 'CHEQUE', 'CARD')),
  reference TEXT,
  notes TEXT,
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mp_paid_on ON maintenance_payments(paid_on);
CREATE INDEX IF NOT EXISTS idx_mp_due ON maintenance_payments(due_id);
CREATE INDEX IF NOT EXISTS idx_mp_family ON maintenance_payments(family_id);

CREATE TABLE IF NOT EXISTS reminders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  due_id INTEGER NOT NULL REFERENCES maintenance_dues(id),
  family_id INTEGER NOT NULL REFERENCES families(id),
  period TEXT NOT NULL,
  reminder_date TEXT NOT NULL,
  recipient_masked TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT 'EMAIL',
  status TEXT NOT NULL CHECK (status IN ('SENT', 'LOGGED', 'FAILED')),
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  error TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (due_id, reminder_date)
);
CREATE INDEX IF NOT EXISTS idx_reminders_period ON reminders(period);
CREATE INDEX IF NOT EXISTS idx_reminders_date ON reminders(reminder_date);

CREATE TABLE IF NOT EXISTS activities (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  description TEXT,
  category TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('COST', 'NON_COST')),
  estimated_cost_paise INTEGER NOT NULL DEFAULT 0 CHECK (estimated_cost_paise >= 0),
  actual_cost_paise INTEGER NOT NULL DEFAULT 0 CHECK (actual_cost_paise >= 0),
  vendor TEXT,
  planned_start TEXT,
  planned_end TEXT,
  status TEXT NOT NULL CHECK (status IN ('PENDING_APPROVAL', 'APPROVED', 'IN_PROGRESS', 'COMPLETED', 'REJECTED', 'CANCELLED')),
  progress_note TEXT,
  created_by INTEGER NOT NULL REFERENCES users(id),
  approved_by INTEGER REFERENCES users(id),
  approved_at TEXT,
  rejection_reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_activities_status ON activities(status);

CREATE TABLE IF NOT EXISTS payment_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_no TEXT NOT NULL UNIQUE,
  activity_id INTEGER REFERENCES activities(id) ON DELETE SET NULL,
  vendor_name TEXT NOT NULL,
  invoice_no TEXT NOT NULL,
  invoice_date TEXT NOT NULL,
  invoice_amount_paise INTEGER NOT NULL CHECK (invoice_amount_paise > 0),
  request_amount_paise INTEGER NOT NULL CHECK (request_amount_paise > 0),
  category TEXT NOT NULL,
  description TEXT,
  due_date TEXT,
  status TEXT NOT NULL CHECK (status IN ('PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'PAID', 'CANCELLED')),
  created_by INTEGER NOT NULL REFERENCES users(id),
  approved_by INTEGER REFERENCES users(id),
  approved_at TEXT,
  rejection_reason TEXT,
  paid_by INTEGER REFERENCES users(id),
  paid_at TEXT,
  payment_reference TEXT,
  payment_mode TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pr_status ON payment_requests(status);
CREATE INDEX IF NOT EXISTS idx_pr_due_date ON payment_requests(due_date);
CREATE INDEX IF NOT EXISTS idx_pr_paid_at ON payment_requests(paid_at);
CREATE INDEX IF NOT EXISTS idx_pr_activity ON payment_requests(activity_id);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER,
  username TEXT,
  action TEXT NOT NULL,
  entity_type TEXT,
  entity_id TEXT,
  summary TEXT,
  details TEXT,
  ip_address TEXT,
  user_agent TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at);
CREATE INDEX IF NOT EXISTS idx_audit_action ON audit_logs(action);
CREATE INDEX IF NOT EXISTS idx_audit_entity ON audit_logs(entity_type, entity_id);
`;

export function openDatabase(databasePath: string): Db {
  if (databasePath !== ':memory:') {
    const dir = path.dirname(path.resolve(databasePath));
    fs.mkdirSync(dir, { recursive: true });
  }
  const db = new Database(databasePath);
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  if (databasePath !== ':memory:') {
    db.pragma('journal_mode = WAL');
    db.pragma('synchronous = NORMAL');
  }
  db.exec(SCHEMA);
  return db;
}
