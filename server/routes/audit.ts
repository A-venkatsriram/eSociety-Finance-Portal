import { Router } from 'express';
import { requireRole } from '../auth.js';
import type { AppContext } from '../context.js';
import { HttpError, isValidDateOnly, pageLimit } from '../utils.js';

export interface AuditLogView {
  id: number;
  user_id: number | null;
  username: string | null;
  full_name: string | null;
  action: string;
  entity_type: string | null;
  entity_id: string | null;
  summary: string | null;
  details: string | null;
  ip_address: string | null;
  user_agent: string | null;
  created_at: string;
}

export function auditRoutes(ctx: AppContext): Router {
  const router = Router();
  router.use(requireRole('ADMIN', 'CHECKER'));

  router.get('/', (req, res, next) => {
    try {
      const conditions: string[] = [];
      const params: unknown[] = [];
      if (typeof req.query.action === 'string' && req.query.action) {
        conditions.push('al.action = ?');
        params.push(req.query.action);
      }
      if (typeof req.query.entity_type === 'string' && req.query.entity_type) {
        conditions.push('al.entity_type = ?');
        params.push(req.query.entity_type);
      }
      if (typeof req.query.from === 'string' && req.query.from) {
        if (!isValidDateOnly(req.query.from)) throw new HttpError(400, 'Invalid from date.', 'VALIDATION_ERROR');
        conditions.push('al.created_at >= ?');
        params.push(`${req.query.from}T00:00:00.000Z`);
      }
      if (typeof req.query.to === 'string' && req.query.to) {
        if (!isValidDateOnly(req.query.to)) throw new HttpError(400, 'Invalid to date.', 'VALIDATION_ERROR');
        conditions.push('al.created_at <= ?');
        params.push(`${req.query.to}T23:59:59.999Z`);
      }
      const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
      const limit = pageLimit(req.query.limit, 100, 250);
      const offset = Math.max(0, Math.trunc(Number(req.query.offset ?? 0)) || 0);

      const totalRow = ctx.db.prepare(`SELECT COUNT(*) AS count FROM audit_logs al ${where}`).get(...params) as {
        count: number;
      };
      const logs = ctx.db
        .prepare(
          `SELECT al.id, al.user_id, al.username, u.full_name, al.action, al.entity_type, al.entity_id,
                  al.summary, al.details, al.ip_address, al.user_agent, al.created_at
           FROM audit_logs al
           LEFT JOIN users u ON u.id = al.user_id
           ${where}
           ORDER BY al.id DESC
           LIMIT ? OFFSET ?`,
        )
        .all(...params, limit, offset) as AuditLogView[];
      const actionRows = ctx.db.prepare('SELECT DISTINCT action FROM audit_logs ORDER BY action').all() as Array<{
        action: string;
      }>;
      res.json({
        logs,
        total: totalRow.count,
        limit,
        offset,
        actions: actionRows.map((row) => row.action),
      });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
