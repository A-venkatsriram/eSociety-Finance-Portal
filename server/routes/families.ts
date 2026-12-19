import { Router } from 'express';
import { z } from 'zod';
import { getSettings, nowIso, today, type AppContext, writeAudit } from '../context.js';
import { requireRole } from '../auth.js';
import { OCCUPANCY_TYPES } from '../constants.js';
import type { AuthedRequest } from '../types.js';
import { firstBillingPeriod, HttpError, isValidDateOnly, parseId, parseWith } from '../utils.js';

const dateOnly = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD format.')
  .refine(isValidDateOnly, 'Enter a valid date.');

const familySchema = z.object({
  unit_no: z
    .string()
    .trim()
    .min(1, 'Unit number is required.')
    .max(20, 'Unit number is too long.')
    .regex(/^[A-Za-z0-9][A-Za-z0-9\-/ ]*$/, 'Use letters, numbers, hyphens or slashes only.'),
  family_name: z.string().trim().min(2, 'Family name is required.').max(120),
  primary_contact: z.string().trim().min(2, 'Primary contact is required.').max(120),
  email: z.string().trim().email('Enter a valid email address.').max(254),
  phone: z
    .string()
    .trim()
    .min(7, 'Enter a valid phone number.')
    .max(20)
    .regex(/^[0-9+\-()\s]+$/, 'Phone can contain digits, spaces, +, -, and parentheses.'),
  members_count: z.number().int().min(1).max(30),
  occupancy: z.enum(OCCUPANCY_TYPES),
  move_in_date: dateOnly.nullable().optional(),
});

const statusSchema = z.object({ is_active: z.boolean() });

interface FamilyRow {
  id: number;
  unit_no: string;
  family_name: string;
  primary_contact: string;
  email_enc: string;
  phone_enc: string;
  members_count: number;
  occupancy: string;
  move_in_date: string | null;
  billing_start_period: string;
  is_active: number;
  created_at: string;
  updated_at: string;
}

interface FamilyView {
  id: number;
  unit_no: string;
  family_name: string;
  primary_contact: string;
  email: string;
  phone: string;
  members_count: number;
  occupancy: string;
  move_in_date: string | null;
  billing_start_period: string;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

function toView(ctx: AppContext, row: FamilyRow): FamilyView {
  let email = '';
  let phone = '';
  try {
    email = ctx.cipher.decrypt(row.email_enc);
  } catch {
    ctx.logger.error('Unable to decrypt family email', { family_id: row.id });
  }
  try {
    phone = ctx.cipher.decrypt(row.phone_enc);
  } catch {
    ctx.logger.error('Unable to decrypt family phone', { family_id: row.id });
  }
  return {
    id: row.id,
    unit_no: row.unit_no,
    family_name: row.family_name,
    primary_contact: row.primary_contact,
    email,
    phone,
    members_count: row.members_count,
    occupancy: row.occupancy,
    move_in_date: row.move_in_date,
    billing_start_period: row.billing_start_period,
    is_active: row.is_active === 1,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function getFamily(ctx: AppContext, id: number): FamilyRow {
  const row = ctx.db.prepare('SELECT * FROM families WHERE id = ?').get(id) as FamilyRow | undefined;
  if (!row) throw new HttpError(404, 'Family not found.', 'FAMILY_NOT_FOUND');
  return row;
}

export function familyRoutes(ctx: AppContext): Router {
  const router = Router();

  router.get('/', (_req, res) => {
    const rows = ctx.db.prepare('SELECT * FROM families ORDER BY unit_no COLLATE NOCASE').all() as FamilyRow[];
    res.json({
      families: rows.map((row) => toView(ctx, row)),
      total: rows.length,
      active: rows.filter((row) => row.is_active === 1).length,
    });
  });

  router.post('/', requireRole('ADMIN', 'MAKER'), (req, res, next) => {
    try {
      const body = parseWith(familySchema, req.body);
      const settings = getSettings(ctx.db);
      const exists = ctx.db.prepare('SELECT id FROM families WHERE unit_no = ?').get(body.unit_no) as
        | { id: number }
        | undefined;
      if (exists) {
        throw new HttpError(409, `Unit ${body.unit_no} is already registered.`, 'UNIT_EXISTS');
      }
      const timestamp = nowIso(ctx);
      const billingStart = firstBillingPeriod(today(ctx), settings.due_day);
      const result = ctx.db
        .prepare(
          `INSERT INTO families
            (unit_no, family_name, primary_contact, email_enc, phone_enc, members_count, occupancy,
             move_in_date, billing_start_period, is_active, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        )
        .run(
          body.unit_no.toUpperCase(),
          body.family_name,
          body.primary_contact,
          ctx.cipher.encrypt(body.email),
          ctx.cipher.encrypt(body.phone),
          body.members_count,
          body.occupancy,
          body.move_in_date ?? null,
          billingStart,
          timestamp,
          timestamp,
        );
      const created = getFamily(ctx, Number(result.lastInsertRowid));
      writeAudit(ctx, req as AuthedRequest, {
        action: 'FAMILY_ONBOARDED',
        entityType: 'family',
        entityId: created.id,
        summary: `Onboarded unit ${created.unit_no}`,
        details: { unit_no: created.unit_no, billing_start_period: created.billing_start_period, members_count: created.members_count },
      });
      res.status(201).json({
        family: toView(ctx, created),
        message: `${created.unit_no} onboarded. Billing starts ${created.billing_start_period}.`,
      });
    } catch (error) {
      next(error);
    }
  });

  router.put('/:id', requireRole('ADMIN', 'MAKER'), (req, res, next) => {
    try {
      const id = parseId(req.params.id, 'family id');
      const existing = getFamily(ctx, id);
      const body = parseWith(familySchema, req.body);
      const duplicate = ctx.db
        .prepare('SELECT id FROM families WHERE unit_no = ? AND id <> ?')
        .get(body.unit_no, id) as { id: number } | undefined;
      if (duplicate) {
        throw new HttpError(409, `Unit ${body.unit_no} is already registered.`, 'UNIT_EXISTS');
      }

      const emailChanged = ctx.cipher.decrypt(existing.email_enc) !== body.email;
      const phoneChanged = ctx.cipher.decrypt(existing.phone_enc) !== body.phone;
      const changedFields: string[] = [];
      if (existing.unit_no !== body.unit_no.toUpperCase()) changedFields.push('unit_no');
      if (existing.family_name !== body.family_name) changedFields.push('family_name');
      if (existing.primary_contact !== body.primary_contact) changedFields.push('primary_contact');
      if (emailChanged) changedFields.push('email');
      if (phoneChanged) changedFields.push('phone');
      if (existing.members_count !== body.members_count) changedFields.push('members_count');
      if (existing.occupancy !== body.occupancy) changedFields.push('occupancy');
      if ((existing.move_in_date ?? null) !== (body.move_in_date ?? null)) changedFields.push('move_in_date');

      ctx.db
        .prepare(
          `UPDATE families
           SET unit_no = ?, family_name = ?, primary_contact = ?, email_enc = ?, phone_enc = ?,
               members_count = ?, occupancy = ?, move_in_date = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          body.unit_no.toUpperCase(),
          body.family_name,
          body.primary_contact,
          emailChanged ? ctx.cipher.encrypt(body.email) : existing.email_enc,
          phoneChanged ? ctx.cipher.encrypt(body.phone) : existing.phone_enc,
          body.members_count,
          body.occupancy,
          body.move_in_date ?? null,
          nowIso(ctx),
          id,
        );

      const updated = getFamily(ctx, id);
      writeAudit(ctx, req as AuthedRequest, {
        action: 'FAMILY_UPDATED',
        entityType: 'family',
        entityId: id,
        summary: `Updated unit ${updated.unit_no}`,
        details: { unit_no: updated.unit_no, changed_fields: changedFields },
      });
      res.json({ family: toView(ctx, updated), message: 'Family details updated.' });
    } catch (error) {
      next(error);
    }
  });

  router.patch('/:id/status', requireRole('ADMIN', 'MAKER'), (req, res, next) => {
    try {
      const id = parseId(req.params.id, 'family id');
      const existing = getFamily(ctx, id);
      const body = parseWith(statusSchema, req.body);
      const timestamp = nowIso(ctx);
      let billingStart = existing.billing_start_period;
      if (body.is_active && existing.is_active !== 1) {
        // Reactivation starts billing from the next applicable cycle, never back-billing inactive months.
        const settings = getSettings(ctx.db);
        billingStart = firstBillingPeriod(today(ctx), settings.due_day);
      }
      ctx.db
        .prepare('UPDATE families SET is_active = ?, billing_start_period = ?, updated_at = ? WHERE id = ?')
        .run(body.is_active ? 1 : 0, billingStart, timestamp, id);
      const updated = getFamily(ctx, id);
      writeAudit(ctx, req as AuthedRequest, {
        action: body.is_active ? 'FAMILY_REACTIVATED' : 'FAMILY_DEACTIVATED',
        entityType: 'family',
        entityId: id,
        summary: `${body.is_active ? 'Reactivated' : 'Deactivated'} unit ${updated.unit_no}`,
        details: { unit_no: updated.unit_no, billing_start_period: updated.billing_start_period },
      });
      res.json({
        family: toView(ctx, updated),
        message: body.is_active
          ? `${updated.unit_no} reactivated. Billing starts ${updated.billing_start_period}.`
          : `${updated.unit_no} deactivated. Existing dues and receipts are preserved.`,
      });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
