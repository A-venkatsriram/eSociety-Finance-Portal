import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import cookieParser from 'cookie-parser';
import express, { type NextFunction, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import type { AppConfig } from './config.js';
import { loadConfig } from './config.js';
import { createAuthenticate } from './auth.js';
import { createContext, type AppContext, type ContextOverrides } from './context.js';
import type { Db } from './db.js';
import { timingSafeEqualStrings } from './security.js';
import type { AuthedRequest } from './types.js';
import { HttpError } from './utils.js';
import { activityRoutes } from './routes/activities.js';
import { auditRoutes } from './routes/audit.js';
import { authRoutes } from './routes/auth.js';
import { dashboardRoutes } from './routes/dashboard.js';
import { familyRoutes } from './routes/families.js';
import { maintenanceRoutes } from './routes/maintenance.js';
import { paymentRequestRoutes } from './routes/payment-requests.js';
import { reportRoutes } from './routes/reports.js';
import { settingsRoutes } from './routes/settings.js';
import { userRoutes } from './routes/users.js';

export interface CreateAppOptions {
  db: Db;
  config?: Partial<AppConfig>;
  context?: ContextOverrides;
}

export interface CreatedApp {
  app: express.Express;
  ctx: AppContext;
  config: AppConfig;
}

export function createApp(options: CreateAppOptions): CreatedApp {
  const config = loadConfig(options.config);
  const ctx = createContext(options.db, config, options.context ?? {});
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:', 'blob:'],
          fontSrc: ["'self'", 'data:'],
          connectSrc: ["'self'"],
          manifestSrc: ["'self'"],
          workerSrc: ["'self'", 'blob:'],
          objectSrc: ["'none'"],
          baseUri: ["'self'"],
          formAction: ["'self'"],
          frameAncestors: ["'none'"],
          upgradeInsecureRequests: config.nodeEnv === 'production' ? [] : null,
        },
      },
      crossOriginEmbedderPolicy: false,
      crossOriginResourcePolicy: { policy: 'same-origin' },
      strictTransportSecurity:
        config.nodeEnv === 'production' ? { maxAge: 31536000, includeSubDomains: true, preload: true } : false,
      referrerPolicy: { policy: 'same-origin' },
    }),
  );

  // Correlation ID, access logging and latency metrics for every request.
  app.use((req, res, next) => {
    const authed = req as AuthedRequest;
    const incoming = req.get('x-request-id');
    const id = incoming && /^[A-Za-z0-9._-]{8,64}$/.test(incoming) ? incoming : crypto.randomUUID();
    authed.requestId = id;
    res.setHeader('X-Request-Id', id);
    const pathForLog = req.originalUrl.split('?')[0];
    const routeLabel = pathForLog.replace(/\/\d+(?=\/|$)/g, '/:id');
    const start = process.hrtime.bigint();
    res.on('finish', () => {
      const durationMs = Number(process.hrtime.bigint() - start) / 1e6;
      const labels = {
        request_id: id,
        method: req.method,
        path: pathForLog,
        status: res.statusCode,
        duration_ms: Math.round(durationMs * 10) / 10,
        user_id: authed.user?.id ?? null,
        ip: req.ip,
      };
      ctx.metrics.observeHttpRequest(req.method, routeLabel, res.statusCode, durationMs);
      ctx.logger.info('http_request', labels);
    });
    next();
  });

  // Liveness, readiness and Prometheus metrics (no auth, no sensitive data).
  app.get('/health', (_req, res) => {
    res.json({
      status: 'ok',
      service: 'esociety-api',
      timestamp: new Date().toISOString(),
      uptime_seconds: Math.round(process.uptime()),
    });
  });

  app.get('/ready', (_req, res) => {
    try {
      ctx.db.prepare('SELECT COUNT(*) AS count FROM users').get();
      res.json({ status: 'ready', database: 'ok', timestamp: new Date().toISOString() });
    } catch (error) {
      ctx.logger.error('Readiness check failed', { error: (error as Error).message });
      res.status(503).json({ status: 'not_ready', database: 'unavailable' });
    }
  });

  app.get('/metrics', (req, res) => {
    if (config.metricsToken) {
      const header = req.get('authorization') ?? '';
      const supplied = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '';
      if (!supplied || !timingSafeEqualStrings(supplied, config.metricsToken)) {
        res.status(401).json({ error: 'Metrics authentication required.', code: 'UNAUTHENTICATED' });
        return;
      }
    }
    let pending: { payments: number; activities: number } | undefined;
    try {
      const payments = ctx.db
        .prepare(`SELECT COUNT(*) AS count FROM payment_requests WHERE status = 'PENDING_APPROVAL'`)
        .get() as { count: number };
      const activities = ctx.db
        .prepare(`SELECT COUNT(*) AS count FROM activities WHERE status = 'PENDING_APPROVAL'`)
        .get() as { count: number };
      pending = { payments: payments.count, activities: activities.count };
    } catch {
      pending = undefined;
    }
    res.setHeader('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
    res.send(ctx.metrics.renderPrometheus(pending));
  });

  // API middleware
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    next();
  });
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  const apiLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: config.apiRateLimitMax,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (_req, res) => {
      res.status(429).json({ error: 'Too many requests. Please slow down and try again shortly.', code: 'RATE_LIMITED' });
    },
  });
  const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: config.loginRateLimitMax,
    standardHeaders: true,
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    handler: (_req, res) => {
      res.status(429).json({
        error: 'Too many failed sign-in attempts. Please wait 15 minutes before trying again.',
        code: 'RATE_LIMITED',
      });
    },
  });

  app.use('/api', apiLimiter);
  app.use('/api/auth/login', loginLimiter);

  const authenticate = createAuthenticate(ctx);

  // /api/auth/login is public; logout, me and change-password require a session.
  app.use('/api/auth', (req, res, next) => {
    if (req.path === '/login') return next();
    return authenticate(req, res, next);
  });
  app.use('/api/auth', authRoutes(ctx));

  app.use('/api/dashboard', authenticate, dashboardRoutes(ctx));
  app.use('/api/families', authenticate, familyRoutes(ctx));
  app.use('/api/maintenance', authenticate, maintenanceRoutes(ctx));
  app.use('/api/activities', authenticate, activityRoutes(ctx));
  app.use('/api/payment-requests', authenticate, paymentRequestRoutes(ctx));
  app.use('/api/settings', authenticate, settingsRoutes(ctx));
  app.use('/api/users', authenticate, userRoutes(ctx));
  app.use('/api/reports', authenticate, reportRoutes(ctx));
  app.use('/api/audit', authenticate, auditRoutes(ctx));

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.', code: 'NOT_FOUND' });
  });

  // In production the built SPA is served from the same origin as the API.
  if (config.serveStatic) {
    const indexFile = path.join(config.staticDir, 'index.html');
    if (fs.existsSync(indexFile)) {
      app.use(
        express.static(config.staticDir, {
          index: false,
          maxAge: '1h',
          setHeaders: (res, filePath) => {
            if (/(service-worker|sw\.js|registerSW|manifest\.webmanifest|legacy-check)/.test(filePath)) {
              res.setHeader('Cache-Control', 'no-cache');
            }
            if (filePath.includes(`${path.sep}assets${path.sep}`)) {
              res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
            }
          },
        }),
      );
      app.get('*', (req, res, next) => {
        if ((req.method !== 'GET' && req.method !== 'HEAD') || req.path.startsWith('/api/')) return next();
        res.setHeader('Cache-Control', 'no-cache');
        res.sendFile(indexFile);
      });
    } else {
      ctx.logger.warn('Static build directory not found; API-only mode', { staticDir: config.staticDir });
    }
  }

  app.use((_req, res) => {
    res.status(404).json({ error: 'Not found.', code: 'NOT_FOUND' });
  });

  // Central error handler: never leaks stack traces or internal details to clients.
  app.use((error: unknown, req: Request, res: Response, _next: NextFunction) => {
    const authed = req as AuthedRequest;
    if (res.headersSent) {
      ctx.logger.error('Error after response headers sent', { request_id: authed.requestId, error: String(error) });
      return;
    }
    if (error instanceof HttpError) {
      if (error.status >= 500) {
        ctx.logger.error('Request failed', {
          request_id: authed.requestId,
          code: error.code,
          error: error.message,
        });
      }
      res.status(error.status).json({
        error: error.message,
        code: error.code,
        ...(error.details !== undefined ? { details: error.details } : {}),
      });
      return;
    }
    if (error instanceof SyntaxError && 'body' in error) {
      res.status(400).json({ error: 'Request body contains invalid JSON.', code: 'INVALID_JSON' });
      return;
    }
    const code = (error as { type?: string }).type;
    if (code === 'entity.too.large') {
      res.status(413).json({ error: 'Request body is too large.', code: 'PAYLOAD_TOO_LARGE' });
      return;
    }
    ctx.logger.error('Unhandled request error', {
      request_id: authed.requestId,
      method: req.method,
      path: req.path,
      error: (error as Error)?.message ?? String(error),
      stack: config.nodeEnv === 'production' ? undefined : (error as Error)?.stack,
    });
    res.status(500).json({
      error: 'Something went wrong on our side. Please try again.',
      code: 'INTERNAL_ERROR',
      request_id: authed.requestId,
    });
  });

  return { app, ctx, config };
}
