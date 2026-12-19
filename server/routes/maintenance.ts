import { Router } from 'express';
import { z } from 'zod';
import { requireRole } from '../auth.js';
import { PAYMENT_MODES } from '../constants.js';
import { getSettings, today, type AppContext, writeAudit } from '../context.js';
import {
  getDueRows,
  getReminderWindow,
  listReminders,
  recordMaintenancePayment,
  runReminders,
  summarizeDues,
} from '../maintenance-service.js';
import type { AuthedRequest } from '../types.js';
import {
  asyncHandler,
  formatDateLong,
  HttpError,
  isValidDateOnly,
  isValidPeriod,
  monthLabel,
  monthLongLabel,
  parseWith,
  periodDueDate,
  periodOf,
} from '../utils.js';

const dateOnly = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD format.')
  .refine(isValidDateOnly, 'Enter a valid date.');

const paymentSchema = z.object({
  family_id: z.number().int().positive(),
  period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Period must be YYYY-MM.'),
  amount_paise: z.number().int().positive('Amount must be greater than zero.').max(1_000_000_000_00),
  paid_on: dateOnly,
  mode: z.enum(PAYMENT_MODES),
  reference: z.string().trim().max(100).optional().nullable(),
  notes: z.string().trim().max(500).optional().nullable(),
});

function resolvePeriod(ctx: AppContext, raw: unknown): string {
  const current = periodOf(today(ctx));
  if (raw === undefined || raw === null || raw === '') return current;
  if (typeof raw !== 'string' || !isValidPeriod(raw)) {
    throw new HttpError(400, 'Billing period must be in YYYY-MM format.', 'INVALID_PERIOD');
  }
  if (raw > current) {
    throw new HttpError(400, 'Future billing periods are not available.', 'INVALID_PERIOD');
  }
  return raw;
}

export function maintenanceRoutes(ctx: AppContext): Router {
  const router = Router();

  router.get('/', (req, res, next) => {
    try {
      const period = resolvePeriod(ctx, req.query.period);
      const rows = getDueRows(ctx, period);
      const summary = summarizeDues(rows);
      const settings = getSettings(ctx.db);
      res.json({
        period,
        period_label: monthLabel(period),
        month_long_label: monthLongLabel(period),
        due_date: periodDueDate(period, settings.due_day),
        due_date_label: formatDateLong(periodDueDate(period, settings.due_day)),
        fine_paise: settings.fine_paise,
        rows,
        summary,
        reminder_window: getReminderWindow(ctx),
      });
    } catch (error) {
      next(error);
    }
  });

  router.post('/payments', requireRole('ADMIN', 'MAKER'), (req, res, next) => {
    try {
      const user = (req as AuthedRequest).user!;
      const body = parseWith(paymentSchema, req.body);
      const payment = recordMaintenancePayment(ctx, body, user.id);
      writeAudit(ctx, req as AuthedRequest, {
        action: 'PAYMENT_RECORDED',
        entityType: 'maintenance_payment',
        entityId: payment.id,
        summary: `Receipt ${payment.receipt_no} · ${payment.unit_no} · ${monthLabel(payment.period)}`,
        details: {
          receipt_no: payment.receipt_no,
          family_id: payment.family_id,
          unit_no: payment.unit_no,
          period: payment.period,
          amount_paise: payment.amount_paise,
          base_component_paise: payment.base_component_paise,
          fine_component_paise: payment.fine_component_paise,
          mode: payment.mode,
          paid_on: payment.paid_on,
        },
      });
      res.status(201).json({
        payment,
        due: payment.due,
        message: `Payment recorded. Receipt ${payment.receipt_no} issued to ${payment.unit_no}.`,
      });
    } catch (error) {
      next(error);
    }
  });

  router.get('/reminders', (req, res, next) => {
    try {
      const period = resolvePeriod(ctx, req.query.period);
      res.json({
        period,
        reminders: listReminders(ctx, period),
        reminder_window: getReminderWindow(ctx),
      });
    } catch (error) {
      next(error);
    }
  });

  router.post(
    '/reminders/run',
    requireRole('ADMIN', 'MAKER'),
    asyncHandler(async (req, res) => {
      const result = await runReminders(ctx);
      const window = getReminderWindow(ctx);
      if (result.skipped) {
        throw new HttpError(409, result.reason ?? 'Reminder window is closed today.', 'REMINDER_WINDOW_CLOSED', {
          window,
        });
      }
      writeAudit(ctx, req as AuthedRequest, {
        action: 'REMINDERS_RUN',
        entityType: 'reminder',
        summary: `Reminder run for ${monthLabel(result.period)}: ${result.reminders_created} generated`,
        details: { ...result },
      });
      const reminders = listReminders(ctx, result.period).slice(0, 50);
      const summary = getDueRows(ctx, result.period);
      res.json({
        result,
        reminders,
        reminder_window: window,
        summary: summarizeDues(summary),
        message: result.reminders_created > 0
          ? `${result.reminders_created} reminder${result.reminders_created === 1 ? '' : 's'} generated.`
          : 'No new reminders were required for today.',
      });
    }),
  );

  return router;
}
