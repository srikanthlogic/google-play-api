'use strict';

import qs from 'querystring';
import { validationResult } from 'express-validator';

import { MAX_LIST_RESULTS, DEFAULT_START } from '../constants.js';
import { problemDetails } from '../errors.js';
import { buildUrl } from '../urlUtils.js';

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

export {
  rejectUnknownQueryParams,
  whitelistedQuery,
  handleValidationErrors,
  toList,
  requireKeyAuth,
  listPage,
  paginateList
};
