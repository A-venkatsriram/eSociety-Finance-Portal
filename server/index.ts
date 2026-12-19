import 'dotenv/config';
import nodeCron, { type ScheduledTask } from 'node-cron';
import { createApp } from './app.js';
import { loadConfig, IST_TIMEZONE } from './config.js';
import { ensureDefaultSettings, writeAudit } from './context.js';
import { openDatabase } from './db.js';
import { runReminders } from './maintenance-service.js';
import { createLogger } from './logger.js';
import { passwordViolations } from './security.js';
import { createBootstrapAdmin, seedDatabase } from './seed.js';
import { monthLabel } from './utils.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = createLogger(config);
  const db = openDatabase(config.databasePath);
  ensureDefaultSettings(db, config.now().toISOString());

  const users = db.prepare('SELECT COUNT(*) AS count FROM users').get() as { count: number };
  if (users.count === 0) {
    if (config.seedDemoData) {
      const result = seedDatabase(db, config);
      logger.info('Demo data seeded', { counts: result.counts, as_of: result.as_of });
      logger.warn('Demo accounts are active (admin / maker / checker). Change their passwords before real use.');
    } else if (config.adminPassword) {
      const problems = passwordViolations(config.adminPassword);
      if (problems.length > 0) {
        throw new Error(`ADMIN_PASSWORD is too weak: it needs ${problems.join(', ')}.`);
      }
      createBootstrapAdmin(db, config, {
        username: config.adminUsername,
        password: config.adminPassword,
        fullName: config.adminFullName,
        email: config.adminEmail,
      });
      logger.info('Bootstrap administrator created', { username: config.adminUsername });
    } else {
      throw new Error(
        'No users exist. Set ADMIN_PASSWORD to bootstrap an administrator, or set SEED_DEMO_DATA=true to load demo data.',
      );
    }
  }

  const { app, ctx } = createApp({ db, config });
  let reminderTask: ScheduledTask | null = null;

  const runScheduledReminders = async (trigger: 'startup' | 'cron'): Promise<void> => {
    try {
      const result = await runReminders(ctx);
      if (result.skipped) {
        if (trigger === 'cron') {
          ctx.logger.info('Scheduled reminder check skipped', { date: result.date, reason: result.reason });
        }
        return;
      }
      writeAudit(ctx, null, {
        action: 'REMINDERS_RUN',
        entityType: 'reminder',
        username: 'system',
        summary: `Scheduled reminder run for ${monthLabel(result.period)} (${trigger}): ${result.reminders_created} generated`,
        details: { ...result, trigger },
      });
      ctx.logger.info('Scheduled reminder run completed', { trigger, ...result });
    } catch (error) {
      ctx.logger.error('Scheduled reminder run failed', { trigger, error: (error as Error).message });
    }
  };

  if (config.schedulerEnabled) {
    if (!nodeCron.validate(config.reminderCron)) {
      throw new Error(`REMINDER_CRON is not a valid cron expression: ${config.reminderCron}`);
    }
    reminderTask = nodeCron.schedule(config.reminderCron, () => runScheduledReminders('cron'), {
      timezone: IST_TIMEZONE,
      name: 'maintenance-reminders',
      noOverlap: true,
    });
    ctx.logger.info('Reminder scheduler started', { cron: config.reminderCron, timezone: IST_TIMEZONE });
  }

  const server = app.listen(config.port, () => {
    ctx.logger.info('eSociety server listening', {
      port: config.port,
      env: config.nodeEnv,
      database: config.databasePath,
      static: config.serveStatic,
      scheduler: config.schedulerEnabled,
    });
    if (config.schedulerEnabled) {
      // If the process restarted inside the 5th–10th window, catch up on today's reminders (idempotent).
      void runScheduledReminders('startup');
    }
  });

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    ctx.logger.info('Shutdown signal received', { signal });
    const force = setTimeout(() => {
      ctx.logger.error('Graceful shutdown timed out; forcing exit');
      process.exit(1);
    }, 10_000);
    force.unref();
    try {
      reminderTask?.stop();
    } catch {
      // Ignore scheduler stop errors during shutdown.
    }
    server.close(() => {
      try {
        db.pragma('wal_checkpoint(TRUNCATE)');
        db.close();
      } catch (error) {
        ctx.logger.error('Error closing database', { error: (error as Error).message });
      }
      ctx.logger.info('Shutdown complete');
      clearTimeout(force);
      process.exit(0);
    });
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('unhandledRejection', (reason) => {
    ctx.logger.error('Unhandled promise rejection', { error: reason instanceof Error ? reason.message : String(reason) });
  });
  process.on('uncaughtException', (error) => {
    ctx.logger.error('Uncaught exception', { error: error.message, stack: error.stack });
    shutdown('uncaughtException');
  });
}

main().catch((error) => {
  console.error('[esociety] Fatal startup error:', error instanceof Error ? error.message : error);
  process.exit(1);
});
