'use strict';

import Express from 'express';
import gplayScraper from '@mradex77/google-play-scraper';
import qs from 'querystring';
import { query, param, body, validationResult } from 'express-validator';import {
  MAX_PAGE_SIZE,
  DEFAULT_START,
  MAX_LIST_RESULTS,
  MAX_BATCH_APPS,
  MAX_BATCH_CONCURRENCY,
  MAX_AVAILABILITY_COUNTRIES,
  DEFAULT_REVIEWS_COUNT,
  MAX_REVIEWS_COUNT,
  SORT_HELPFUL,
  SORT_NEWEST,
  SORT_RATED,
  REVIEW_SCORES,
  REVIEW_DEVICES,
  PERMISSION_TYPE_NAMES,
  DEFAULT_COUNTRY,
  DEFAULT_LANG,
  COUNTRY_CODE_RE,
  LANG_CODE_RE
} from './constants.js';
import logger from './logger.js';
import { buildUrl, cleanUrls } from './urlUtils.js';
import { getErrorStatusCode, problemDetails } from './errors.js';
import { parseFields, projectFields } from './fields.js';
import {
  validateAppList,
  validateApp,
  validateReviews,
  validateDataSafety,
  validatePermissions,
  validatePermissionsShort,
  validateSuggest,
  validateStringArray,
  validateDeveloperApps,
  validateAvailability,
  validateBatch
} from './schemas.js';
import { cacheMiddleware } from './cache.js';
import { etagMiddleware } from './middleware/etag.js';
import { buildExportStream, EXPORT_MAX_REVIEWS } from './exportStream.js';
import { iteratePage } from './iterators.js';
import { buildHealthReport } from './health.js';
import { snapshotApp, getHistory, diffSnapshots, coverageOf } from './history.js';
import { HistoryListSchema, ChangesReportSchema } from './schemas.js';
import { processReviews } from './reviewUtils.js';
import { creditsHandler, usageHandler, keysHandler, createKeyHandler, topupHandler, invoicesHandler } from './me.js';
import gplay from './gplayClient.js';
import { startXlmWatcherFromEnv } from './billing/xlmScheduler.js';

const router = Express.Router();

// H4 (#192): HTTP query values are always strings, while the scraper's zod
// schemas declare non-string fields (paginate/fullDetail: boolean, throttle:
// number). Spreading raw req.query into gplay.* calls therefore 500s on any
// declared-but-wrong-typed key once retries are exhausted. Handlers build
// scraper opts from explicit whitelists via whitelistedQuery(); on /v2,
// rejectUnknownQueryParams() answers 400 (RFC 9457 problem doc) for
// undeclared params, while the deprecated /api/ surface keeps its lenient
// historical posture (unknown params ignored) until sunset.
const rejectUnknownQueryParams = (req, res, allowed) => {
  const unknown = Object.keys(req.query || {}).filter(key => !allowed.includes(key));
  if (unknown.length === 0) return true;
  if (req.baseUrl === '/v2') {
    const error = new Error(`Unknown query parameter(s): ${unknown.sort().join(', ')} (supported: ${allowed.join(', ')})`);
    error.code = 'VALIDATION_ERROR';
    res.status(400).type('application/problem+json').json(problemDetails(error, req, 400));
    return false;
  }
  return true;
};

const whitelistedQuery = (req, keys) => {
  const opts = {};
  for (const key of keys) {
    if (req.query[key] !== undefined && req.query[key] !== '') opts[key] = req.query[key];
  }
  return opts;
};

const handleValidationErrors = (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    const error = new Error(errors.array().map(err => err.msg).join('; '));
    error.code = 'VALIDATION_ERROR';
    if (req.baseUrl === '/v2') {
      res.status(400).type('application/problem+json').json(problemDetails(error, req, 400));
      return;
    }
    return res.status(400).json({
      error: 'Validation failed',
      messages: errors.array().map(err => err.msg)
    });
  }
  next();
};

const toList = (apps) => ({ results: apps });

// R2/D9: /v2/me reads are org-scoped and need an identified caller: an API
// key, or a WorkOS dashboard session (kind 'session', set only on /v2/me/*
// by the dashboard-session middleware and always org-scoped server-side).
// The global authenticate() middleware already runs for /v2/; this guard
// only refuses anonymous callers and the legacy /api mount.
const requireKeyAuth = (req, res, next) => {
  if (req.baseUrl === '/v2' && (req.auth?.kind === 'key' || req.auth?.kind === 'session')) return next();
  res.set('WWW-Authenticate', 'Bearer realm="google-play-api"');
  res.status(401).type('application/problem+json').json({
    type: 'about:blank#UNAUTHORIZED',
    title: 'Unauthorized',
    status: 401,
    code: 'UNAUTHORIZED',
    detail: 'A valid API key is required for /v2/me endpoints.'
  });
};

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

/* App search */
router.get('/apps/',
  query('q').optional().isString().trim().isLength({ min: 1 }).withMessage('Search query must be a non-empty string'),
  query('num').optional().isInt({ min: 1, max: MAX_PAGE_SIZE }).withMessage(`num must be between 1 and ${MAX_PAGE_SIZE}`),
  query('start').optional().isInt({ min: 0 }).withMessage('start must be a non-negative integer'),
  handleValidationErrors,
  function (req, res, next) {
    if (!req.query.q) {
      return next();
    }

    if (!rejectUnknownQueryParams(req, res, ['q', 'num', 'country', 'lang'])) return;
    const opts = Object.assign(whitelistedQuery(req, ['country', 'lang']), {
      term: req.query.q,
      num: req.query.num ? parseInt(req.query.num, 10) : undefined
    });

    gplay.search(opts)
      .then((apps) => apps.map(cleanUrls(req)))
      .then(toList)
      .then(d => validateAppList(d, '/apps/search'))
      .then(res.json.bind(res))
      .catch(next);
  });

/* Search suggest (legacy: ?suggest= on /apps/) */
router.get('/apps/',
  query('suggest').optional().isString().trim().isLength({ min: 1 }).withMessage('suggest must be a non-empty string'),
  handleValidationErrors,
  function (req, res, next) {
    if (!req.query.suggest) {
      return next();
    }

    // Deprecated in favor of GET /suggest — signal on v1 per RFC 9745.
    if (req.baseUrl === '/api') {
      res.setHeader('Deprecation', 'true');
      res.setHeader('Link', `<${buildUrl(req, '/suggest')}?${qs.stringify({ q: req.query.suggest, country: req.query.country, lang: req.query.lang })}>; rel="alternate"`);
    }

    const toJSON = (term) => ({
      term,
      url: buildUrl(req, '/apps/') + '?' + qs.stringify({ q: term })
    });

    gplay.suggest({ term: req.query.suggest })
      .then((terms) => terms.map(toJSON))
      .then(toList)
      .then(d => validateSuggest(d, '/apps/suggest'))
      .then(res.json.bind(res))
      .catch(next);
  });

/* Search suggest (v2 promotion of the legacy ?suggest= param) */
router.get('/suggest',
  query('q').exists().withMessage('q is required (the partial search term to complete, e.g. q=spot)')
    .isString().trim().isLength({ min: 1 }).withMessage('q must be a non-empty string'),
  handleValidationErrors,
  function (req, res, next) {
    const toJSON = (term) => ({
      term,
      url: buildUrl(req, '/apps/') + '?' + qs.stringify({ q: term })
    });

    gplay.suggest({ term: req.query.q })
      .then((terms) => terms.map(toJSON))
      .then(toList)
      .then(d => validateSuggest(d, '/suggest'))
      .then(res.json.bind(res))
      .catch(next);
  });

// Shared offset-pagination for list()-backed endpoints. The scraper has no
// `start` offset and hard-caps results at MAX_LIST_RESULTS (200), so pages
// are emulated by fetching start + num and slicing. `next` is only emitted
// when another full page can exist within the cap — never a dangling link to
// an empty page at/after 200.
const listPage = (req) => {
  const num = Math.min(parseInt(req.query.num || String(MAX_LIST_RESULTS), 10) || MAX_LIST_RESULTS, MAX_LIST_RESULTS);
  const start = Math.max(parseInt(req.query.start || String(DEFAULT_START), 10) || 0, 0);
  return { num, start };
};

function paginateList (req, path, num, start) {
  return function paginate (apps) {
    if (start - num >= 0 && start - num < MAX_LIST_RESULTS) {
      req.query.start = start - num;
      apps.prev = buildUrl(req, path) + '?' + qs.stringify(req.query);
    }

    if (start + num < MAX_LIST_RESULTS) {
      req.query.start = start + num;
      apps.next = buildUrl(req, path) + '?' + qs.stringify(req.query);
    }

    return apps;
  };
}

/* App list */
router.get('/apps/', function (req, res, next) {
  const { num, start } = listPage(req);
  if (!rejectUnknownQueryParams(req, res, ['num', 'start', 'collection', 'category', 'age', 'country', 'lang'])) return;
  const listOpts = Object.assign(whitelistedQuery(req, ['collection', 'category', 'age', 'country', 'lang']), {
    num: Math.min(start + num, MAX_LIST_RESULTS)
  });

  gplay.list(listOpts)
    .then((apps) => apps.slice(start, start + num))
    .then((apps) => apps.map(cleanUrls(req)))
    .then(toList).then(paginateList(req, '/apps/', num, start))
    .then(res.json.bind(res))
    .catch(next);
});

/* B3: streaming reviews export (NDJSON or CSV) */
router.get('/apps/:appId/reviews/export',
  param('appId').isString().trim().isLength({ min: 1 }).withMessage('appId is required'),
  query('format').optional().isIn(['ndjson', 'csv']).withMessage('format must be ndjson or csv'),
  query('sort').optional().isIn(['helpful', 'rated', 'newest']).withMessage('sort must be helpful, rated, or newest'),
  query('score').optional().isInt({ min: REVIEW_SCORES[0], max: REVIEW_SCORES[REVIEW_SCORES.length - 1] }).withMessage(`score must be an integer between ${REVIEW_SCORES[0]} and ${REVIEW_SCORES[REVIEW_SCORES.length - 1]}`),
  query('device').optional().isIn(REVIEW_DEVICES).withMessage(`device must be one of: ${REVIEW_DEVICES.join(', ')}`),
  query('country').optional().matches(COUNTRY_CODE_RE).withMessage('country must be an ISO 3166-1 alpha-2 code'),
  query('lang').optional().matches(LANG_CODE_RE).withMessage('lang must be a BCP-47 tag'),
  query('userdata').optional().isIn(['true', 'false']).withMessage('userdata must be true or false'),
  handleValidationErrors,
  function (req, res, next) {
    const format = req.query.format === 'csv' ? 'csv' : 'ndjson';
    if (!rejectUnknownQueryParams(req, res, ['format', 'sort', 'score', 'device', 'country', 'lang', 'userdata'])) return;
    const iterOpts = Object.assign(whitelistedQuery(req, ['country', 'lang']), {
      appId: req.params.appId,
      country: req.query.country || DEFAULT_COUNTRY,
      // Honor the validated ?sort= (previously accepted then ignored).
      sort: req.query.sort === 'helpful' ? SORT_HELPFUL : req.query.sort === 'rated' ? SORT_RATED : SORT_NEWEST
    });
    if (req.query.score !== undefined) iterOpts.score = parseInt(req.query.score, 10);
    if (req.query.device !== undefined) iterOpts.device = req.query.device;
    // Server-side fetch sizing (perf pass): the scraper default is 150 rows
    // per upstream page; larger pages cut round trips on the 10k-cap export.
    // EXPORT_PAGE_SIZE clamps to the scraper max (4500); default 500 pending
    // live A/B against the 150 baseline.
    const exportPageSize = Math.min(4500, Math.max(1, parseInt(process.env.EXPORT_PAGE_SIZE || '500', 10) || 500));
    iterOpts.pageSize = exportPageSize;
    const iter = gplayScraper.reviewsIterator(iterOpts);
    res.setHeader('Content-Type', format === 'csv' ? 'text/csv; charset=utf-8' : 'application/x-ndjson; charset=utf-8');
    res.setHeader('X-Export-Cap', String(EXPORT_MAX_REVIEWS));
    buildExportStream(iter, format, { includeIdentity: req.query.userdata === 'true' })
      .on('error', next)
      .pipe(res);
  });

/* C5: upstream health snapshot — instant by default, ?probe=true does a live upstream fetch */
router.get('/health',
  query('probe').optional().isBoolean().withMessage('probe must be a boolean'),
  handleValidationErrors,
  function (req, res, next) {
    buildHealthReport({ probe: req.query.probe === 'true' })
      .then(report => res.json(report))
      .catch(next);
  });

/* R2/D9: self-service reads for the authenticated org (never another org) */
router.get('/me/credits', requireKeyAuth, creditsHandler);
router.get('/me/usage', requireKeyAuth, usageHandler);
router.get('/me/keys', requireKeyAuth, keysHandler);
router.post('/me/keys', requireKeyAuth, createKeyHandler);
router.post('/me/topup', requireKeyAuth, topupHandler);
router.get('/me/invoices', requireKeyAuth, invoicesHandler);

/* B4: cursor-paginated search iterator */
router.get('/apps/search',
  query('q').isString().trim().isLength({ min: 1 }).withMessage('Search query must be a non-empty string'),
  query('pageSize').optional().isInt({ min: 1, max: 100 }).withMessage('pageSize must be between 1 and 100'),
  query('cursor').optional().isString().trim().matches(/^[A-Za-z0-9_-]+$/).withMessage('cursor must be a nextToken'),
  handleValidationErrors,
  function (req, res, next) {
    const params = {
      term: req.query.q,
      country: req.query.country,
      lang: req.query.lang,
      fullDetail: req.query.fullDetail === 'true',
      pageSize: req.query.pageSize ? parseInt(req.query.pageSize, 10) : undefined
    };
    iteratePage(gplayScraper, 'search', params, req.query.cursor || null)
      .then(({ results, nextToken }) =>
        res.json({ results: results.map(cleanUrls(req)), nextToken }))
      .catch(next);
  });

/* B4: cursor-paginated developer apps iterator */
router.get('/developers/:devId/apps',
  param('devId').isString().trim().isLength({ min: 1 }).withMessage('devId is required'),
  query('pageSize').optional().isInt({ min: 1, max: 100 }).withMessage('pageSize must be between 1 and 100'),
  query('cursor').optional().isString().trim().matches(/^[A-Za-z0-9_-]+$/).withMessage('cursor must be a nextToken'),
  handleValidationErrors,
  function (req, res, next) {
    const params = {
      devId: req.params.devId,
      country: req.query.country,
      lang: req.query.lang,
      fullDetail: req.query.fullDetail === 'true',
      pageSize: req.query.pageSize ? parseInt(req.query.pageSize, 10) : undefined
    };
    iteratePage(gplayScraper, 'developer', params, req.query.cursor || null)
      .then(({ results, nextToken }) =>
        res.json({ results: results.map(cleanUrls(req)), nextToken }))
      .catch(next);
  });

/* App detail */
router.get('/apps/:appId',
  param('appId').isString().trim().isLength({ min: 1 }).withMessage('appId is required'),
  query('fields').optional().isString().trim().isLength({ min: 1 }).withMessage('fields must be a comma-separated list of field names'),
  handleValidationErrors,
  function (req, res, next) {
    let projection = null;
    if (req.query.fields) {
      const parsed = parseFields(req.query.fields);
      if (parsed.error) {
        const error = new Error(parsed.error);
        error.code = 'VALIDATION_ERROR';
        if (req.baseUrl === '/v2') {
          return res.status(400).type('application/problem+json').json(problemDetails(error, req, 400));
        }
        return res.status(400).json({ error: 'Validation failed', messages: [parsed.error] });
      }
      projection = parsed.fields;
    }

    if (!rejectUnknownQueryParams(req, res, ['fields', 'country', 'lang'])) return;
    const opts = Object.assign(whitelistedQuery(req, ['country', 'lang']), {
      appId: req.params.appId
    });
    gplay.app(opts)
      .then(cleanUrls(req))
      .then(d => validateApp(d, '/apps/:appId'))
      .then(d => {
        // B9: record a history snapshot off the critical path (never awaited).
        // Use the resolved locale (env defaults applied), not raw query strings,
        // so the snapshot lands under the same key the history read uses.
        snapshotApp(d, opts.country, opts.lang);
        return d;
      })
      .then(d => (projection ? projectFields(d, projection) : d))
      .then(res.json.bind(res))
      .catch(next);
  });

/**
 * B9/#258: read a timeline, seeding one baseline from upstream when the app
 * has never been observed. Seeding goes through the shared resilience stack
 * (gplay proxy: cache → retry → timeout → breaker), honours ?country/?lang and
 * is schema-validated before it is persisted. `?seed=false` opts out; history
 * and changes carry no credit cost, so the one-time fetch adds no charge.
 */
async function readTimeline (appId, country, lang, { seed }) {
  let snapshots = await getHistory(appId, country, lang);
  if (snapshots.length || !seed) return snapshots;
  const app = await gplay.app({ appId, country, lang });
  validateApp(app, '/apps/:appId');
  await snapshotApp(app, country, lang);
  snapshots = await getHistory(appId, country, lang);
  return snapshots;
}

/* B9: snapshot timeline for one app (oldest first), with coverage metadata */
router.get('/apps/:appId/history',
  param('appId').isString().trim().isLength({ min: 1 }).withMessage('appId is required'),
  query('country').optional().isString().trim().isLength({ min: 2, max: 2 })
    .withMessage('country must be a 2-letter code'),
  query('lang').optional().isString().trim().isLength({ min: 2 })
    .withMessage('lang must be a language tag'),
  query('seed').optional().isIn(['true', 'false']).withMessage('seed must be true or false'),
  handleValidationErrors,
  function (req, res, next) {
    if (!rejectUnknownQueryParams(req, res, ['country', 'lang', 'seed'])) return;
    const appId = req.params.appId;
    const country = (req.query.country || DEFAULT_COUNTRY).toUpperCase();
    const lang = (req.query.lang || DEFAULT_LANG).toLowerCase();
    const seed = req.query.seed !== 'false';
    readTimeline(appId, country, lang, { seed })
      .then((snapshots) => {
        const coverage = coverageOf(snapshots);
        if (req.baseUrl === '/v2') {
          const parsed = HistoryListSchema.safeParse({ appId, snapshots, coverage });
          if (!parsed.success) return next(new Error('History response failed schema validation'));
          return res.json(parsed.data);
        }
        res.json({ results: snapshots });
      })
      .catch(next);
  });

/* B9: field-level changes since a date, with coverage metadata */
router.get('/apps/:appId/changes',
  param('appId').isString().trim().isLength({ min: 1 }).withMessage('appId is required'),
  query('since').optional().isISO8601().withMessage('since must be an ISO 8601 date'),
  query('country').optional().isString().trim().isLength({ min: 2, max: 2 })
    .withMessage('country must be a 2-letter code'),
  query('lang').optional().isString().trim().isLength({ min: 2 })
    .withMessage('lang must be a language tag'),
  query('seed').optional().isIn(['true', 'false']).withMessage('seed must be true or false'),
  handleValidationErrors,
  function (req, res, next) {
    if (!rejectUnknownQueryParams(req, res, ['country', 'lang', 'since', 'seed'])) return;
    const appId = req.params.appId;
    const country = (req.query.country || DEFAULT_COUNTRY).toUpperCase();
    const lang = (req.query.lang || DEFAULT_LANG).toLowerCase();
    const since = req.query.since || null;
    const seed = req.query.seed !== 'false';
    readTimeline(appId, country, lang, { seed })
      .then((snapshots) => {
        const changes = diffSnapshots(snapshots, since);
        const coverage = coverageOf(snapshots);
        if (req.baseUrl === '/v2') {
          const parsed = ChangesReportSchema.safeParse({ appId, since, changes, coverage });
          if (!parsed.success) return next(new Error('Changes response failed schema validation'));
          return res.json(parsed.data);
        }
        res.json({ results: changes });
      })
      .catch(next);
  });

/* Batch app details */
router.post('/apps/batch',
  body('appIds').exists().withMessage('appIds is required (array of app IDs, e.g. ["com.duolingo","com.spotify.music"])'),
  body('appIds').isArray().withMessage('appIds must be an array of app IDs'),
  body('appIds').notEmpty().withMessage('appIds must contain at least one app ID'),
  body('appIds.*').isString().trim().isLength({ min: 1 }).withMessage('appIds entries must be non-empty strings'),
  body('concurrency').optional().isInt({ min: 1, max: MAX_BATCH_CONCURRENCY }).withMessage(`concurrency must be between 1 and ${MAX_BATCH_CONCURRENCY}`),
  query('fields').optional().isString().trim().isLength({ min: 1 }).withMessage('fields must be a comma-separated list of field names'),
  handleValidationErrors,
  function (req, res, next) {
    let projection = null;
    if (req.query.fields) {
      const parsed = parseFields(req.query.fields);
      if (parsed.error) {
        const error = new Error(parsed.error);
        error.code = 'VALIDATION_ERROR';
        if (req.baseUrl === '/v2') {
          return res.status(400).type('application/problem+json').json(problemDetails(error, req, 400));
        }
        return res.status(400).json({ error: 'Validation failed', messages: [parsed.error] });
      }
      projection = parsed.fields;
    }

    const appIds = [...new Set(req.body.appIds.map((id) => id.trim()))];
    if (appIds.length === 0) {
      const error = new Error('appIds must contain at least one app ID');
      error.code = 'VALIDATION_ERROR';
      if (req.baseUrl === '/v2') {
        return res.status(400).type('application/problem+json').json(problemDetails(error, req, 400));
      }
      return res.status(400).json({ error: 'Validation failed', messages: [error.message] });
    }
    if (appIds.length > MAX_BATCH_APPS) {
      const error = new Error(`appIds supports at most ${MAX_BATCH_APPS} apps per request (got ${req.body.appIds.length})`);
      error.code = 'VALIDATION_ERROR';
      if (req.baseUrl === '/v2') {
        return res.status(400).type('application/problem+json').json(problemDetails(error, req, 400));
      }
      return res.status(400).json({ error: 'Validation failed', messages: [error.message] });
    }

    gplay.apps({
      appIds,
      // Default 5 (env-tunable): baseline sweep showed 1→5 ≈ −27% latency,
      // 5→10 within noise. Callers can still pass explicit concurrency 1–20.
      concurrency: req.body.concurrency ? parseInt(req.body.concurrency, 10) : Math.min(MAX_BATCH_CONCURRENCY, Math.max(1, parseInt(process.env.BATCH_DEFAULT_CONCURRENCY || '5', 10) || 5)),
      country: req.query.country,
      lang: req.query.lang
    })
      .then((settled) => settled.map((entry) => entry.status === 'fulfilled'
        ? { appId: entry.appId, status: entry.status, app: cleanUrls(req)(entry.app) }
        : { appId: entry.appId, status: entry.status, error: entry.error?.message ?? String(entry.error) }))
      .then(toList)
      .then(d => validateBatch(d, '/apps/batch'))
      .then((d) => {
        if (!projection) return d;
        d.results = d.results.map((entry) => entry.status === 'fulfilled'
          ? { ...entry, app: projectFields(entry.app, projection) }
          : entry);
        return d;
      })
      .then(res.json.bind(res))
      .catch(next);
  });

/* Similar apps */
router.get('/apps/:appId/similar',
  param('appId').isString().trim().isLength({ min: 1 }).withMessage('appId is required'),
  handleValidationErrors,
  function (req, res, next) {
    if (!rejectUnknownQueryParams(req, res, ['country', 'lang'])) return;
    const opts = Object.assign(whitelistedQuery(req, ['country', 'lang']), {
      appId: req.params.appId
    });
    gplay.similar(opts)
      .then((apps) => apps.map(cleanUrls(req)))
      .then(toList)
      .then(d => validateAppList(d, '/apps/:appId/similar'))
      .then(res.json.bind(res))
      .catch(next);
  });

/* Data Safety */
router.get('/apps/:appId/datasafety',
  param('appId').isString().trim().isLength({ min: 1 }).withMessage('appId is required'),
  handleValidationErrors,
  function (req, res, next) {
    if (!rejectUnknownQueryParams(req, res, ['country', 'lang'])) return;
    const opts = Object.assign(whitelistedQuery(req, ['country', 'lang']), { appId: req.params.appId });
    gplay.dataSafety(opts)
      .then(toList)
      .then(d => validateDataSafety(d, '/apps/:appId/datasafety'))
      .then(res.json.bind(res))
      .catch(next);
  });

/* App permissions */
router.get('/apps/:appId/permissions',
  param('appId').isString().trim().isLength({ min: 1 }).withMessage('appId is required'),
  query('short').optional().isIn(['true', 'false']).withMessage('short must be true or false'),
  handleValidationErrors,
  function (req, res, next) {
    if (!rejectUnknownQueryParams(req, res, ['country', 'lang', 'short'])) return;
    const short = req.query.short === 'true';
    const opts = Object.assign(whitelistedQuery(req, ['country', 'lang']), { appId: req.params.appId });
    // Scraper declares `short: boolean` — pass a real boolean, never the
    // raw query string (H4 typed-whitelist rule).
    if (short) opts.short = true;
    gplay.permissions(opts)
      .then((perms) => {
        // short=true: unique common-permission names (strings), not entries.
        if (short || !Array.isArray(perms)) return { results: perms };
        return {
          results: perms.map((p) => ({
            ...p,
            type: PERMISSION_TYPE_NAMES[p.type] ?? String(p.type)
          }))
        };
      })
      .then(d => (short
        ? validatePermissionsShort(d, '/apps/:appId/permissions')
        : validatePermissions(d, '/apps/:appId/permissions')))
      .then(res.json.bind(res))
      .catch(next);
  });

/* Country availability */
router.get('/apps/:appId/availability',
  param('appId').isString().trim().isLength({ min: 1 }).withMessage('appId is required'),
  query('countries').exists().withMessage('countries parameter is required (comma-separated ISO 3166-1 alpha-2 codes, e.g. countries=IN,US,GB)'),
  handleValidationErrors,
  function (req, res, next) {
    const codes = req.query.countries
      .split(',')
      .map((code) => code.trim().toUpperCase())
      .filter((code) => code.length > 0);

    const badCodes = codes.filter((code) => !COUNTRY_CODE_RE.test(code));
    if (badCodes.length > 0) {
      const error = new Error(`countries must be comma-separated ISO 3166-1 alpha-2 codes; invalid: ${badCodes.join(', ')}`);
      error.code = 'VALIDATION_ERROR';
      if (req.baseUrl === '/v2') {
        return res.status(400).type('application/problem+json').json(problemDetails(error, req, 400));
      }
      return res.status(400).json({ error: 'Validation failed', messages: [error.message] });
    }

    if (codes.length === 0) {
      const error = new Error('countries must contain at least one ISO 3166-1 alpha-2 code');
      error.code = 'VALIDATION_ERROR';
      if (req.baseUrl === '/v2') {
        return res.status(400).type('application/problem+json').json(problemDetails(error, req, 400));
      }
      return res.status(400).json({ error: 'Validation failed', messages: [error.message] });
    }

    if (codes.length > MAX_AVAILABILITY_COUNTRIES) {
      const error = new Error(`countries supports at most ${MAX_AVAILABILITY_COUNTRIES} codes per request (got ${codes.length})`);
      error.code = 'VALIDATION_ERROR';
      if (req.baseUrl === '/v2') {
        return res.status(400).type('application/problem+json').json(problemDetails(error, req, 400));
      }
      return res.status(400).json({ error: 'Validation failed', messages: [error.message] });
    }

    // 10 parallel country probes (scraper default 5, max 20): availability
    // was the slowest tail in demo telemetry (45s timeouts at concurrency 5
    // under load); each probe is one upstream app-page fetch.
    gplay.availability({ appId: req.params.appId, countries: codes, concurrency: 10 })
      .then((result) => validateAvailability(result, '/apps/:appId/availability'))
      .then((result) => {
        const countries = {};
        for (const [code, entry] of Object.entries(result.countries)) {
          countries[code.toUpperCase()] = {
            available: entry.status === 'available',
            status: entry.status,
            ...(entry.message !== undefined ? { message: entry.message } : {})
          };
        }
        return { appId: result.appId, countries };
      })
      .then(res.json.bind(res))
      .catch(next);
  });

/* App reviews */
router.get('/apps/:appId/reviews',
  param('appId').isString().trim().isLength({ min: 1 }).withMessage('appId is required'),
  query('num').optional().isInt({ min: 1, max: MAX_REVIEWS_COUNT }).withMessage(`num must be between 1 and ${MAX_REVIEWS_COUNT}`),
  query('sort').optional().isIn(['helpful', 'rated', 'newest']).withMessage('sort must be helpful, rated, or newest'),
  query('score').optional().isInt({ min: REVIEW_SCORES[0], max: REVIEW_SCORES[REVIEW_SCORES.length - 1] }).withMessage(`score must be an integer between ${REVIEW_SCORES[0]} and ${REVIEW_SCORES[REVIEW_SCORES.length - 1]}`),
  query('device').optional().isIn(REVIEW_DEVICES).withMessage(`device must be one of: ${REVIEW_DEVICES.join(', ')}`),
  query('userdata').optional().isIn(['true', 'false']).withMessage('userdata must be true or false'),
  query('replies').optional().isIn(['true', 'false']).withMessage('replies must be true or false'),
  handleValidationErrors,
  function (req, res, next) {
    if (!rejectUnknownQueryParams(req, res, ['num', 'sort', 'score', 'device', 'country', 'lang', 'userdata', 'replies', 'nextPaginationToken'])) return;
    const opts = Object.assign(whitelistedQuery(req, ['country', 'lang', 'nextPaginationToken']), {
      appId: req.params.appId,
      num: req.query.num ? parseInt(req.query.num, 10) : DEFAULT_REVIEWS_COUNT
    });
    // Single-page fetch so the scraper returns a real nextPaginationToken:
    // with paginate=false its accumulator always returns token null, which
    // silently broke cursor paging on this route (#238 follow-up, found by
    // the sentinel demo agent paging exhaustively).
    opts.paginate = true;
    opts.pageSize = opts.num;
    // Server-side review filters (scraper 1.4 #139): typed values only —
    // the scraper's zod schemas declare score as an int literal union.
    if (req.query.score !== undefined) opts.score = parseInt(req.query.score, 10);
    if (req.query.device !== undefined) opts.device = req.query.device;

    const includeUserData = req.query.userdata === 'true';
    const includeReplies = req.query.replies === 'true';

    // Sort criteria - Helpful, Most rated, and Newest reviews
    // https://github.com/facundoolano/google-play-scraper/blob/89202849f6054f6ac64790a385abc3c18ae98df1/lib/constants.js#L69C7-L69C7
    opts.sort = req.query.sort === 'helpful' ? SORT_HELPFUL : req.query.sort === 'rated' ? SORT_RATED : SORT_NEWEST;

    gplay.reviews(opts)
      .then(reviews => processReviews(reviews, includeUserData, includeReplies))
      .then(toList)
      .then(d => validateReviews(d, '/apps/:appId/reviews'))
      .then(res.json.bind(res))
      .catch(next);
  });
/* Apps by developer */
router.get('/developers/:devId/',
  param('devId').isString().trim().isLength({ min: 1 }).withMessage('devId is required'),
  handleValidationErrors,
  function (req, res, next) {
    if (!rejectUnknownQueryParams(req, res, ['num', 'country', 'lang'])) return;
    const opts = Object.assign(whitelistedQuery(req, ['country', 'lang']), {
      devId: req.params.devId,
      num: req.query.num ? parseInt(req.query.num, 10) : undefined
    });

    gplay.developer(opts)
      .then((apps) => apps.map(cleanUrls(req)))
      .then((apps) => ({
        devId: req.params.devId,
        apps
      }))
      .then(d => validateDeveloperApps(d, '/developers/:devId/'))
      .then(res.json.bind(res))
      .catch(next);
  });

/* Developer list (not supported) */
router.get('/developers/', (req, res) =>
  res.status(400).json({
    message: 'Please specify a developer id.',
    example: buildUrl(req, '/developers/' + qs.escape('Wikimedia Foundation'))
  }));

/* List of apps by category and collection */
router.get('/lists/',
  query('category').notEmpty().withMessage('category parameter is required'),
  query('collection').notEmpty().withMessage('collection parameter is required'),
  query('num').optional().isInt({ min: 1, max: MAX_PAGE_SIZE }).withMessage(`num must be between 1 and ${MAX_PAGE_SIZE}`),
  query('start').optional().isInt({ min: 0 }).withMessage('start must be a non-negative integer'),
  handleValidationErrors,
  function (req, res, next) {
    const { num, start } = listPage(req);
    const opts = Object.assign({ term: req.query.q, country: req.query.country }, req.query);

    opts.num = Math.min(start + num, MAX_LIST_RESULTS);

    gplay.list(opts)
      .then((apps) => apps.slice(start, start + num))
      .then((apps) => apps.map(cleanUrls(req)))
      .then(toList)
      .then(d => validateAppList(d, '/lists/'))
      .then(paginateList(req, '/lists/', num, start))
      .then(res.json.bind(res))
      .catch(next);
  });

/* Category list */
router.get('/categories/', async (req, res, next) => {
  try {
    res.json(validateStringArray(Object.keys(gplay.category)));
  } catch (error) {
    next(error); // Pass the error to Express's error-handling middleware
  }
});

/* Collection list */
router.get('/collections/', async (req, res, next) => {
  try {
    res.json(validateStringArray(Object.keys(gplay.collection)));
  } catch (error) {
    next(error); // Pass the error to Express's error-handling middleware
  }
});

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
