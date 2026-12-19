import { Router } from 'express';
import { z } from 'zod';
import { requireRole } from '../auth.js';
import { ACTIVITY_CATEGORIES } from '../constants.js';
import { nowIso, type AppContext, writeAudit } from '../context.js';
import type { AuthedRequest } from '../types.js';
import { HttpError, isValidDateOnly, parseId, parseWith } from '../utils.js';

const dateOnly = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD format.')
  .refine(isValidDateOnly, 'Enter a valid date.');

const createSchema = z
  .object({
    title: z.string().trim().min(3, 'Title must be at least 3 characters.').max(120),
    description: z.string().trim().max(1000).optional().nullable(),
    category: z.enum(ACTIVITY_CATEGORIES),
    type: z.enum(['COST', 'NON_COST']),
    estimated_cost_paise: z.number().int().min(0).max(1_000_000_000_00),
    vendor: z.string().trim().max(120).optional().nullable(),
    planned_start: dateOnly.optional().nullable(),
    planned_end: dateOnly.optional().nullable(),
  })
  .superRefine((value, issueCtx) => {
    if (value.type === 'COST' && value.estimated_cost_paise <= 0) {
      issueCtx.addIssue({
        code: 'custom',
        path: ['estimated_cost_paise'],
        message: 'Estimated cost is required for cost activities.',
      });
    }
    if (value.planned_start && value.planned_end && value.planned_start > value.planned_end) {
      issueCtx.addIssue({
        code: 'custom',
        path: ['planned_end'],
        message: 'Planned end date cannot be before the start date.',
      });
    }
  });

const decisionSchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT']),
  reason: z.string().trim().max(500).optional().nullable(),
});

const statusSchema = z.object({
  status: z.enum(['IN_PROGRESS', 'COMPLETED', 'CANCELLED']),
  progress_note: z.string().trim().max(500).optional().nullable(),
  actual_cost_paise: z.number().int().min(0).max(1_000_000_000_00).optional(),
});

export interface ActivityView {
  id: number;
  title: string;
  description: string | null;
  category: string;
  type: 'COST' | 'NON_COST';
  estimated_cost_paise: number;
  actual_cost_paise: number;
  vendor: string | null;
  planned_start: string | null;
  planned_end: string | null;
  status: string;
  progress_note: string | null;
  created_by: number;
  created_by_name: string | null;
  approved_by: number | null;
  approved_by_name: string | null;
  approved_at: string | null;
  rejection_reason: string | null;
  created_at: string;
  updated_at: string;
  committed_paise: number;
  paid_paise: number;
}

const ACTIVITY_SELECT = `
  SELECT a.id, a.title, a.description, a.category, a.type, a.estimated_cost_paise, a.actual_cost_paise,
         a.vendor, a.planned_start, a.planned_end, a.status, a.progress_note,
         a.created_by, cu.full_name AS created_by_name,
         a.approved_by, au.full_name AS approved_by_name, a.approved_at, a.rejection_reason,
         a.created_at, a.updated_at,
         (SELECT COALESCE(SUM(pr.request_amount_paise), 0) FROM payment_requests pr
           WHERE pr.activity_id = a.id AND pr.status IN ('PENDING_APPROVAL', 'APPROVED', 'PAID')) AS committed_paise,
         (SELECT COALESCE(SUM(pr.request_amount_paise), 0) FROM payment_requests pr
           WHERE pr.activity_id = a.id AND pr.status = 'PAID') AS paid_paise
  FROM activities a
  LEFT JOIN users cu ON cu.id = a.created_by
  LEFT JOIN users au ON au.id = a.approved_by
`;

function getActivity(ctx: AppContext, id: number): ActivityView {
  const row = ctx.db.prepare(`${ACTIVITY_SELECT} WHERE a.id = ?`).get(id) as ActivityView | undefined;
  if (!row) throw new HttpError(404, 'Activity not found.', 'ACTIVITY_NOT_FOUND');
  return row;
}

export function activityRoutes(ctx: AppContext): Router {
  const router = Router();

  router.get('/', (req, res, next) => {
    try {
      const status = typeof req.query.status === 'string' && req.query.status ? req.query.status : null;
      const type = typeof req.query.type === 'string' && req.query.type ? req.query.type : null;
      const conditions: string[] = [];
      const params: unknown[] = [];
      if (status) {
        conditions.push('a.status = ?');
        params.push(status);
      }
      if (type) {
        conditions.push('a.type = ?');
        params.push(type);
      }
      const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
      const rows = ctx.db
        .prepare(
          `${ACTIVITY_SELECT} ${where}
           ORDER BY CASE a.status
             WHEN 'PENDING_APPROVAL' THEN 0 WHEN 'IN_PROGRESS' THEN 1 WHEN 'APPROVED' THEN 2
             WHEN 'COMPLETED' THEN 3 WHEN 'REJECTED' THEN 4 ELSE 5 END,
             COALESCE(a.planned_start, substr(a.created_at, 1, 10)) DESC, a.id DESC`,
        )
        .all(...params) as ActivityView[];
      res.json({ activities: rows });
    } catch (error) {
      next(error);
    }
  });

  router.post('/', requireRole('ADMIN', 'MAKER'), (req, res, next) => {
    try {
      const user = (req as AuthedRequest).user!;
      const body = parseWith(createSchema, req.body);
      const timestamp = nowIso(ctx);
      const estimated = body.type === 'COST' ? body.estimated_cost_paise : 0;
      const result = ctx.db
        .prepare(
          `INSERT INTO activities
            (title, description, category, type, estimated_cost_paise, actual_cost_paise, vendor,
             planned_start, planned_end, status, created_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, 'PENDING_APPROVAL', ?, ?, ?)`,
        )
        .run(
          body.title,
          body.description?.trim() || null,
          body.category,
          body.type,
          estimated,
          body.vendor?.trim() || null,
          body.planned_start ?? null,
          body.planned_end ?? null,
          user.id,
          timestamp,
          timestamp,
        );
      const created = getActivity(ctx, Number(result.lastInsertRowid));
      writeAudit(ctx, req as AuthedRequest, {
        action: 'ACTIVITY_SUBMITTED',
        entityType: 'activity',
        entityId: created.id,
        summary: `Submitted activity “${created.title}” for checker approval`,
        details: {
          title: created.title,
          type: created.type,
          category: created.category,
          estimated_cost_paise: created.estimated_cost_paise,
        },
      });
      res.status(201).json({ activity: created, message: 'Activity submitted for checker approval.' });
    } catch (error) {
      next(error);
    }
  });

  router.post('/:id/decision', requireRole('CHECKER'), (req, res, next) => {
    try {
      const user = (req as AuthedRequest).user!;
      const id = parseId(req.params.id, 'activity id');
      const body = parseWith(decisionSchema, req.body);
      const activity = getActivity(ctx, id);

      if (activity.created_by === user.id) {
        throw new HttpError(403, 'You cannot approve or reject an activity you submitted.', 'MAKER_CHECKER_VIOLATION');
      }
      if (activity.status !== 'PENDING_APPROVAL') {
        throw new HttpError(409, 'This activity has already been reviewed.', 'ALREADY_REVIEWED');
      }
      if (body.decision === 'REJECT' && !body.reason) {
        throw new HttpError(400, 'A rejection reason is required.', 'REASON_REQUIRED');
      }

      const timestamp = nowIso(ctx);
      const newStatus = body.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
      ctx.db
        .prepare(
          `UPDATE activities
           SET status = ?, approved_by = ?, approved_at = ?, rejection_reason = ?, updated_at = ?
           WHERE id = ? AND status = 'PENDING_APPROVAL'`,
        )
        .run(newStatus, user.id, timestamp, body.decision === 'REJECT' ? body.reason ?? null : null, timestamp, id);

      const updated = getActivity(ctx, id);
      writeAudit(ctx, req as AuthedRequest, {
        action: body.decision === 'APPROVE' ? 'ACTIVITY_APPROVED' : 'ACTIVITY_REJECTED',
        entityType: 'activity',
        entityId: id,
        summary: `${body.decision === 'APPROVE' ? 'Approved' : 'Rejected'} activity “${activity.title}”`,
        details: {
          title: activity.title,
          decision: body.decision,
          reason: body.reason ?? null,
          submitted_by: activity.created_by,
        },
      });
      res.json({
        activity: updated,
        message: body.decision === 'APPROVE' ? 'Activity approved.' : 'Activity rejected.',
      });
    } catch (error) {
      next(error);
    }
  });

  router.patch('/:id/status', requireRole('ADMIN', 'MAKER'), (req, res, next) => {
    try {
      const id = parseId(req.params.id, 'activity id');
      const body = parseWith(statusSchema, req.body);
      const activity = getActivity(ctx, id);

      const allowed: Record<string, string[]> = {
        APPROVED: ['IN_PROGRESS', 'COMPLETED', 'CANCELLED'],
        IN_PROGRESS: ['COMPLETED', 'CANCELLED'],
      };
      if (!allowed[activity.status]?.includes(body.status)) {
        throw new HttpError(
          409,
          `Cannot move an activity from ${activity.status.replace(/_/g, ' ').toLowerCase()} to ${body.status.replace(/_/g, ' ').toLowerCase()}.`,
          'INVALID_TRANSITION',
        );
      }
      if (body.status === 'CANCELLED' && !body.progress_note) {
        throw new HttpError(400, 'Please provide a note explaining why the activity is being cancelled.', 'NOTE_REQUIRED');
      }
      if (body.status === 'IN_PROGRESS' && activity.status !== 'APPROVED') {
        throw new HttpError(409, 'Only approved activities can be started.', 'INVALID_TRANSITION');
      }

      const actualCost =
        activity.type === 'COST'
          ? body.actual_cost_paise !== undefined
            ? body.actual_cost_paise
            : activity.actual_cost_paise
          : 0;
      const timestamp = nowIso(ctx);
      ctx.db
        .prepare(
          `UPDATE activities
           SET status = ?, progress_note = COALESCE(?, progress_note), actual_cost_paise = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(body.status, body.progress_note?.trim() || null, actualCost, timestamp, id);

      const updated = getActivity(ctx, id);
      writeAudit(ctx, req as AuthedRequest, {
        action: 'ACTIVITY_UPDATED',
        entityType: 'activity',
        entityId: id,
        summary: `Activity “${activity.title}” moved to ${body.status}`,
        details: {
          title: activity.title,
          previous_status: activity.status,
          new_status: body.status,
          progress_note: body.progress_note ?? null,
          actual_cost_paise: actualCost,
        },
      });
      res.json({ activity: updated, message: `Activity marked ${body.status.replace(/_/g, ' ').toLowerCase()}.` });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
