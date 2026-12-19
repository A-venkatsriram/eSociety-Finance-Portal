import os from 'node:os';
import path from 'node:path';
import type { Express } from 'express';
import request from 'supertest';
import { createApp } from '../app.js';
import { loadConfig, type AppConfig } from '../config.js';
import { ensureDefaultSettings, type AppContext } from '../context.js';
import { openDatabase, type Db } from '../db.js';
import type { Mailer } from '../mailer.js';
import { hashPassword, signAuthToken, type AuthUser, type Role } from '../security.js';
import { seedDatabase } from '../seed.js';

export const TEST_PII_KEY = Buffer.alloc(32, 7).toString('base64');
export const TEST_JWT_SECRET = 'test-jwt-secret-0123456789-abcdefghijklmnopqrstuvwxyz';
export const DEFAULT_TEST_NOW = '2026-12-18T06:00:00.000Z'; // 11:30 IST
export const USER_PASSWORD = 'Passw0rd!2026';

export type Agent = ReturnType<typeof request.agent>;

export interface TestUser extends AuthUser {
  password: string;
}

export interface TestHarness {
  app: Express;
  db: Db;
  ctx: AppContext;
  config: AppConfig;
  setNow(iso: string): void;
  nowIso(): string;
  close(): void;
}

export interface HarnessOptions {
  now?: string;
  seed?: boolean;
  config?: Partial<AppConfig>;
  mailer?: Mailer;
}

/** Builds an isolated in-memory app with an injectable clock. */
export function createHarness(options: HarnessOptions = {}): TestHarness {
  const clock = { value: new Date(options.now ?? DEFAULT_TEST_NOW) };
  const configOverrides: Partial<AppConfig> = {
    nodeEnv: 'test',
    jwtSecret: TEST_JWT_SECRET,
    piiKey: TEST_PII_KEY,
    cookieSecure: false,
    bcryptRounds: 4,
    mailTransport: 'silent',
    mailFrom: 'eSociety Test <no-reply@esociety.test>',
    metricsToken: '',
    schedulerEnabled: false,
    logDir: path.join(os.tmpdir(), 'esociety-test-logs'),
    logToFile: false,
    serveStatic: false,
    seedDemoData: false,
    databasePath: ':memory:',
    now: () => clock.value,
    ...options.config,
  };

  const db = openDatabase(':memory:');
  ensureDefaultSettings(db, clock.value.toISOString());

  // seedDatabase needs a fully resolved config; build one from the same overrides.
  const seedConfig = loadConfig(configOverrides);
  if (options.seed) seedDatabase(db, seedConfig);

  const { app, ctx, config } = createApp({
    db,
    config: configOverrides,
    context: options.mailer ? { mailer: options.mailer } : {},
  });

  return {
    app,
    db,
    ctx,
    config,
    setNow(iso: string) {
      clock.value = new Date(iso);
    },
    nowIso() {
      return clock.value.toISOString();
    },
    close() {
      db.close();
    },
  };
}

/** Inserts a user directly, bypassing the admin API, with a known password. */
export function createUser(
  h: TestHarness,
  username: string,
  role: Role,
  password = USER_PASSWORD,
  isActive = true,
): TestUser {
  const timestamp = h.nowIso();
  const fullName = `${username[0]!.toUpperCase()}${username.slice(1)} Tester`;
  const result = h.db
    .prepare(
      `INSERT INTO users (username, password_hash, full_name, email_enc, role, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      username,
      hashPassword(password, h.config.bcryptRounds),
      fullName,
      h.ctx.cipher.encrypt(`${username}@example.test`),
      role,
      isActive ? 1 : 0,
      timestamp,
      timestamp,
    );
  return { id: Number(result.lastInsertRowid), username, full_name: fullName, role, password };
}

export interface StaffFixture {
  admin: TestUser;
  maker: TestUser;
  checker: TestUser;
}

/** Minimal staff: one admin, one maker and one checker. */
export function createStaff(h: TestHarness): StaffFixture {
  return {
    admin: createUser(h, 'admin', 'ADMIN'),
    maker: createUser(h, 'maker', 'MAKER'),
    checker: createUser(h, 'checker', 'CHECKER'),
  };
}

export interface LoggedIn {
  agent: Agent;
  csrf: string;
  res: request.Response;
}

/** Signs in through the real API using a cookie-holding supertest agent. */
export async function login(
  app: Express,
  username: string,
  password = USER_PASSWORD,
): Promise<LoggedIn> {
  const agent = request.agent(app);
  const res = await agent.post('/api/auth/login').send({ username, password });
  return { agent, csrf: (res.body?.csrfToken as string) ?? '', res };
}

/** Adds the CSRF header that cookie-authenticated writes require. */
export function withCsrf(test: request.Test, csrf: string): request.Test {
  return test.set('X-CSRF-Token', csrf);
}

/** Creates a bearer token without going through the login endpoint. */
export function bearerFor(h: TestHarness, user: Pick<TestUser, 'id'>, expiresIn = '1h'): string {
  const row = h.db
    .prepare('SELECT id, username, full_name, role, password_changed_at FROM users WHERE id = ?')
    .get(user.id) as
    | { id: number; username: string; full_name: string; role: Role; password_changed_at: string | null }
    | undefined;
  if (!row) throw new Error(`Test user ${user.id} not found`);
  const token = signAuthToken(
    { id: row.id, username: row.username, full_name: row.full_name, role: row.role },
    h.config.jwtSecret,
    expiresIn,
    row.password_changed_at,
  );
  return `Bearer ${token}`;
}

export interface FamilyInput {
  unit_no: string;
  family_name: string;
  primary_contact: string;
  email: string;
  phone: string;
  members_count: number;
  occupancy: 'OWNER' | 'TENANT';
  move_in_date: string;
}

export function familyInput(overrides: Partial<FamilyInput> = {}): FamilyInput {
  return {
    unit_no: 'A-101',
    family_name: 'The Sharma Family',
    primary_contact: 'Aarav Sharma',
    email: 'aarav.sharma@example.test',
    phone: '+91 98765 43210',
    members_count: 3,
    occupancy: 'OWNER',
    move_in_date: '2024-05-01',
    ...overrides,
  };
}

/** Onboards a family through the API as an admin and returns the created view. */
export async function onboardFamily(
  loggedIn: LoggedIn,
  overrides: Partial<FamilyInput> = {},
): Promise<Record<string, unknown> & { id: number; unit_no: string; billing_start_period: string }> {
  const res = await withCsrf(loggedIn.agent.post('/api/families'), loggedIn.csrf).send(familyInput(overrides));
  if (res.status !== 201) {
    throw new Error(`Family onboarding failed (${res.status}): ${JSON.stringify(res.body)}`);
  }
  return res.body.family;
}

/** Simple outbox mailer for reminder tests. */
export function createFakeMailer(
  behaviour?: (message: { to: string; subject: string; text: string }) => 'SENT' | 'LOGGED' | 'FAILED' | Error,
): { mailer: Mailer; sent: Array<{ to: string; subject: string; text: string }>; failFor: Set<string> } {
  const sent: Array<{ to: string; subject: string; text: string }> = [];
  const failFor = new Set<string>();
  const mailer: Mailer = {
    async send(message) {
      sent.push(message);
      if (failFor.has(message.to)) return { status: 'FAILED', error: 'Simulated delivery failure' };
      if (behaviour) {
        const outcome = behaviour(message);
        if (outcome instanceof Error) return { status: 'FAILED', error: outcome.message };
        return { status: outcome };
      }
      return { status: 'SENT' };
    },
  };
  return { mailer, sent, failFor };
}
