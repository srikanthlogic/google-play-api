'use strict';

import { test } from 'node:test';
import assert from 'node:assert';
import cors from 'cors';

import {
  corsOptions,
  ALLOWED_HEADERS,
  ALLOWED_METHODS,
  EXPOSED_HEADERS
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
