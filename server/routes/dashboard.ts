import { Router } from 'express';
import type { AppContext } from '../context.js';
import { dashboardPayload } from '../report-service.js';
import { isValidPeriod } from '../utils.js';

export function dashboardRoutes(ctx: AppContext): Router {
  const router = Router();

  router.get('/', (req, res, next) => {
    try {
      const raw = typeof req.query.period === 'string' && req.query.period ? req.query.period : undefined;
      if (raw && !isValidPeriod(raw)) {
        res.status(400).json({ error: 'Billing period must be in YYYY-MM format.', code: 'INVALID_PERIOD' });
        return;
      }
      res.json(dashboardPayload(ctx, raw));
    } catch (error) {
      next(error);
    }
  });

  return router;
}
