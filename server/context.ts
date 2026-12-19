import type { AppConfig } from './config.js';
import { DEFAULT_SETTINGS, type NumericSettings } from './constants.js';
import type { Db } from './db.js';
import { createLogger, type Logger } from './logger.js';
import { createMailer, type Mailer } from './mailer.js';
import { Metrics } from './metrics.js';
import { createPiiCipher, type AuthUser, type PiiCipher } from './security.js';
import type { AuthedRequest } from './types.js';
import { istDate } from './utils.js';

export interface AppContext {
  db: Db;
  config: AppConfig;
  cipher: PiiCipher;
  mailer: Mailer;
  logger: Logger;
  metrics: Metrics;
}

export interface ContextOverrides {
  mailer?: Mailer;
  logger?: Logger;
}

export function createContext(db: Db, config: AppConfig, overrides: ContextOverrides = {}): AppContext {
  const logger = overrides.logger ?? createLogger(config);
  return {
    db,
    config,
    cipher: createPiiCipher(config.piiKey),
    mailer: overrides.mailer ?? createMailer(config, logger),
    logger,
    metrics: new Metrics(),
  };
}

export function nowIso(ctx: AppContext): string {
  return ctx.config.now().toISOString();
}

export function today(ctx: AppContext): string {
  return istDate(ctx.config.now());
}

export function ensureDefaultSettings(db: Db, timestamp = new Date().toISOString()): void {
  const insert = db.prepare('INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES (?, ?, ?)');
  const tx = db.transaction(() => {
    for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
      insert.run(key, value, timestamp);
    }
  });
  tx();
}

export function getSettings(db: Db): NumericSettings {
  const rows = db.prepare('SELECT key, value FROM settings').all() as Array<{ key: string; value: string }>;
  const map: Record<string, string> = { ...DEFAULT_SETTINGS };
  for (const row of rows) map[row.key] = row.value;

  const num = (key: string) => {
    const n = Number(map[key]);
    return Number.isFinite(n) ? n : Number(DEFAULT_SETTINGS[key]);
  };

  return {
    society_name: map.society_name || DEFAULT_SETTINGS.society_name,
    monthly_maintenance_paise: num('monthly_maintenance_paise'),
    corpus_funds_paise: num('corpus_funds_paise'),
    cash_in_hand_paise: num('cash_in_hand_paise'),
    planned_annual_expenses_paise: num('planned_annual_expenses_paise'),
    fine_paise: num('fine_paise'),
    due_day: num('due_day'),
    reminder_start_day: num('reminder_start_day'),
    reminder_end_day: num('reminder_end_day'),
    financial_year_start_month: num('financial_year_start_month'),
  };
}

export function setSetting(db: Db, key: string, value: string, timestamp: string): void {
  db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(key, value, timestamp);
}

export interface AuditInput {
  action: string;
  entityType?: string;
  entityId?: string | number;
  summary?: string;
  details?: Record<string, unknown>;
  user?: Pick<AuthUser, 'id' | 'username'> | null;
  username?: string;
}

export function writeAudit(ctx: AppContext, req: AuthedRequest | null, input: AuditInput): void {
  try {
    const user = input.user ?? req?.user ?? null;
    ctx.db
      .prepare(
        `INSERT INTO audit_logs
          (user_id, username, action, entity_type, entity_id, summary, details, ip_address, user_agent, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        user?.id ?? null,
        user?.username ?? input.username ?? null,
        input.action,
        input.entityType ?? null,
        input.entityId !== undefined ? String(input.entityId) : null,
        input.summary ?? null,
        input.details ? JSON.stringify(input.details) : null,
        req?.ip ?? req?.socket?.remoteAddress ?? null,
        req?.get('user-agent')?.slice(0, 300) ?? null,
        nowIso(ctx),
      );
  } catch (error) {
    ctx.logger.error('Failed to write audit log', { error: (error as Error).message, action: input.action });
  }
}
