'use strict';

import Express from 'express';
import gplayScraper from '@mradex77/google-play-scraper';
import qs from 'querystring';
import { query, param, body } from 'express-validator';

import {
  MAX_PAGE_SIZE,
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
  SEARCH_PRICES,
  PERMISSION_TYPE_NAMES,
  DEFAULT_COUNTRY,
  DEFAULT_LANG,
  COUNTRY_CODE_RE,
  LANG_CODE_RE
} from '../constants.js';
import { buildUrl, cleanUrls } from '../urlUtils.js';
import { problemDetails } from '../errors.js';
import { parseFields, projectFields } from '../fields.js';
import {
  validateAppList,
  validateApp,
  validateReviews,
  validateDataSafety,
  validatePermissions,
  validatePermissionsShort,
  validateSuggest,
  validateAvailability,
  validateBatch,
  HistoryListSchema,
  ChangesReportSchema
} from '../schemas.js';
import { buildExportStream, EXPORT_MAX_REVIEWS } from '../exportStream.js';
import { iteratePage } from '../iterators.js';
import { snapshotApp, getHistory, diffSnapshots, coverageOf } from '../history.js';
import { processReviews } from '../reviewUtils.js';
import gplay from '../gplayClient.js';
import {
  rejectUnknownQueryParams,
  whitelistedQuery,
  handleValidationErrors,
  toList,
  listPage,
  paginateList
} from './shared.js';

const router = Express.Router();

/* App search */
router.get('/apps/',
  query('q').optional().isString().trim().isLength({ min: 1 }).withMessage('Search query must be a non-empty string'),
  query('num').optional().isInt({ min: 1, max: MAX_PAGE_SIZE }).withMessage(`num must be between 1 and ${MAX_PAGE_SIZE}`),
  query('start').optional().isInt({ min: 0 }).withMessage('start must be a non-negative integer'),
  query('price').optional().isIn(SEARCH_PRICES).withMessage(`price must be one of: ${SEARCH_PRICES.join(', ')}`),
  query('fullDetail').optional().isIn(['true', 'false']).withMessage('fullDetail must be true or false'),
  handleValidationErrors,
  function (req, res, next) {
    if (!req.query.q) {
      return next();
    }

    if (!rejectUnknownQueryParams(req, res, ['q', 'num', 'price', 'fullDetail', 'country', 'lang'])) return;
    const opts = Object.assign(whitelistedQuery(req, ['country', 'lang']), {
      term: req.query.q,
      num: req.query.num ? parseInt(req.query.num, 10) : undefined
    });
    // Scraper 1.6 search surface (#280): price filter + fullDetail, typed
    // values only (H4) — never the raw query strings.
    if (req.query.price !== undefined) opts.price = req.query.price;
    if (req.query.fullDetail === 'true') opts.fullDetail = true;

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

    // Locale defaults are already normalized onto req.query by the router
    // middleware; forward them (#280 — previously accepted then dropped).
    gplay.suggest(Object.assign(whitelistedQuery(req, ['country', 'lang']), { term: req.query.suggest }))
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

    gplay.suggest(Object.assign(whitelistedQuery(req, ['country', 'lang']), { term: req.query.q }))
      .then((terms) => terms.map(toJSON))
      .then(toList)
      .then(d => validateSuggest(d, '/suggest'))
      .then(res.json.bind(res))
      .catch(next);
  });

/* App list */
router.get('/apps/', function (req, res, next) {
  const { num, start } = listPage(req);
  if (!rejectUnknownQueryParams(req, res, ['num', 'start', 'collection', 'category', 'age', 'country', 'lang', 'fullDetail'])) return;
  const listOpts = Object.assign(whitelistedQuery(req, ['collection', 'category', 'age', 'country', 'lang']), {
    num: Math.min(start + num, MAX_LIST_RESULTS)
  });
  // fullDetail (#280): real boolean only (H4) — the scraper list() schema
  // declares it boolean, a raw 'true' string would fail validation upstream.
  if (req.query.fullDetail === 'true') listOpts.fullDetail = true;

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

/* B4: cursor-paginated search iterator */
router.get('/apps/search',
  query('q').isString().trim().isLength({ min: 1 }).withMessage('Search query must be a non-empty string'),
  query('pageSize').optional().isInt({ min: 1, max: 100 }).withMessage('pageSize must be between 1 and 100'),
  query('cursor').optional().isString().trim().matches(/^[A-Za-z0-9_-]+$/).withMessage('cursor must be a nextToken'),
  query('price').optional().isIn(SEARCH_PRICES).withMessage(`price must be one of: ${SEARCH_PRICES.join(', ')}`),
  query('fullDetail').optional().isIn(['true', 'false']).withMessage('fullDetail must be true or false'),
  handleValidationErrors,
  function (req, res, next) {
    const params = {
      term: req.query.q,
      country: req.query.country,
      lang: req.query.lang,
      // NOTE (#280): searchIterator does not accept fullDetail upstream —
      // the scraper strips it, so results stay shallow on this endpoint.
      // The param is kept for parity with the GraphQL search field.
      fullDetail: req.query.fullDetail === 'true',
      pageSize: req.query.pageSize ? parseInt(req.query.pageSize, 10) : undefined
    };
    // price IS an iterator option (searchIteratorOptionsSchema) — forward it.
    if (req.query.price !== undefined) params.price = req.query.price;
    iteratePage(gplayScraper, 'search', params, req.query.cursor || null)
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
  query('fullDetail').optional().isIn(['true', 'false']).withMessage('fullDetail must be true or false'),
  handleValidationErrors,
  function (req, res, next) {
    if (!rejectUnknownQueryParams(req, res, ['country', 'lang', 'fullDetail'])) return;
    const opts = Object.assign(whitelistedQuery(req, ['country', 'lang']), {
      appId: req.params.appId
    });
    if (req.query.fullDetail === 'true') opts.fullDetail = true;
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

export default router;
