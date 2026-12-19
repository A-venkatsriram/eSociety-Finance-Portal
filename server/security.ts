import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt, { type SignOptions } from 'jsonwebtoken';
import { HttpError } from './utils.js';

export type Role = 'ADMIN' | 'MAKER' | 'CHECKER';
export const ROLES: Role[] = ['ADMIN', 'MAKER', 'CHECKER'];

export interface PiiCipher {
  encrypt(plain: string): string;
  decrypt(payload: string): string;
}

const PII_PREFIX = 'enc:v1:';
const PII_AAD = Buffer.from('esociety-pii-v1');

/** AES-256-GCM application-level encryption for sensitive PII columns. */
export function createPiiCipher(secret: string): PiiCipher {
  let key: Buffer;
  const decoded = Buffer.from(secret, 'base64');
  if (decoded.length === 32) {
    key = decoded;
  } else {
    key = crypto.createHash('sha256').update(secret, 'utf8').digest();
  }

  return {
    encrypt(plain: string): string {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(PII_AAD);
      const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();
      return `${PII_PREFIX}${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
    },
    decrypt(payload: string): string {
      if (!payload.startsWith(PII_PREFIX)) return payload;
      const parts = payload.slice(PII_PREFIX.length).split(':');
      if (parts.length !== 3) throw new Error('Malformed encrypted payload');
      const [ivB64, tagB64, dataB64] = parts;
      try {
        const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64'));
        decipher.setAAD(PII_AAD);
        decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
        return Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64')), decipher.final()]).toString('utf8');
      } catch {
        throw new Error('Unable to decrypt protected field');
      }
    },
  };
}

export function hashPassword(password: string, rounds: number): string {
  return bcrypt.hashSync(password, rounds);
}

export function verifyPassword(password: string, hash: string): boolean {
  try {
    return bcrypt.compareSync(password, hash);
  } catch {
    return false;
  }
}

/** Returns a list of policy violations; empty means the password is acceptable. */
export function passwordViolations(password: string): string[] {
  const problems: string[] = [];
  if (password.length < 8) problems.push('at least 8 characters');
  if (password.length > 128) problems.push('no more than 128 characters');
  if (!/[A-Z]/.test(password)) problems.push('an uppercase letter');
  if (!/[a-z]/.test(password)) problems.push('a lowercase letter');
  if (!/\d/.test(password)) problems.push('a number');
  if (!/[^A-Za-z0-9]/.test(password)) problems.push('a special character');
  return problems;
}

export function assertStrongPassword(password: string): void {
  const problems = passwordViolations(password);
  if (problems.length > 0) {
    throw new HttpError(
      400,
      `Password must contain ${problems.join(', ')}.`,
      'WEAK_PASSWORD',
    );
  }
}

export interface AuthUser {
  id: number;
  username: string;
  full_name: string;
  role: Role;
}

export interface AuthTokenPayload extends AuthUser {
  sub: number;
  iat?: number;
  exp?: number;
  /** Password version: the account's password_changed_at value when the token was issued. */
  pwd?: string;
}

export function signAuthToken(
  user: AuthUser,
  secret: string,
  expiresIn: string,
  passwordChangedAt: string | null = null,
): string {
  const payload: AuthTokenPayload = { ...user, sub: user.id, pwd: passwordChangedAt ?? '' };
  return jwt.sign(payload, secret, { expiresIn: expiresIn as SignOptions['expiresIn'] });
}

export function verifyAuthToken(token: string, secret: string): AuthTokenPayload {
  try {
    const decoded = jwt.verify(token, secret) as jwt.JwtPayload & Partial<AuthTokenPayload>;
    if (
      typeof decoded.sub !== 'number' ||
      typeof decoded.username !== 'string' ||
      typeof decoded.full_name !== 'string' ||
      !ROLES.includes(decoded.role as Role) ||
      (decoded.pwd !== undefined && typeof decoded.pwd !== 'string')
    ) {
      throw new Error('Malformed token');
    }
    return {
      sub: decoded.sub,
      id: decoded.sub,
      username: decoded.username,
      full_name: decoded.full_name,
      role: decoded.role as Role,
      pwd: typeof decoded.pwd === 'string' ? decoded.pwd : '',
      iat: typeof decoded.iat === 'number' ? decoded.iat : undefined,
      exp: typeof decoded.exp === 'number' ? decoded.exp : undefined,
    };
  } catch {
    throw new HttpError(401, 'Your session is invalid or has expired. Please sign in again.', 'UNAUTHENTICATED');
  }
}

export function randomCsrfToken(): string {
  return crypto.randomBytes(24).toString('hex');
}

export function timingSafeEqualStrings(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}
