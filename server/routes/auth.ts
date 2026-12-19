import { Router } from 'express';
import { z } from 'zod';
import { clearAuthCookies, newCsrfToken, setAuthCookies } from '../auth.js';
import { COOKIE_CSRF } from '../config.js';
import { nowIso, today, type AppContext, writeAudit } from '../context.js';
import {
  assertStrongPassword,
  hashPassword,
  signAuthToken,
  verifyPassword,
  type AuthUser,
  type Role,
} from '../security.js';
import type { AuthedRequest } from '../types.js';
import { HttpError, parseWith } from '../utils.js';

const loginSchema = z.object({
  username: z.string().trim().min(1, 'Username is required.').max(64, 'Username is too long.'),
  password: z.string().min(1, 'Password is required.').max(128, 'Password is too long.'),
});

const changePasswordSchema = z.object({
  current_password: z.string().min(1, 'Current password is required.').max(128),
  new_password: z.string().min(1, 'New password is required.').max(128),
});

interface UserRow {
  id: number;
  username: string;
  password_hash: string;
  full_name: string;
  email_enc: string;
  role: Role;
  is_active: number;
  last_login_at: string | null;
  password_changed_at: string | null;
  created_at: string;
  updated_at: string;
}

export function authRoutes(ctx: AppContext): Router {
  const router = Router();
  // A dummy hash keeps response timing similar for unknown usernames.
  const dummyHash = hashPassword('Dummy-Password!2026', ctx.config.bcryptRounds);

  router.post('/login', (req, res, next) => {
    try {
      const body = parseWith(loginSchema, req.body);
      const authed = req as AuthedRequest;
      const row = ctx.db.prepare('SELECT * FROM users WHERE username = ?').get(body.username) as
        | UserRow
        | undefined;

      let passwordOk = false;
      if (row) {
        passwordOk = verifyPassword(body.password, row.password_hash);
      } else {
        verifyPassword(body.password, dummyHash);
      }

      if (!row || !passwordOk || !row.is_active) {
        writeAudit(ctx, null, {
          action: 'LOGIN_FAILED',
          entityType: 'user',
          entityId: row?.id,
          summary: row && !row.is_active ? 'Login attempt on inactive account' : 'Invalid credentials',
          username: body.username,
        });
        throw new HttpError(401, 'Invalid username or password.', 'INVALID_CREDENTIALS');
      }

      const user: AuthUser = {
        id: row.id,
        username: row.username,
        full_name: row.full_name,
        role: row.role,
      };
      const timestamp = nowIso(ctx);
      ctx.db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(timestamp, row.id);

      const token = signAuthToken(
        user,
        ctx.config.jwtSecret,
        ctx.config.jwtExpiresIn,
        row.password_changed_at,
      );
      const csrf = newCsrfToken();
      setAuthCookies(res, ctx.config, token, csrf);

      writeAudit(ctx, authed, {
        action: 'LOGIN',
        entityType: 'user',
        entityId: row.id,
        summary: `Signed in as ${row.role.toLowerCase()}`,
        user,
      });

      res.json({
        user,
        csrfToken: csrf,
        last_login_at: row.last_login_at,
      });
    } catch (error) {
      next(error);
    }
  });

  router.post('/logout', (req, res, next) => {
    try {
      const user = (req as AuthedRequest).user;
      clearAuthCookies(res, ctx.config);
      if (user) {
        writeAudit(ctx, req as AuthedRequest, { action: 'LOGOUT', entityType: 'user', entityId: user.id, summary: 'Signed out' });
      }
      res.json({ ok: true });
    } catch (error) {
      next(error);
    }
  });

  router.get('/me', (req, res) => {
    const authed = req as AuthedRequest;
    res.json({
      user: authed.user,
      csrfToken: req.cookies?.[COOKIE_CSRF] ?? null,
      today: today(ctx),
    });
  });

  router.post('/change-password', (req, res, next) => {
    try {
      const user = (req as AuthedRequest).user;
      if (!user) throw new HttpError(401, 'Please sign in to continue.', 'UNAUTHENTICATED');
      const body = parseWith(changePasswordSchema, req.body);
      const row = ctx.db.prepare('SELECT password_hash FROM users WHERE id = ?').get(user.id) as
        | { password_hash: string }
        | undefined;
      if (!row || !verifyPassword(body.current_password, row.password_hash)) {
        writeAudit(ctx, req as AuthedRequest, {
          action: 'PASSWORD_CHANGE_FAILED',
          entityType: 'user',
          entityId: user.id,
          summary: 'Current password did not match',
        });
        throw new HttpError(400, 'Your current password is incorrect.', 'INVALID_CURRENT_PASSWORD');
      }
      assertStrongPassword(body.new_password);
      if (body.current_password === body.new_password) {
        throw new HttpError(400, 'Choose a new password that is different from your current password.', 'PASSWORD_REUSED');
      }
      const timestamp = nowIso(ctx);
      ctx.db
        .prepare('UPDATE users SET password_hash = ?, password_changed_at = ?, updated_at = ? WHERE id = ?')
        .run(hashPassword(body.new_password, ctx.config.bcryptRounds), timestamp, timestamp, user.id);
      clearAuthCookies(res, ctx.config);
      writeAudit(ctx, req as AuthedRequest, {
        action: 'PASSWORD_CHANGED',
        entityType: 'user',
        entityId: user.id,
        summary: 'Password changed; all sessions were signed out',
      });
      res.json({ ok: true, reauthenticate: true });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
