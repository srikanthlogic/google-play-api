'use strict';

import { test, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'production';
process.env.UPSTREAM_TIMEOUT_MS = '150';

const calls = [];
let failNext = 0;

const fake = {
  category: { GAME: 'GAME' },
  collection: { TOP_SELLING: 'TOP_SELLING' },
  sort: { NEWEST: 2 },
  app: async (opts) => {
    calls.push(opts);
    if (failNext > 0) {
      failNext -= 1;
      throw new Error('transient upstream failure');
    }
    return { appId: opts.appId, title: 'Fake App' };
  },
  privateHelper: 'not-a-function'
};

mock.module('@mradex77/google-play-scraper', {
  namedExports: {},
  defaultExport: fake
});

const { default: gplay } = await import('../lib/gplayClient.js');
const { resetCache } = await import('../lib/cache.js');
const { resetBreaker } = await import('../lib/breaker.js');

beforeEach(() => {
  calls.length = 0;
  failNext = 0;
  resetCache();
  resetBreaker();
});

test('non-function scraper properties pass through untouched', () => {
  assert.deepEqual(gplay.category, { GAME: 'GAME' });
  assert.deepEqual(gplay.collection, { TOP_SELLING: 'TOP_SELLING' });
  assert.equal(gplay.privateHelper, 'not-a-function');
});

test('function calls resolve through the resilience proxy', async () => {
  const app = await gplay.app({ appId: 'com.example' });
  assert.equal(app.appId, 'com.example');
  assert.equal(calls.length, 1);
});

test('transient failures are retried transparently', async () => {
  failNext = 1;
  const app = await gplay.app({ appId: 'com.example.retry' });
  assert.equal(app.appId, 'com.example.retry');
  assert.equal(calls.length, 2);
});

test('distinct arguments are not served from each other\'s cache entries', async () => {
  await gplay.app({ appId: 'com.example.one' });
  await gplay.app({ appId: 'com.example.two' });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].appId, 'com.example.one');
  assert.equal(calls[1].appId, 'com.example.two');
});
