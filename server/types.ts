import type { Request } from 'express';
import type { AuthUser } from './security.js';

export interface AuthedRequest extends Request {
  user?: AuthUser;
  authMethod?: 'cookie' | 'bearer';
  requestId?: string;
}
