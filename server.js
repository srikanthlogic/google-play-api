'use strict';

import Express from 'express';
import router from './lib/index.js';
import adminRouter, { adminPageHandler } from './lib/admin.js';
import graphqlEndpoint from './lib/graphql/index.js';
import swaggerUi from 'swagger-ui-express';
import fs from 'fs';
import morgan from 'morgan';
import cors from 'cors';
import rateLimit from 'express-rate-limit';

import { authenticate } from './lib/middleware/auth.js';
import { chargeCredits } from './lib/middleware/credits.js';
import { corsOptions } from './lib/cors.js';
import { getStore } from './lib/store/index.js';
import logger from './lib/logger.js';
import { getErrorStatusCode, problemDetails } from './lib/errors.js';

const app = Express();
const port = process.env.PORT || 3000;

app.set('trust proxy', 1);

app.use(cors(corsOptions));

const windowMs = parseInt(process.env.RATE_LIMIT_WINDOW_MS || '900000', 10);
const maxRequests = parseInt(process.env.RATE_LIMIT_MAX_REQUESTS || '100', 10);
const skipSuccessfulRequests = process.env.RATE_LIMIT_SKIP_SUCCESSFUL_REQUESTS === 'true';
const skipFailedRequests = process.env.RATE_LIMIT_SKIP_FAILED_REQUESTS === 'true';
const rateLimitDisabled = process.env.RATE_LIMIT_DISABLED === 'true';
const v1Sunset = process.env.V1_SUNSET || 'Sat, 16 Aug 2027 00:00:00 GMT';

const limiter = rateLimit({
  windowMs,
  max: maxRequests,
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests,
  skipFailedRequests,
  handler: (req, res) => {
    const retryAfterSeconds = Math.ceil((req.rateLimit.resetTime - Date.now()) / 1000);
    res.set('Retry-After', retryAfterSeconds);
    res.status(429).json({
      error: {
        message: `Too many requests from this IP (${maxRequests} requests per ${Math.round(windowMs / 60000)} minutes). Please try again after ${retryAfterSeconds} seconds.`
      }
    });
  }
});
if (!rateLimitDisabled) {
  app.use('/api/', limiter);
  // GraphQL is a single unauthenticated proxy to upstream — same limit as v1.
  app.use('/v2/graphql', limiter);
}

app.use((req, res, next) => {
  res.removeHeader('X-Powered-By');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});

// E5 (#152): operator surface. Mounted before global body parsing, customer
// authenticate(), the v2 limiter and credit metering — the token boundary is
// the only auth these routes ever see, and admin calls are never metered.
app.get('/admin', adminPageHandler);
app.use('/v2/admin', adminRouter);

app.use(Express.json({ limit: '10mb' }));
app.use(Express.urlencoded({ extended: true, limit: '10mb' }));

if (process.env.LOGGING || false) {
  logger.info('Logging is enabled');
  app.use(morgan('combined'));
}

const swaggerDocument = JSON.parse(fs.readFileSync('./openapi/swagger.json', 'utf8'));

const options = {
  customCss: '.swagger-ui .topbar { display: none }'
};

app.use('/openapi.json', Express.static('openapi/swagger.json'));
app.use('/docs', Express.static('docs', { index: 'index.html' }));

app.get('/healthz', function (req, res) {
  res.json({ status: 'ok' });
});

app.get('/v2/healthz', function (req, res) {
  res.json({ status: 'ok' });
});

app.get('/v2/readyz', async function (req, res, _next) {
  const store = getStore();
  if (!store) {
    // Readiness means "can serve /v2", not "has a database": scraping works
    // without storage, auth and metering simply stand down.
    res.json({ status: 'ready', storage: 'off' });
    return;
  }
  try {
    await store.one('SELECT 1 AS ok');
    res.json({ status: 'ready', storage: 'postgres' });
  } catch (err) {
    res.status(503).json({ status: 'degraded', storage: 'unreachable', detail: err.message });
  }
});

app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(swaggerDocument, options));
app.use('/api/', (req, res, next) => {
  res.set('Deprecation', 'true');
  res.set('Sunset', v1Sunset);
  next();
});
// --- v2 SaaS gate: rate limit -> authenticate -> meter -----------------------
const v2Limiter = rateLimit({
  windowMs: 60 * 1000,
  limit: (req) => (req.auth?.planLimits?.rpm || 60),
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  keyGenerator: (req) => (req.auth?.keyId ? `key:${req.auth.keyId}` : `ip:${req.ip}`),
  handler: (req, res) => {
    const reset = req.rateLimit?.resetTime ? Math.ceil((req.rateLimit.resetTime - Date.now()) / 1000) : 60;
    res.set('Retry-After', String(Math.max(reset, 1)));
    res.status(429).json({
      type: 'about:blank#RATE_LIMITED',
      title: 'Rate limit exceeded',
      status: 429,
      code: 'RATE_LIMITED',
      detail: `Plan ${req.auth?.plan || 'anonymous'} allows ${req.auth?.planLimits?.rpm || 60} requests per minute.`
    });
  }
});

// Auth and metering are mounted globally and skip anything outside /v2 (a
// mounted '/v2/' would rewrite req.path to the stripped path, so the metered
// check inside the middleware would never see the '/v2' prefix).
app.use(authenticate());
if (!rateLimitDisabled) {
  app.use('/v2/', v2Limiter);
}
app.use(chargeCredits());


// GraphQL (v2): mounted before the shared router so it never enters
// lib/index.js — the OAS generator fails CI on router routes without
// metadata, and the /api/ deprecation headers must not apply here.
app.all('/v2/graphql', graphqlEndpoint);
app.use('/api/', router);
app.use('/v2/', router);

app.get('/', function (req, res) {
  res.redirect('/api-docs');
});

app.use((req, res, next) => {
  const err = new Error('Not Found');
  err.status = 404;
  next(err);
});

app.use((err, req, res, _next) => {
  const status = getErrorStatusCode(err);
  // A client error is not an incident: log 4xx below error level so the ops
  // agent's level>=50 -> 5xx rule stops filing HIGH issues for 404s (#211).
  const level = status >= 500 ? 'error' : (status === 404 ? 'debug' : 'warn');
  logger[level]({
    error: err.message,
    stack: status >= 500 ? err.stack : undefined,
    code: err.code,
    statusCode: status,
    status,
    method: req.method,
    path: req.originalUrl
  }, 'Request error');
  if (err.issues) {
    logger.warn({ schemaIssues: err.issues, statusCode: 400 }, 'Schema validation failure');
  }
  const problem = problemDetails(err, req, status);
  res.status(status);
  res.setHeader('Content-Type', 'application/problem+json');
  if (problem.retryAfter !== undefined) {
    res.setHeader('Retry-After', problem.retryAfter);
  }
  res.json(problem);
});

async function boot() {
  const store = getStore();
  if (store) {
    await store.migrate();
    logger.info(`Store ready (${process.env.GPLAY_STORE || (process.env.DATABASE_URL ? 'postgres' : 'off')})`);
  } else {
    logger.warn('Storage disabled (GPLAY_STORE=off): /v2 auth and credit metering are off');
  }

  const server = app.listen(port, () => {
    logger.info(`Server started on port ${port}`);
  });

  const gracefulShutdown = (signal) => {
    logger.info(`${signal} received, shutting down gracefully`);
    server.close(async () => {
      await store.close().catch(() => {});
      logger.info('Server closed');
      process.exit(0);
    });
    // Force exit after 5 seconds if connections don't close
    setTimeout(() => {
      logger.warn('Forcing shutdown after timeout');
      process.exit(0);
    }, 5000);
  };

  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.on('SIGINT', () => gracefulShutdown('SIGINT'));
}

boot().catch((err) => {
  logger.error({ err: err.message }, 'Failed to start');
  process.exit(1);
});
