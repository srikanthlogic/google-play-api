'use strict';

import { test } from 'node:test';
import assert from 'node:assert';
import cors from 'cors';

import {
  corsOptions,
  ALLOWED_HEADERS,
  ALLOWED_METHODS,
  EXPOSED_HEADERS,
  AUTHENTICATED_SURFACE_PREFIXES,
  isAuthenticatedSurface,
  allowedOriginsFromEnv,
  corsOptionsForRequest
} from '../lib/cors.js';

function run(options, method = 'GET') {
  const headers = {};
  const res = {
    statusCode: 200,
    setHeader(name, value) {
      headers[name.toLowerCase()] = value;
    },
    getHeader(name) {
      return headers[name.toLowerCase()];
    },
    end() {
      this.ended = true;
    },
    removeHeader(name) {
      delete headers[name.toLowerCase()];
    },
    set statusCode_(ignored) {},
    get statusCode_() {
      return this.statusCode;
    }
  };
  const req = {
    method,
    headers: {
      origin: 'https://app.example.com',
      'access-control-request-method': 'GET',
      'access-control-request-headers': 'authorization, x-api-key'
    }
  };
  cors(options)(req, res, () => {});
  return headers;
}

test('browser callers can send an API key in either header', () => {
  const headers = run(corsOptions, 'OPTIONS');
  const allowed = headers['access-control-allow-headers'].toLowerCase();
  assert.match(allowed, /authorization/);
  assert.match(allowed, /x-api-key/);
  assert.match(allowed, /content-type/);
});

test('metering and cache headers are readable cross-origin', () => {
  const exposed = run(corsOptions)['access-control-expose-headers'].toLowerCase();
  for (const name of [
    'x-credits-charged',
    'x-ratelimit-plan',
    'x-cache',
    'x-data-stale',
    'retry-after'
  ]) {
    assert.ok(exposed.includes(name), `${name} must be exposed`);
  }
});

test('credentials are never allowed alongside a wildcard origin', () => {
  const headers = run(corsOptions);
  assert.equal(headers['access-control-allow-origin'], '*');
  assert.equal(headers['access-control-allow-credentials'], undefined);
});

test('preflight is cacheable and POST is limited to the documented use', () => {
  assert.equal(corsOptions.maxAge, 600);
  assert.deepEqual([...ALLOWED_METHODS], ['GET', 'HEAD', 'POST', 'OPTIONS']);
  assert.ok(!ALLOWED_METHODS.includes('PUT'));
  assert.ok(!ALLOWED_METHODS.includes('DELETE'));
});

test('the policy lists no duplicates', () => {
  for (const list of [ALLOWED_HEADERS, EXPOSED_HEADERS, ALLOWED_METHODS]) {
    assert.equal(new Set(list).size, list.length);
  }
});

// --- G2 (#266): authenticated surfaces are narrowed ---------------------------

function runForRequest(req) {
  const headers = {};
  const res = {
    statusCode: 200,
    setHeader(name, value) { headers[name.toLowerCase()] = value; },
    getHeader(name) { return headers[name.toLowerCase()]; },
    end() { this.ended = true; },
    removeHeader(name) { delete headers[name.toLowerCase()]; }
  };
  cors(corsOptionsForRequest(req))(req, res, () => {});
  return headers;
}

const authedReq = (overrides = {}) => ({
  method: 'GET',
  path: '/v2/me/credits',
  headers: { origin: 'https://evil.example.com', host: 'api.example.com' },
  ...overrides
});

test('authenticated surfaces are /v2/me and /v2/admin only', () => {
  assert.deepEqual([...AUTHENTICATED_SURFACE_PREFIXES], ['/v2/me', '/v2/admin']);
  for (const p of ['/v2/me', '/v2/me/credits', '/v2/me/keys', '/v2/admin', '/v2/admin/usage']) {
    assert.equal(isAuthenticatedSurface(p), true, p);
  }
  for (const p of ['/v2/apps', '/v2/graphql', '/v2/metrics', '/api/me/credits', '/v2/health']) {
    assert.equal(isAuthenticatedSurface(p), false, p);
  }
});

test('public surface keeps the wildcard policy untouched', () => {
  const opts = corsOptionsForRequest(authedReq({ path: '/v2/apps/com.example.app' }));
  assert.equal(opts, corsOptions);
  assert.equal(opts.origin, '*');
});

test('authenticated surface without an Origin header is unaffected (non-browser caller)', () => {
  const req = authedReq({ headers: { host: 'api.example.com' } });
  assert.equal(corsOptionsForRequest(req), corsOptions);
});

test('same-origin dashboard calls are reflected on authenticated surfaces', () => {
  const req = authedReq({ headers: { origin: 'https://api.example.com', host: 'api.example.com' } });
  assert.equal(corsOptionsForRequest(req).origin, 'https://api.example.com');
});

test('cross-origin reads on authenticated surfaces get no Allow-Origin unless allowlisted', () => {
  const saved = process.env.CORS_ALLOWED_ORIGINS;
  try {
    delete process.env.CORS_ALLOWED_ORIGINS;
    assert.equal(corsOptionsForRequest(authedReq()).origin, false);
    const headers = runForRequest(authedReq());
    assert.equal(headers['access-control-allow-origin'], undefined);

    process.env.CORS_ALLOWED_ORIGINS = 'https://app.example.com, https://evil.example.com/';
    assert.equal(corsOptionsForRequest(authedReq()).origin, 'https://evil.example.com');
    assert.deepEqual(allowedOriginsFromEnv(), ['https://app.example.com', 'https://evil.example.com']);
  } finally {
    if (saved === undefined) delete process.env.CORS_ALLOWED_ORIGINS;
    else process.env.CORS_ALLOWED_ORIGINS = saved;
  }
});

test('malformed Origin headers never reflect on authenticated surfaces', () => {
  const req = authedReq({ headers: { origin: 'not a url', host: 'api.example.com' } });
  assert.equal(corsOptionsForRequest(req).origin, false);
});
