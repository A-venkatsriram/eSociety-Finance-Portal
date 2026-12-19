import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { COOKIE_CSRF, COOKIE_TOKEN, type AppConfig } from './config.js';
import type { AppContext } from './context.js';
import {
  randomCsrfToken,
  timingSafeEqualStrings,
  verifyAuthToken,
  type AuthUser,
  type Role,
} from './security.js';
import type { AuthedRequest } from './types.js';
import { HttpError } from './utils.js';

const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function tokenMaxAgeMs(token: string): number {
  const decoded = jwt.decode(token) as { exp?: number } | null;
  if (decoded?.exp) return Math.max(0, decoded.exp * 1000 - Date.now());
  return 8 * 60 * 60 * 1000;
}

export function setAuthCookies(res: Response, config: AppConfig, token: string, csrf: string): void {
  const maxAge = tokenMaxAgeMs(token);
  res.cookie(COOKIE_TOKEN, token, {
    httpOnly: true,
    sameSite: 'strict',
    secure: config.cookieSecure,
    maxAge,
    path: '/',
  });
  res.cookie(COOKIE_CSRF, csrf, {
    httpOnly: false,
    sameSite: 'strict',
    secure: config.cookieSecure,
    maxAge,
    path: '/',
  });
}

export function clearAuthCookies(res: Response, config: AppConfig): void {
  const base = { sameSite: 'strict' as const, secure: config.cookieSecure, path: '/' };
  res.clearCookie(COOKIE_TOKEN, { ...base, httpOnly: true });
  res.clearCookie(COOKIE_CSRF, { ...base, httpOnly: false });
}

export function newCsrfToken(): string {
  return randomCsrfToken();
}

/** Resolve and validate the signed-in user on every request (revocation takes effect immediately). */
export function createAuthenticate(ctx: AppContext) {
  return function authenticate(req: Request, _res: Response, next: NextFunction): void {
    try {
      const authed = req as AuthedRequest;
      let token: string | null = null;
      let method: 'cookie' | 'bearer' = 'cookie';

      const header = req.get('authorization');
      if (header?.toLowerCase().startsWith('bearer ')) {
        token = header.slice(7).trim();
        method = 'bearer';
      } else if (req.cookies?.[COOKIE_TOKEN]) {
        token = req.cookies[COOKIE_TOKEN] as string;
      }

      if (!token) {
        throw new HttpError(401, 'Please sign in to continue.', 'UNAUTHENTICATED');
      }

      const payload = verifyAuthToken(token, ctx.config.jwtSecret);

      // CSRF protection for cookie-authenticated state-changing requests.
      if (method === 'cookie' && UNSAFE_METHODS.has(req.method)) {
        const headerToken = req.get('x-csrf-token') ?? '';
        const cookieToken = req.cookies?.[COOKIE_CSRF] ?? '';
        if (!headerToken || !cookieToken || !timingSafeEqualStrings(headerToken, cookieToken)) {
          throw new HttpError(403, 'Your request could not be verified. Refresh the page and try again.', 'CSRF_FAILED');
        }
      }

      const row = ctx.db
        .prepare('SELECT id, username, full_name, role, is_active, password_changed_at FROM users WHERE id = ?')
        .get(payload.id) as
        | {
            id: number;
            username: string;
            full_name: string;
            role: Role;
            is_active: number;
            password_changed_at: string | null;
          }
        | undefined;
      if (!row || !row.is_active) {
        throw new HttpError(401, 'This account is inactive. Please contact your administrator.', 'ACCOUNT_INACTIVE');
      }
      if ((payload.pwd ?? '') !== (row.password_changed_at ?? '')) {
        // Tokens carry the password version they were issued under. A password
        // change (self-service or admin reset) immediately revokes older tokens.
        throw new HttpError(401, 'Your password was changed. Please sign in again.', 'SESSION_REVOKED');
      }

      const user: AuthUser = {
        id: row.id,
        username: row.username,
        full_name: row.full_name,
        role: row.role,
      };
      authed.user = user;
      authed.authMethod = method;
      next();
    } catch (error) {
      next(error);
    }
  };
}

export function requireRole(...roles: Role[]) {
  return function authorize(req: Request, _res: Response, next: NextFunction): void {
    const user = (req as AuthedRequest).user;
    if (!user) {
      next(new HttpError(401, 'Please sign in to continue.', 'UNAUTHENTICATED'));
      return;
    }
    if (!roles.includes(user.role)) {
      next(new HttpError(403, 'You do not have permission to perform this action.', 'FORBIDDEN'));
      return;
    }
    next();
  };
}
