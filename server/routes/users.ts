import { Router } from 'express';
import { z } from 'zod';
import { requireRole } from '../auth.js';
import { nowIso, type AppContext, writeAudit } from '../context.js';
import { assertStrongPassword, hashPassword, ROLES, type Role } from '../security.js';
import type { AuthedRequest } from '../types.js';
import { HttpError, parseId, parseWith } from '../utils.js';

const createSchema = z.object({
  username: z
    .string()
    .trim()
    .min(3, 'Username must be at least 3 characters.')
    .max(32)
    .regex(/^[A-Za-z0-9._-]+$/, 'Use letters, numbers, dots, underscores or hyphens only.'),
  full_name: z.string().trim().min(2, 'Full name is required.').max(100),
  email: z.string().trim().email('Enter a valid email address.').max(254),
  role: z.enum(ROLES as [Role, ...Role[]]),
  password: z.string().min(1, 'Password is required.').max(128),
});

const updateSchema = z
  .object({
    full_name: z.string().trim().min(2).max(100).optional(),
    email: z.string().trim().email('Enter a valid email address.').max(254).optional(),
    role: z.enum(ROLES as [Role, ...Role[]]).optional(),
    is_active: z.boolean().optional(),
    password: z.string().min(1).max(128).optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: 'No changes were provided.' });

interface UserRow {
  id: number;
  username: string;
  full_name: string;
  email_enc: string;
  role: Role;
  is_active: number;
  last_login_at: string | null;
  created_at: string;
  updated_at: string;
}

function toView(ctx: AppContext, row: UserRow) {
  let email = '';
  try {
    email = ctx.cipher.decrypt(row.email_enc);
  } catch {
    ctx.logger.error('Unable to decrypt user email', { user_id: row.id });
  }
  return {
    id: row.id,
    username: row.username,
    full_name: row.full_name,
    email,
    role: row.role,
    is_active: row.is_active === 1,
    last_login_at: row.last_login_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function getUser(ctx: AppContext, id: number): UserRow {
  const row = ctx.db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow | undefined;
  if (!row) throw new HttpError(404, 'User not found.', 'USER_NOT_FOUND');
  return row;
}

export function userRoutes(ctx: AppContext): Router {
  const router = Router();
  router.use(requireRole('ADMIN'));

  router.get('/', (_req, res) => {
    const rows = ctx.db.prepare('SELECT * FROM users ORDER BY full_name COLLATE NOCASE').all() as UserRow[];
    res.json({ users: rows.map((row) => toView(ctx, row)) });
  });

  router.post('/', (req, res, next) => {
    try {
      const body = parseWith(createSchema, req.body);
      assertStrongPassword(body.password);
      const existing = ctx.db.prepare('SELECT id FROM users WHERE username = ?').get(body.username) as
        | { id: number }
        | undefined;
      if (existing) {
        throw new HttpError(409, 'That username is already in use.', 'USERNAME_EXISTS');
      }
      const timestamp = nowIso(ctx);
      const result = ctx.db
        .prepare(
          `INSERT INTO users
            (username, password_hash, full_name, email_enc, role, is_active, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
        )
        .run(
          body.username,
          hashPassword(body.password, ctx.config.bcryptRounds),
          body.full_name,
          ctx.cipher.encrypt(body.email),
          body.role,
          timestamp,
          timestamp,
        );
      const created = getUser(ctx, Number(result.lastInsertRowid));
      writeAudit(ctx, req as AuthedRequest, {
        action: 'USER_CREATED',
        entityType: 'user',
        entityId: created.id,
        summary: `Created ${created.role.toLowerCase()} account “${created.username}”`,
        details: { username: created.username, role: created.role },
      });
      res.status(201).json({ user: toView(ctx, created), message: `Account created for ${created.full_name}.` });
    } catch (error) {
      next(error);
    }
  });

  router.patch('/:id', (req, res, next) => {
    try {
      const actor = (req as AuthedRequest).user!;
      const id = parseId(req.params.id, 'user id');
      const existing = getUser(ctx, id);
      const body = parseWith(updateSchema, req.body);

      if (id === actor.id) {
        if (body.role !== undefined && body.role !== existing.role) {
          throw new HttpError(400, 'You cannot change your own role. Ask another administrator.', 'SELF_ROLE_CHANGE');
        }
        if (body.is_active === false) {
          throw new HttpError(400, 'You cannot deactivate your own account.', 'SELF_DEACTIVATION');
        }
      }

      const changed: string[] = [];
      const fullName = body.full_name ?? existing.full_name;
      if (body.full_name !== undefined && body.full_name !== existing.full_name) changed.push('full_name');
      const role = body.role ?? existing.role;
      if (body.role !== undefined && body.role !== existing.role) changed.push('role');
      const isActive = body.is_active === undefined ? existing.is_active : body.is_active ? 1 : 0;
      if (body.is_active !== undefined && (body.is_active ? 1 : 0) !== existing.is_active) changed.push('is_active');

      let emailEnc = existing.email_enc;
      if (body.email !== undefined) {
        const currentEmail = (() => {
          try {
            return ctx.cipher.decrypt(existing.email_enc);
          } catch {
            return '';
          }
        })();
        if (currentEmail !== body.email) {
          emailEnc = ctx.cipher.encrypt(body.email);
          changed.push('email');
        }
      }

      const timestamp = nowIso(ctx);
      let passwordHash = (ctx.db.prepare('SELECT password_hash FROM users WHERE id = ?').get(id) as { password_hash: string }).password_hash;
      let passwordChangedAt: string | null = null;
      if (body.password !== undefined) {
        assertStrongPassword(body.password);
        passwordHash = hashPassword(body.password, ctx.config.bcryptRounds);
        passwordChangedAt = timestamp;
        changed.push('password');
      }

      ctx.db
        .prepare(
          `UPDATE users
           SET full_name = ?, email_enc = ?, role = ?, is_active = ?, password_hash = ?,
               password_changed_at = COALESCE(?, password_changed_at), updated_at = ?
           WHERE id = ?`,
        )
        .run(fullName, emailEnc, role, isActive, passwordHash, passwordChangedAt, timestamp, id);

      const updated = getUser(ctx, id);
      if (changed.length > 0) {
        writeAudit(ctx, req as AuthedRequest, {
          action: 'USER_UPDATED',
          entityType: 'user',
          entityId: id,
          summary: `Updated account “${updated.username}”`,
          details: { username: updated.username, changed_fields: changed.filter((field) => field !== 'password') },
        });
      }
      if (body.password !== undefined) {
        writeAudit(ctx, req as AuthedRequest, {
          action: 'USER_PASSWORD_RESET',
          entityType: 'user',
          entityId: id,
          summary: `Reset password for “${updated.username}”`,
          details: { username: updated.username },
        });
      }
      res.json({
        user: toView(ctx, updated),
        message: body.password !== undefined ? 'Account updated and password reset.' : 'Account updated.',
      });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
