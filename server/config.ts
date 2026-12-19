import path from 'node:path';

export interface AppConfig {
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  databasePath: string;
  jwtSecret: string;
  jwtExpiresIn: string;
  piiKey: string;
  cookieSecure: boolean;
  bcryptRounds: number;
  mailTransport: 'console' | 'smtp' | 'silent';
  mailFrom: string;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUser: string;
  smtpPass: string;
  metricsToken: string;
  apiRateLimitMax: number;
  loginRateLimitMax: number;
  schedulerEnabled: boolean;
  reminderCron: string;
  logDir: string;
  logToFile: boolean;
  now: () => Date;
  serveStatic: boolean;
  staticDir: string;
  seedDemoData: boolean;
  adminUsername: string;
  adminPassword: string;
  adminFullName: string;
  adminEmail: string;
}

const DEV_JWT_SECRET = 'dev-only-jwt-secret-change-me-before-production-0123456789';
const DEV_PII_SECRET = 'dev-only-pii-encryption-secret-change-me-0123456789';

function boolEnv(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value.toLowerCase());
}

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const env = process.env;
  const rawNodeEnv = env.NODE_ENV ?? 'development';
  const nodeEnv: AppConfig['nodeEnv'] =
    rawNodeEnv === 'production' || rawNodeEnv === 'test' ? rawNodeEnv : 'development';

  const jwtSecret = env.JWT_SECRET || (nodeEnv === 'production' ? '' : DEV_JWT_SECRET);
  const piiKey = env.PII_ENCRYPTION_KEY || (nodeEnv === 'production' ? '' : DEV_PII_SECRET);

  if (nodeEnv === 'production') {
    if (!jwtSecret || jwtSecret.length < 32) {
      throw new Error('JWT_SECRET must be set to at least 32 characters in production.');
    }
    const decoded = Buffer.from(piiKey, 'base64');
    if (decoded.length !== 32) {
      throw new Error('PII_ENCRYPTION_KEY must be a base64-encoded 32-byte key in production.');
    }
  }

  const config: AppConfig = {
    nodeEnv,
    port: Number(env.PORT ?? 4000),
    databasePath: env.DATABASE_PATH ?? path.resolve(process.cwd(), 'data', 'esociety.db'),
    jwtSecret,
    jwtExpiresIn: env.JWT_EXPIRES_IN ?? '8h',
    piiKey,
    cookieSecure: boolEnv(env.COOKIE_SECURE, nodeEnv === 'production'),
    bcryptRounds: Number(env.BCRYPT_ROUNDS ?? (nodeEnv === 'test' ? 4 : 11)),
    mailTransport: (env.MAIL_TRANSPORT as AppConfig['mailTransport']) || (nodeEnv === 'test' ? 'silent' : 'console'),
    mailFrom: env.MAIL_FROM ?? 'eSociety <no-reply@esociety.local>',
    smtpHost: env.SMTP_HOST ?? '',
    smtpPort: Number(env.SMTP_PORT ?? 587),
    smtpSecure: boolEnv(env.SMTP_SECURE, false),
    smtpUser: env.SMTP_USER ?? '',
    smtpPass: env.SMTP_PASS ?? '',
    metricsToken: env.METRICS_TOKEN ?? '',
    apiRateLimitMax: Number(env.API_RATE_LIMIT_MAX ?? (nodeEnv === 'test' ? 100_000 : 1500)),
    loginRateLimitMax: Number(env.LOGIN_RATE_LIMIT_MAX ?? (nodeEnv === 'test' ? 10_000 : 10)),
    schedulerEnabled: boolEnv(env.SCHEDULER_ENABLED, nodeEnv !== 'test'),
    reminderCron: env.REMINDER_CRON ?? '0 8 * * *',
    logDir: env.LOG_DIR ?? path.resolve(process.cwd(), 'logs'),
    logToFile: boolEnv(env.LOG_TO_FILE, nodeEnv !== 'test'),
    now: () => new Date(),
    serveStatic: boolEnv(env.SERVE_STATIC, nodeEnv === 'production'),
    staticDir: env.STATIC_DIR ?? path.resolve(process.cwd(), 'dist'),
    seedDemoData: boolEnv(env.SEED_DEMO_DATA, nodeEnv !== 'production'),
    adminUsername: env.ADMIN_USERNAME ?? 'admin',
    adminPassword: env.ADMIN_PASSWORD ?? '',
    adminFullName: env.ADMIN_FULL_NAME ?? 'Society Administrator',
    adminEmail: env.ADMIN_EMAIL ?? 'admin@esociety.local',
  };

  return { ...config, ...overrides };
}

export const COOKIE_TOKEN = 'esociety_token';
export const COOKIE_CSRF = 'esociety_csrf';
export const IST_TIMEZONE = 'Asia/Kolkata';
