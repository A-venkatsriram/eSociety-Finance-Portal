import { Router } from 'express';
import { today, type AppContext } from '../context.js';
import {
  defaultersReport,
  inwardReport,
  monthlyPayablesReport,
  yearlySpendingReport,
  yoyReport,
} from '../report-service.js';
import { financialYearForDate, HttpError, periodOf } from '../utils.js';

function queryString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

export function reportRoutes(ctx: AppContext): Router {
  const router = Router();
  const defaultFrom = () => financialYearForDate(today(ctx)).startDate;

  router.get('/inward', (req, res, next) => {
    try {
      const from = queryString(req.query.from) ?? defaultFrom();
      const to = queryString(req.query.to) ?? today(ctx);
      const rawFamily = queryString(req.query.family_id);
      let familyId: number | null = null;
      if (rawFamily !== undefined) {
        const n = Number(rawFamily);
        if (!Number.isInteger(n) || n <= 0) {
          throw new HttpError(400, 'Invalid family filter.', 'VALIDATION_ERROR');
        }
        familyId = n;
      }
      res.json(inwardReport(ctx, { from, to, family_id: familyId }));
    } catch (error) {
      next(error);
    }
  });

  router.get('/defaulters', (req, res, next) => {
    try {
      const from = queryString(req.query.from) ?? defaultFrom();
      const to = queryString(req.query.to) ?? today(ctx);
      res.json(defaultersReport(ctx, { from, to }));
    } catch (error) {
      next(error);
    }
  });

  router.get('/yearly-spending', (req, res, next) => {
    try {
      const fy = queryString(req.query.fy) ?? financialYearForDate(today(ctx)).label;
      res.json(yearlySpendingReport(ctx, fy));
    } catch (error) {
      next(error);
    }
  });

  router.get('/yoy', (req, res, next) => {
    try {
      const raw = queryString(req.query.years);
      const years = raw === undefined ? 6 : Number(raw);
      if (!Number.isInteger(years) || years < 1 || years > 6) {
        throw new HttpError(400, 'Years must be a whole number between 1 and 6.', 'VALIDATION_ERROR');
      }
      res.json(yoyReport(ctx, years));
    } catch (error) {
      next(error);
    }
  });

  router.get('/monthly-payables', (req, res, next) => {
    try {
      const month = queryString(req.query.month) ?? periodOf(today(ctx));
      res.json(monthlyPayablesReport(ctx, month));
    } catch (error) {
      next(error);
    }
  });

  return router;
}
