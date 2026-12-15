'use strict';

import Express from 'express';
import router from './lib/index.js';
import adminRouter, { adminPageHandler } from './lib/admin.js';
import graphqlEndpoint from './lib/graphql/index.js';
import swaggerUi from 'swagger-ui-express';
import compression from 'compression';
import crypto from 'node:crypto';
import fs from 'fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import morgan from 'morgan';
import cors from 'cors';
import { rateLimit, ipKeyGenerator } from 'express-rate-limit';

import { authenticate, authMode, ipSaltIssue } from './lib/middleware/auth.js';
import { bootConfigIssues, storageOffWarning } from './lib/bootConfig.js';
import { chargeCredits } from './lib/middleware/credits.js';
import { corsOptionsForRequest } from './lib/cors.js';
import { getStore, storageDriver } from './lib/store/index.js';
import { startRefillScheduler } from './lib/refillScheduler.js';
import { startKeySweepScheduler } from './lib/keySweepScheduler.js';
import { createAuthRouter, createWebhookRouter, dashboardSession } from './lib/workosRoutes.js';
import logger from './lib/logger.js';
import { getErrorStatusCode, problemDetails } from './lib/errors.js';
import { statusJsonHandler, statusPageHandler } from './lib/status.js';

const app = Express();
const port = process.env.PORT || 3000;
const API_ROOT = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(API_ROOT, '..');
const DOCS_ROOT = path.join(REPO_ROOT, 'docs');
const OPENAPI_FILE = path.join(API_ROOT, 'openapi', 'swagger.json');

app.set('trust proxy', 1);

// Request correlation (#238): honour a sane inbound X-Request-Id, else mint
// one. Echoed on every response and carried into problem bodies + logs so
// client telemetry can be joined to server logs by a stable id.
const REQUEST_ID_RE = /^[A-Za-z0-9-]{1,64}$/;
app.use((req, res, next) => {
  const incoming = req.get('x-request-id');
  req.id = incoming && REQUEST_ID_RE.test(incoming) ? incoming : crypto.randomUUID();
  res.setHeader('X-Request-Id', req.id);
  next();
});

// G2 (#266): wildcard on the public surface, narrowed origins on the
// authenticated surfaces (/v2/me, /v2/admin) — see lib/cors.js.
app.use((req, res, next) => cors(corsOptionsForRequest(req))(req, res, next));

// Compression default-on after live A/B (exports +14% rows/s, neutral
// elsewhere — see docs/throttling Performance). Opt out with
// PERF_COMPRESSION=off on CPU-starved deployments.
if (process.env.PERF_COMPRESSION !== 'off') {
  app.use(compression());
}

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
  res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next();
});

// E5 (#152): operator surface. Mounted before global body parsing, customer
// authenticate(), the v2 limiter and credit metering — the token boundary is
// the only auth these routes ever see, and admin calls are never metered.
app.get('/admin', adminPageHandler);
app.use('/v2/admin', adminRouter);

// WorkOS webhooks need the raw body for signature verification, so this
// router mounts before the global JSON parser (it parses raw itself).
app.use('/webhooks/workos', createWebhookRouter());
// Human login routes + dashboard page (WorkOS sessions, never API keys).
app.use(createAuthRouter());

// 256kb is generous for every legitimate body here (batch caps at 20 ids,
// GraphQL documents are small) and stops unauthenticated clients from making
// the server parse megabyte payloads before auth runs.
app.use(Express.json({ limit: '256kb' }));
app.use(Express.urlencoded({ extended: true, limit: '256kb' }));

if (process.env.LOGGING || false) {
  logger.info('Logging is enabled');
  app.use(morgan('combined'));
}

const swaggerDocument = JSON.parse(fs.readFileSync(OPENAPI_FILE, 'utf8'));

const options = {
  customCss: '.swagger-ui .topbar { display: none }'
};

app.use('/openapi.json', Express.static(OPENAPI_FILE));
// Agent-native discovery: the llms.txt guide advertises the OpenAPI spec
// and the human developer guide via RFC 8288 Link headers, and is mirrored
// at the well-known location so crawlers/agents find it without the docs.
const llmsStatic = Express.static(path.join(DOCS_ROOT, 'llms.txt'), {
  setHeaders: (res) => {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Link', '</openapi.json>; rel="service-desc"; type="application/json", </docs/developers.html>; rel="service-doc"; type="text/html"');
  }
});
app.use('/llms.txt', llmsStatic);
app.use('/.well-known/llms.txt', llmsStatic);
app.use('/docs', Express.static(DOCS_ROOT, { index: 'index.html' }));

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
    // without storage, auth and metering simply stand down. The 200 stays so
    // storage-less deploys remain healthy, but the body says so loudly (#294).
    res.json({
      status: 'ready',
      storage: 'off',
      auth: { mode: authMode(), enforced: false },
      warning: 'Storage disabled: /v2 authentication and credit metering are off'
    });
    return;
  }
  try {
    await store.one('SELECT 1 AS ok');
    res.json({
      status: 'ready',
      storage: 'postgres',
      auth: { mode: authMode(), enforced: authMode() !== 'off' }
    });
  } catch (err) {
    res.status(503).json({ status: 'degraded', storage: 'unreachable', detail: err.message });
  }
});

// G4 (#153): public status surface, backed by the C5 upstream probe. Mounted
// before customer auth/metering on purpose — a status page must answer while
// the rest of the system is degraded.
app.get('/status', statusPageHandler);
app.get('/status.json', statusJsonHandler);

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
  // express-rate-limit v8: fall back through ipKeyGenerator so IPv6
  // clients are bucketed by subnet, not full address (ERR_ERL_KEY_GEN_IPV6).
  keyGenerator: (req) => (req.auth?.keyId ? `key:${req.auth.keyId}` : `ip:${ipKeyGenerator(req)}`),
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
// Dashboard sessions resolve to org identities on /v2/me/* only, before
// API-key auth (which preserves a session identity when no key is sent).
app.use('/v2/me', dashboardSession());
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

// Landing page at the root: free-plan pitch + sign-up entry point
// (/auth/login). API docs remain at /api-docs.
const landingHtml = fs.readFileSync(new URL('../docs/landing.html', import.meta.url), 'utf8');

app.get('/', function (req, res) {
  res.type('html').send(landingHtml);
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
  let scheduler = null;
  let keySweep = null;
  const store = getStore();

  // #294: fail closed on invalid auth mode (regardless of storage), weak
  // WorkOS cookie password, short admin token, or required-auth-without-store.
  const configIssues = bootConfigIssues({ storageEnabled: Boolean(store) });
  if (configIssues.length) {
    for (const issue of configIssues) {
      logger.fatal(`Refusing to boot: ${issue}`);
    }
    process.exit(1);
  }

  if (store) {
    // Fail closed: storage-on deploys hash client IPs under GPLAY_IP_SALT for
    // anonymous metering; a weak/absent salt is a misconfiguration, not a
    // degraded mode. Storage-off local scraping remains unaffected.
    const saltIssue = ipSaltIssue();
    if (saltIssue) {
      logger.fatal(`Refusing to boot with storage enabled: ${saltIssue}`);
      process.exit(1);
    }
    await store.migrate();
    logger.info(`Store ready (${storageDriver()})`);
    // Weekly credits land automatically; the refill is idempotent, so this
    // is safe across restarts and multiple machines. GPLAY_REFILL_SCHEDULER=off
    // hands the job to an external scheduler (scripts/weekly-refill.mjs).
    if (process.env.GPLAY_REFILL_SCHEDULER !== 'off') {
      scheduler = startRefillScheduler();
    }
    // Grace-expired keys are flipped to `revoked`/`expired` at boot and then
    // hourly, so a lapsed rotation window frees its plan key slot and reads as
    // expired instead of active. Idempotent and batched, so restarts and
    // multiple machines are safe; GPLAY_KEY_SWEEP=off hands the job to an
    // external scheduler.
    if (process.env.GPLAY_KEY_SWEEP !== 'off') {
      keySweep = startKeySweepScheduler();
    }
  } else {
    const warning = storageOffWarning();
    logger.warn(
      { storage: warning.storage, authMode: warning.authMode },
      warning.message
    );
  }

  const server = app.listen(port, () => {
    logger.info(`Server started on port ${port}`);
  });

  const gracefulShutdown = (signal) => {
    scheduler?.stop();
    keySweep?.stop();
    logger.info(`${signal} received, shutting down gracefully`);
    server.close(async () => {
      await (store?.close())?.catch(() => {});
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
