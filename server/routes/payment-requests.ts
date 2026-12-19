import { Router } from 'express';
import { z } from 'zod';
import { requireRole } from '../auth.js';
import { EXPENSE_CATEGORIES, PAYMENT_MODES } from '../constants.js';
import { nowIso, today, type AppContext, writeAudit } from '../context.js';
import type { SpendingRequestRow } from '../report-service.js';
import type { AuthedRequest } from '../types.js';
import {
  HttpError,
  isValidDateOnly,
  isValidPeriod,
  istDate,
  parseId,
  parseWith,
  periodEndDate,
  periodStartDate,
} from '../utils.js';

const dateOnly = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD format.')
  .refine(isValidDateOnly, 'Enter a valid date.');

const createSchema = z
  .object({
    activity_id: z.number().int().positive().nullable().optional(),
    vendor_name: z.string().trim().min(2, 'Vendor name is required.').max(120),
    invoice_no: z
      .string()
      .trim()
      .min(1, 'Invoice number is required.')
      .max(50)
      .regex(/^[A-Za-z0-9][A-Za-z0-9\-/._]*$/, 'Use letters, numbers, hyphens, dots or slashes only.'),
    invoice_date: dateOnly,
    invoice_amount_paise: z.number().int().positive('Invoice amount must be greater than zero.'),
    request_amount_paise: z.number().int().positive('Request amount must be greater than zero.'),
    category: z.enum(EXPENSE_CATEGORIES),
    description: z.string().trim().max(500).optional().nullable(),
    due_date: dateOnly.optional().nullable(),
  })
  .superRefine((value, issueCtx) => {
    if (value.request_amount_paise > value.invoice_amount_paise) {
      issueCtx.addIssue({
        code: 'custom',
        path: ['request_amount_paise'],
        message: 'Request amount cannot exceed the invoice amount.',
      });
    }
    if (value.due_date && value.due_date < value.invoice_date) {
      issueCtx.addIssue({
        code: 'custom',
        path: ['due_date'],
        message: 'Due date cannot be before the invoice date.',
      });
    }
  });

const decisionSchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT']),
  reason: z.string().trim().max(500).optional().nullable(),
});

const markPaidSchema = z.object({
  paid_on: dateOnly,
  payment_reference: z.string().trim().min(2, 'Payment reference is required.').max(100),
  payment_mode: z.enum(PAYMENT_MODES),
});

const SELECT_PAYMENT = `
  SELECT pr.id, pr.request_no, pr.activity_id, a.title AS activity_title,
         pr.vendor_name, pr.invoice_no, pr.invoice_date, pr.invoice_amount_paise,
         pr.request_amount_paise, pr.category, pr.description, pr.due_date, pr.status,
         pr.paid_at, pr.payment_reference, pr.payment_mode,
         cu.full_name AS created_by_name, au.full_name AS approved_by_name, pu.full_name AS paid_by_name,
         pr.created_by, pr.approved_by, pr.approved_at, pr.rejection_reason,
         pr.paid_by, pr.created_at, pr.updated_at
  FROM payment_requests pr
  LEFT JOIN activities a ON a.id = pr.activity_id
  LEFT JOIN users cu ON cu.id = pr.created_by
  LEFT JOIN users au ON au.id = pr.approved_by
  LEFT JOIN users pu ON pu.id = pr.paid_by
`;

export interface PaymentRequestView extends SpendingRequestRow {
  created_by: number;
  approved_by: number | null;
  approved_at: string | null;
  rejection_reason: string | null;
  paid_by: number | null;
  created_at: string;
  updated_at: string;
}

function getPaymentRequest(ctx: AppContext, id: number): PaymentRequestView {
  const row = ctx.db.prepare(`${SELECT_PAYMENT} WHERE pr.id = ?`).get(id) as PaymentRequestView | undefined;
  if (!row) throw new HttpError(404, 'Payment request not found.', 'PAYMENT_REQUEST_NOT_FOUND');
  return row;
}

function pendingSummary(ctx: AppContext): { count: number; total_paise: number } {
  const row = ctx.db
    .prepare(
      `SELECT COUNT(*) AS count, COALESCE(SUM(request_amount_paise), 0) AS total_paise
       FROM payment_requests WHERE status = 'PENDING_APPROVAL'`,
    )
    .get() as { count: number; total_paise: number };
  return row;
}

export function paymentRequestRoutes(ctx: AppContext): Router {
  const router = Router();

  router.get('/', (req, res, next) => {
    try {
      const conditions: string[] = [];
      const params: unknown[] = [];
      if (typeof req.query.status === 'string' && req.query.status) {
        conditions.push('pr.status = ?');
        params.push(req.query.status);
      }
      if (typeof req.query.month === 'string' && req.query.month) {
        if (!isValidPeriod(req.query.month)) {
          throw new HttpError(400, 'Month must be in YYYY-MM format.', 'VALIDATION_ERROR');
        }
        conditions.push('COALESCE(pr.due_date, pr.invoice_date) BETWEEN ? AND ?');
        params.push(periodStartDate(req.query.month), periodEndDate(req.query.month));
      }
      if (typeof req.query.from === 'string' && req.query.from) {
        if (!isValidDateOnly(req.query.from)) throw new HttpError(400, 'Invalid from date.', 'VALIDATION_ERROR');
        conditions.push('COALESCE(pr.due_date, pr.invoice_date) >= ?');
        params.push(req.query.from);
      }
      if (typeof req.query.to === 'string' && req.query.to) {
        if (!isValidDateOnly(req.query.to)) throw new HttpError(400, 'Invalid to date.', 'VALIDATION_ERROR');
        conditions.push('COALESCE(pr.due_date, pr.invoice_date) <= ?');
        params.push(req.query.to);
      }
      const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
      const rows = ctx.db
        .prepare(
          `${SELECT_PAYMENT} ${where}
           ORDER BY CASE pr.status
             WHEN 'PENDING_APPROVAL' THEN 0 WHEN 'APPROVED' THEN 1 WHEN 'REJECTED' THEN 2
             WHEN 'PAID' THEN 3 ELSE 4 END,
             COALESCE(pr.due_date, pr.invoice_date) ASC, pr.id DESC`,
        )
        .all(...params) as PaymentRequestView[];
      res.json({ requests: rows, pending_summary: pendingSummary(ctx) });
    } catch (error) {
      next(error);
    }
  });

  router.post('/', requireRole('ADMIN', 'MAKER'), (req, res, next) => {
    try {
      const user = (req as AuthedRequest).user!;
      const body = parseWith(createSchema, req.body);

      const duplicate = ctx.db
        .prepare(
          `SELECT id, request_no, status FROM payment_requests
           WHERE vendor_name = ? COLLATE NOCASE AND invoice_no = ? COLLATE NOCASE AND status <> 'REJECTED'
           LIMIT 1`,
        )
        .get(body.vendor_name, body.invoice_no) as { id: number; request_no: string; status: string } | undefined;
      if (duplicate) {
        throw new HttpError(
          409,
          `Invoice ${body.invoice_no} from ${body.vendor_name} is already recorded against ${duplicate.request_no}.`,
          'DUPLICATE_INVOICE',
        );
      }

      if (body.activity_id) {
        const activity = ctx.db
          .prepare('SELECT id, title, type, status, estimated_cost_paise FROM activities WHERE id = ?')
          .get(body.activity_id) as
          | { id: number; title: string; type: string; status: string; estimated_cost_paise: number }
          | undefined;
        if (!activity) {
          throw new HttpError(404, 'The linked activity was not found.', 'ACTIVITY_NOT_FOUND');
        }
        if (activity.type !== 'COST') {
          throw new HttpError(400, 'Only cost activities can be linked to a payment request.', 'ACTIVITY_NOT_COST');
        }
        if (!['APPROVED', 'IN_PROGRESS', 'COMPLETED'].includes(activity.status)) {
          throw new HttpError(
            409,
            'The linked activity must be approved by a checker before payment can be requested against it.',
            'ACTIVITY_NOT_APPROVED',
          );
        }
        const committed = ctx.db
          .prepare(
            `SELECT COALESCE(SUM(request_amount_paise), 0) AS total FROM payment_requests
             WHERE activity_id = ? AND status IN ('PENDING_APPROVAL', 'APPROVED', 'PAID')`,
          )
          .get(activity.id) as { total: number };
        const remaining = activity.estimated_cost_paise - committed.total;
        if (body.request_amount_paise > remaining) {
          throw new HttpError(
            400,
            `This request exceeds the remaining approved budget of the activity (${remaining} paise available).`,
            'ACTIVITY_BUDGET_EXCEEDED',
            { remaining_paise: remaining },
          );
        }
      }

      const prefix = `PAY-${today(ctx).slice(0, 7).replace('-', '')}-`;
      const count = ctx.db
        .prepare('SELECT COUNT(*) AS count FROM payment_requests WHERE request_no LIKE ?')
        .get(`${prefix}%`) as { count: number };
      const requestNo = `${prefix}${String(count.count + 1).padStart(4, '0')}`;
      const timestamp = nowIso(ctx);

      const result = ctx.db
        .prepare(
          `INSERT INTO payment_requests
            (request_no, activity_id, vendor_name, invoice_no, invoice_date, invoice_amount_paise,
             request_amount_paise, category, description, due_date, status, created_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_APPROVAL', ?, ?, ?)`,
        )
        .run(
          requestNo,
          body.activity_id ?? null,
          body.vendor_name,
          body.invoice_no,
          body.invoice_date,
          body.invoice_amount_paise,
          body.request_amount_paise,
          body.category,
          body.description?.trim() || null,
          body.due_date ?? null,
          user.id,
          timestamp,
          timestamp,
        );

      const created = getPaymentRequest(ctx, Number(result.lastInsertRowid));
      writeAudit(ctx, req as AuthedRequest, {
        action: 'PAYMENT_REQUEST_SUBMITTED',
        entityType: 'payment_request',
        entityId: created.id,
        summary: `Submitted ${created.request_no} · ${created.vendor_name} for checker approval`,
        details: {
          request_no: created.request_no,
          vendor_name: created.vendor_name,
          invoice_no: created.invoice_no,
          request_amount_paise: created.request_amount_paise,
          category: created.category,
          activity_id: created.activity_id,
        },
      });
      res.status(201).json({ request: created, message: 'Payment request submitted for checker approval.' });
    } catch (error) {
      next(error);
    }
  });

  router.post('/:id/decision', requireRole('CHECKER'), (req, res, next) => {
    try {
      const user = (req as AuthedRequest).user!;
      const id = parseId(req.params.id, 'payment request id');
      const body = parseWith(decisionSchema, req.body);
      const request = getPaymentRequest(ctx, id);

      if (request.created_by === user.id) {
        throw new HttpError(403, 'You cannot approve or reject a payment request you submitted.', 'MAKER_CHECKER_VIOLATION');
      }
      if (request.status !== 'PENDING_APPROVAL') {
        throw new HttpError(409, 'This payment request has already been reviewed.', 'ALREADY_REVIEWED');
      }
      if (body.decision === 'REJECT' && !body.reason) {
        throw new HttpError(400, 'A rejection reason is required.', 'REASON_REQUIRED');
      }

      const timestamp = nowIso(ctx);
      const newStatus = body.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
      ctx.db
        .prepare(
          `UPDATE payment_requests
           SET status = ?, approved_by = ?, approved_at = ?, rejection_reason = ?, updated_at = ?
           WHERE id = ? AND status = 'PENDING_APPROVAL'`,
        )
        .run(newStatus, user.id, timestamp, body.decision === 'REJECT' ? body.reason ?? null : null, timestamp, id);

      const updated = getPaymentRequest(ctx, id);
      writeAudit(ctx, req as AuthedRequest, {
        action: body.decision === 'APPROVE' ? 'PAYMENT_REQUEST_APPROVED' : 'PAYMENT_REQUEST_REJECTED',
        entityType: 'payment_request',
        entityId: id,
        summary: `${body.decision === 'APPROVE' ? 'Approved' : 'Rejected'} ${request.request_no} · ${request.vendor_name}`,
        details: {
          request_no: request.request_no,
          decision: body.decision,
          reason: body.reason ?? null,
          request_amount_paise: request.request_amount_paise,
          submitted_by: request.created_by,
        },
      });
      res.json({
        request: updated,
        message: body.decision === 'APPROVE' ? 'Payment request approved.' : 'Payment request rejected.',
      });
    } catch (error) {
      next(error);
    }
  });

  router.post('/:id/mark-paid', requireRole('ADMIN', 'MAKER'), (req, res, next) => {
    try {
      const user = (req as AuthedRequest).user!;
      const id = parseId(req.params.id, 'payment request id');
      const body = parseWith(markPaidSchema, req.body);
      const request = getPaymentRequest(ctx, id);
      const asOf = today(ctx);

      if (request.status === 'PENDING_APPROVAL') {
        throw new HttpError(409, 'Checker approval is required before this payment can be marked as paid.', 'APPROVAL_REQUIRED');
      }
      if (request.status !== 'APPROVED') {
        throw new HttpError(409, 'Only approved payment requests can be marked as paid.', 'INVALID_STATUS');
      }
      if (request.approved_by === user.id) {
        throw new HttpError(403, 'The approver cannot also mark this payment as paid.', 'MAKER_CHECKER_VIOLATION');
      }
      if (body.paid_on > asOf) {
        throw new HttpError(400, 'Payment date cannot be in the future.', 'INVALID_PAYMENT_DATE');
      }
      if (body.paid_on < request.invoice_date) {
        throw new HttpError(400, 'Payment date cannot be before the invoice date.', 'INVALID_PAYMENT_DATE');
      }
      if (request.approved_at) {
        const approvalDate = istDate(new Date(request.approved_at));
        if (body.paid_on < approvalDate) {
          throw new HttpError(400, 'Payment date cannot be before the checker approval date.', 'INVALID_PAYMENT_DATE');
        }
      }

      const timestamp = nowIso(ctx);
      ctx.db
        .prepare(
          `UPDATE payment_requests
           SET status = 'PAID', paid_by = ?, paid_at = ?, payment_reference = ?, payment_mode = ?, updated_at = ?
           WHERE id = ? AND status = 'APPROVED'`,
        )
        .run(user.id, body.paid_on, body.payment_reference, body.payment_mode, timestamp, id);

      const updated = getPaymentRequest(ctx, id);
      writeAudit(ctx, req as AuthedRequest, {
        action: 'PAYMENT_MARKED_PAID',
        entityType: 'payment_request',
        entityId: id,
        summary: `Marked ${request.request_no} paid to ${request.vendor_name}`,
        details: {
          request_no: request.request_no,
          vendor_name: request.vendor_name,
          request_amount_paise: request.request_amount_paise,
          paid_on: body.paid_on,
          payment_mode: body.payment_mode,
          payment_reference: body.payment_reference,
        },
      });
      res.json({ request: updated, message: `${request.request_no} marked as paid.` });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
