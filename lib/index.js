'use strict';

import Express from 'express';

import {
  DEFAULT_COUNTRY,
  DEFAULT_LANG,
  COUNTRY_CODE_RE,
  LANG_CODE_RE
} from './constants.js';
import logger from './logger.js';
import { getErrorStatusCode, problemDetails } from './errors.js';
import { cacheMiddleware } from './cache.js';
import { etagMiddleware } from './middleware/etag.js';
import { startXlmWatcherFromEnv } from './billing/xlmScheduler.js';
import appsRouter from './routes/apps.js';
import healthRouter from './routes/health.js';
import meRouter from './routes/me.js';
import developersRouter from './routes/developers.js';
import listsRouter from './routes/lists.js';

const router = Express.Router();

// Per-resource handlers live in lib/routes/*.js (#264). Mount order mirrors
// the pre-split registration order where paths could overlap:
//   - the three GET /apps/ handlers chain via next() inside routes/apps.js;
//   - GET /apps/search (cursor iterator) precedes GET /apps/:appId there;
//   - GET /developers/:devId/apps precedes GET /developers/:devId/ in
//     routes/developers.js.
// The router is mounted at both /api/ and /v2/; handlers key v2 behaviour
// off req.baseUrl, unchanged by the split.
router.use(cacheMiddleware);
router.use(etagMiddleware);

router.use((req, res, next) => {
  // Completion log (#238): stamped at finish with the FINAL status, true
  // duration, actual credits charged, caller identity and the request id
  // minted in server.js — client telemetry joins to this by requestId.
  if (process.env.LOGGING) {
    const startedAt = process.hrtime.bigint();
    res.on('finish', () => {
      const statusCode = res.statusCode;
      const creditsCharged = req.charge && statusCode < 400 && statusCode !== 304 ? req.charge.cost : 0;
      logger.info({
        requestId: req.id || null,
        method: req.method,
        url: req.originalUrl,
        baseUrl: req.baseUrl,
        statusCode,
        durationMs: Number(process.hrtime.bigint() - startedAt) / 1e6,
        creditsCharged,
        cacheOutcome: req.cacheState ? (req.cacheState.hit ? 'HIT' : req.cacheState.stale ? 'STALE' : 'MISS') : null,
        upstreamMs: typeof req.cacheState?.upstreamMs === 'number' ? Math.round(req.cacheState.upstreamMs) : null,
        orgId: req.auth?.orgId || null,
        keyId: req.auth?.keyId || null,
        authKind: req.auth?.kind || null
      }, 'GPlayAPI request');
    });
  }

  // Express 5: req.query is a getter that re-parses the URL on each access,
  // so mutating it is silently lost. Materialize one normalized plain object
  // here (defaults + case folding, validation identical to before) and shadow
  // the getter for the rest of the request — downstream handlers that mutate
  // req.query (paginateList's prev/next start) then work as they did on
  // Express 4.
  const normalizedQuery = { ...req.query };

  // Country: default from single source of truth, validate format
  if (!normalizedQuery.country) {
    normalizedQuery.country = DEFAULT_COUNTRY;
  } else {
    normalizedQuery.country = normalizedQuery.country.toUpperCase();
    if (!COUNTRY_CODE_RE.test(normalizedQuery.country)) {
      const error = new Error('country must be a valid ISO 3166-1 alpha-2 code (e.g. US, IN, GB)');
      error.code = 'VALIDATION_ERROR';
      if (req.baseUrl === '/v2') {
        return res.status(400).type('application/problem+json').json(problemDetails(error, req, 400));
      }
      return res.status(400).json({ error: 'Validation failed', messages: [error.message] });
    }
  }

  // Language: default from single source of truth, validate format
  if (!normalizedQuery.lang) {
    normalizedQuery.lang = DEFAULT_LANG;
  } else {
    normalizedQuery.lang = normalizedQuery.lang.toLowerCase();
    if (!LANG_CODE_RE.test(normalizedQuery.lang)) {
      const error = new Error('lang must be a valid BCP-47 language tag (e.g. en, hi, ta-IN)');
      error.code = 'VALIDATION_ERROR';
      if (req.baseUrl === '/v2') {
        return res.status(400).type('application/problem+json').json(problemDetails(error, req, 400));
      }
      return res.status(400).json({ error: 'Validation failed', messages: [error.message] });
    }
  }

  Object.defineProperty(req, 'query', {
    value: normalizedQuery,
    writable: true,
    enumerable: true,
    configurable: true
  });

  next();
});


router.use(appsRouter);
router.use(healthRouter);
router.use(meRouter);
router.use(developersRouter);
router.use(listsRouter);

// D6a (#217): opt-in XLM reconciliation worker. Disabled unless
// XLM_WATCH_INTERVAL_MS is set; its timer is unref'd so it never keeps a
// short-lived process alive. See docs/billing.html for the receiving-account,
// Fly-secret, production-price and alert-subscription steps that go with it.
startXlmWatcherFromEnv();

function errorHandler (err, req, res, _next) {
  if (!res.headersSent) {
    const status = getErrorStatusCode(err);
    if (req.baseUrl === '/v2') {
      const problem = problemDetails(err, req, status);
      if (problem.retryAfter !== undefined) {
        res.setHeader('Retry-After', problem.retryAfter);
      }
      res.status(status).type('application/problem+json').json(problem);
      return;
    }
    const errorType = status === 404
      ? 'Not Found'
      : status === 400
        ? 'Bad Request'
        : status === 504
          ? 'Gateway Timeout'
          : 'Internal Server Error';
    if (status === 504) {
      res.setHeader('Retry-After', problemDetails(err, req, status).retryAfter);
    }
    res.status(status).json({ error: errorType, message: err.message, url: req.url });
  }
}

router.use(errorHandler);

export { errorHandler };
export default router;
