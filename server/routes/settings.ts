import { Router } from 'express';
import { z } from 'zod';
import { requireRole } from '../auth.js';
import { getSettings, nowIso, setSetting, today, type AppContext, writeAudit } from '../context.js';
import { applyMaintenanceRate, computeBudget } from '../maintenance-service.js';
import type { AuthedRequest } from '../types.js';
import { formatINR, parseWith, periodOf } from '../utils.js';

const budgetSchema = z.object({
  corpus_funds_paise: z.number().int().min(0).max(1_000_000_000_000_00),
  cash_in_hand_paise: z.number().int().min(0).max(1_000_000_000_000_00),
  planned_annual_expenses_paise: z.number().int().min(0).max(1_000_000_000_000_00),
});

const generalSchema = z.object({
  society_name: z.string().trim().min(2, 'Society name is required.').max(100),
});

const rateSchema = z.object({
  monthly_maintenance_paise: z
    .number()
    .int()
    .min(1, 'Monthly maintenance must be greater than zero.')
    .max(10_000_000_00, 'Monthly maintenance amount is too large.'),
});

export function settingsRoutes(ctx: AppContext): Router {
  const router = Router();

  const publicSettings = () => {
    const s = getSettings(ctx.db);
    return {
      society_name: s.society_name,
      monthly_maintenance_paise: s.monthly_maintenance_paise,
      fine_paise: s.fine_paise,
      due_day: s.due_day,
      reminder_start_day: s.reminder_start_day,
      reminder_end_day: s.reminder_end_day,
      financial_year_start_month: s.financial_year_start_month,
      currency: 'INR',
    };
  };

  router.get('/', (_req, res) => {
    res.json({ settings: publicSettings() });
  });

  router.get('/budget', requireRole('ADMIN'), (_req, res) => {
    res.json({ budget: computeBudget(ctx), settings: publicSettings() });
  });

  router.put('/budget', requireRole('ADMIN'), (req, res, next) => {
    try {
      const body = parseWith(budgetSchema, req.body);
      const timestamp = nowIso(ctx);
      const tx = ctx.db.transaction(() => {
        setSetting(ctx.db, 'corpus_funds_paise', String(body.corpus_funds_paise), timestamp);
        setSetting(ctx.db, 'cash_in_hand_paise', String(body.cash_in_hand_paise), timestamp);
        setSetting(ctx.db, 'planned_annual_expenses_paise', String(body.planned_annual_expenses_paise), timestamp);
      });
      tx();
      const budget = computeBudget(ctx);
      writeAudit(ctx, req as AuthedRequest, {
        action: 'BUDGET_UPDATED',
        entityType: 'settings',
        entityId: 'budget',
        summary: 'Updated annual budget assumptions',
        details: {
          corpus_funds_paise: body.corpus_funds_paise,
          cash_in_hand_paise: body.cash_in_hand_paise,
          planned_annual_expenses_paise: body.planned_annual_expenses_paise,
          suggested_monthly_paise: budget.suggested_monthly_paise,
        },
      });
      res.json({ budget, message: 'Budget assumptions saved. Review the suggested maintenance amount below.' });
    } catch (error) {
      next(error);
    }
  });

  router.put('/general', requireRole('ADMIN'), (req, res, next) => {
    try {
      const body = parseWith(generalSchema, req.body);
      setSetting(ctx.db, 'society_name', body.society_name, nowIso(ctx));
      writeAudit(ctx, req as AuthedRequest, {
        action: 'SETTINGS_UPDATED',
        entityType: 'settings',
        entityId: 'general',
        summary: `Society name updated to “${body.society_name}”`,
        details: { society_name: body.society_name },
      });
      res.json({ settings: publicSettings(), message: 'Society profile updated.' });
    } catch (error) {
      next(error);
    }
  });

  router.post('/maintenance-rate', requireRole('ADMIN'), (req, res, next) => {
    try {
      const body = parseWith(rateSchema, req.body);
      const result = applyMaintenanceRate(ctx, body.monthly_maintenance_paise);
      const budget = computeBudget(ctx);
      writeAudit(ctx, req as AuthedRequest, {
        action: 'MAINTENANCE_RATE_APPLIED',
        entityType: 'settings',
        entityId: 'monthly_maintenance_paise',
        summary: `Monthly maintenance set to ${formatINR(body.monthly_maintenance_paise)} from ${periodOf(today(ctx))}`,
        details: {
          monthly_maintenance_paise: body.monthly_maintenance_paise,
          updated_current_dues: result.updated_current_dues,
        },
      });
      res.json({
        budget,
        settings: publicSettings(),
        updated_current_dues: result.updated_current_dues,
        message:
          result.updated_current_dues > 0
            ? `Monthly maintenance set to ${formatINR(body.monthly_maintenance_paise)}. ${result.updated_current_dues} unpaid current-month due${result.updated_current_dues === 1 ? '' : 's'} re-rated; future months will use the new rate.`
            : `Monthly maintenance set to ${formatINR(body.monthly_maintenance_paise)}. Future billing cycles will use the new rate.`,
      });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
