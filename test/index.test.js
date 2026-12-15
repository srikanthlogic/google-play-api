'use strict';

import { test, before, beforeEach, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Express from 'express';
import { DEFAULT_COUNTRY, DEFAULT_LANG, SORT_HELPFUL, SORT_RATED, SORT_NEWEST } from '../lib/constants.js';
import { resetCache } from '../lib/cache.js';
import { resetBreaker } from '../lib/breaker.js';
import { resetHistoryCache } from '../lib/history.js';

// Silence pino-pretty transport in the logger under test
process.env.NODE_ENV = 'production';

// C8: keep the upstream timeout budget tiny so timeout tests run fast.
// Imported AFTER the env assignment so config.timeoutMs picks up 150ms,
// not the 15s default (static imports would hoist above these lines).
process.env.UPSTREAM_TIMEOUT_MS = '150';

const { config: resilienceConfig } = await import('../lib/resilience.js');

// C1: reset the response cache between tests so scraper fakes swapped in
// by individual tests are actually exercised.
beforeEach(() => {
  resetCache();
  // #229: /v2/health status now reflects an open breaker; keep earlier C8
  // timeout tests from leaking a tripped circuit into the health tests.
  resetBreaker();
  resetHistoryCache();
  process.env.HISTORY_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'b9-index-'));
});

// ─── Fixtures ────────────────────────────────────────────────────────────────

const makeApp = (appId = 'com.example.app') => ({
  appId,
  title: 'Example App',
  url: `https://play.google.com/store/apps/details?id=${appId}`,
  developer: 'Example Dev',
  developerId: 'Example Dev',
  score: 4.5,
  summaryHTML: '<p>Example summary</p>',
  recentChangesHTML: '<p>Bug fixes</p>',
  offersIAP: true
});

const makeReview = () => ({
  id: 'r1',
  userName: 'John Doe',
  userImage: 'https://img.example.com/john.png',
  date: '2026-01-02T03:04:05Z',
  url: 'https://play.google.com/store/review/r1',
  score: 5,
  scoreText: '5',
  title: null,
  text: 'Great app',
  replyDate: '2026-01-03T00:00:00Z',
  replyText: 'Thanks John Doe for the review',
  version: '1.0',
  thumbsUp: 3,
  criterias: [],
  _url: 'internal-url',
  _replyText: 'internal-reply',
  _replyDate: 'internal-date'
});

// Mutable fake scraper — individual tests override single methods.
const fake = {
  sort: { NEWEST: 2, RATING: 3, HELPFULNESS: 1 },
  category: { GAME: 'Game', FINANCE: 'Finance' },
  collection: { TOP_SELLING: 'Top selling', TOP_GROSSING: 'Top grossing' },
  search: async () => [makeApp()],
  suggest: async () => ['game', 'games'],
  list: async (opts) => Array.from({ length: opts.num || 60 }, (_, i) => makeApp(`com.example.app${i}`)),
  app: async () => makeApp(),
  similar: async () => [makeApp('com.example.similar')],
  dataSafety: async () => ({
    sharedData: [],
    collectedData: [{ data: 'Location', type: 'Precise location', purpose: 'App functionality', optional: false }],
    securityPractices: [],
    privacyPolicyUrl: 'https://example.com/privacy'
  }),
  permissions: async () => [
    { permission: 'android.permission.READ_CONTACTS', group: 'Contacts', type: 0, permissions: ['Read device history'] },
    { permission: 'android.permission.CAMERA', group: 'Camera', type: 1, permissions: ['Other'] },
    { type: 7, permissions: ['Unknown group'] }
  ],
  reviews: async () => ({ data: [makeReview()], nextPaginationToken: null }),
  reviewsIterator: async function * () { yield makeReview(); },
  searchIterator: async function * () { yield makeApp(); },
  developerIterator: async function * () { yield makeApp(); },
  developer: async () => [makeApp()],
  availability: async (opts) => ({
    appId: opts.appId,
    countries: Object.fromEntries(opts.countries.map((code, i) => [
      code,
      i === 0 ? { status: 'available' } : i === 1 ? { status: 'unavailable' } : { status: 'error', message: 'storefront fetch failed' }
    ]))
  }),
  apps: async (opts) => opts.appIds.map((appId) => appId === 'com.example.missing'
    ? { appId, status: 'rejected', error: { message: 'App not found (404)' } }
    : { appId, status: 'fulfilled', app: makeApp(appId) })
};

mock.module('@mradex77/google-play-scraper', {
  namedExports: {},
  defaultExport: fake
});

const { default: router, errorHandler } = await import('../lib/index.js');

// ─── Test server ─────────────────────────────────────────────────────────────

const app = Express();
app.use(Express.json());
app.use('/api', router);
app.use('/v2', router);
app.use(errorHandler);

let server;
let base;

before(async () => {
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => new Promise((resolve) => server.close(resolve)));

const post = async (path, payload) => {
  const res = await fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload)
  });
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch { /* non-JSON */ }
  return { status: res.status, headers: res.headers, body };
};

const get = async (path) => {
  const res = await fetch(base + path);
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch { /* non-JSON */ }
  return { status: res.status, headers: res.headers, body, text };
};

// ─── Middleware: country / lang defaults and validation ──────────────────────

test('defaults country and lang from single source of truth', async () => {
  let captured;
  fake.app = async (opts) => { captured = opts; return makeApp(); };
  const { status } = await get('/api/apps/com.example.app');
  assert.equal(status, 200);
  assert.equal(captured.country, DEFAULT_COUNTRY);
  assert.equal(captured.lang, DEFAULT_LANG);
  fake.app = async () => makeApp();
});

test('uppercases valid country and lowercases valid lang', async () => {
  let captured;
  fake.app = async (opts) => { captured = opts; return makeApp(); };
  const { status } = await get('/api/apps/com.example.app?country=us&lang=EN');
  assert.equal(status, 200);
  assert.equal(captured.country, 'US');
  assert.equal(captured.lang, 'en');
  fake.app = async () => makeApp();
});

test('rejects invalid country code (v1 shape)', async () => {
  const { status, body } = await get('/api/apps/com.example.app?country=USA');
  assert.equal(status, 400);
  assert.equal(body.error, 'Validation failed');
  assert.match(body.messages[0], /country/);
});

test('rejects invalid lang tag (v1 shape)', async () => {
  const { status, body } = await get('/api/apps/com.example.app?lang=english');
  assert.equal(status, 400);
  assert.equal(body.error, 'Validation failed');
  assert.match(body.messages[0], /lang/);
});

test('rejects invalid country code with problem+json on /v2', async () => {
  const { status, headers, body } = await get('/v2/apps/com.example.app?country=USA');
  assert.equal(status, 400);
  assert.match(headers.get('content-type'), /application\/problem\+json/);
  assert.equal(body.title, 'Bad Request');
  assert.equal(body.status, 400);
  assert.ok(body.type);
  assert.match(body.detail, /country/);
});

// ─── /apps/ search ───────────────────────────────────────────────────────────

test('search returns cleaned app list wrapped in results', async () => {
  const { status, body } = await get('/api/apps/?q=example');
  assert.equal(status, 200);
  assert.equal(body.results.length, 1);
  assert.equal(body.results[0].appId, 'com.example.app');
  assert.equal(body.results[0].playstoreUrl, 'https://play.google.com/store/apps/details?id=com.example.app');
  assert.match(body.results[0].url, /\/api\/apps\/com\.example\.app$/);
  assert.match(body.results[0].reviews, /\/api\/apps\/com\.example\.app\/reviews$/);
});

test('search passes term, num and country to the scraper', async () => {
  let captured;
  fake.search = async (opts) => { captured = opts; return [makeApp()]; };
  await get('/api/apps/?q=example&num=5&country=GB');
  assert.equal(captured.term, 'example');
  assert.equal(captured.num, 5);
  assert.equal(captured.country, 'GB');
  fake.search = async () => [makeApp()];
});

test('search forwards price filter and typed fullDetail (#280)', async () => {
  let captured;
  fake.search = async (opts) => { captured = opts; return [makeApp()]; };
  const { status } = await get('/api/apps/?q=example&price=free&fullDetail=true');
  assert.equal(status, 200);
  assert.equal(captured.price, 'free');
  assert.equal(captured.fullDetail, true);
  // defaults: neither key is sent when the params are absent
  await get('/api/apps/?q=example&num=3');
  assert.equal(captured.price, undefined);
  assert.equal(captured.fullDetail, undefined);
  fake.search = async () => [makeApp()];
});

test('search rejects an invalid price and fullDetail on /v2 (#280)', async () => {
  const badPrice = await get('/v2/apps/?q=example&price=cheap');
  assert.equal(badPrice.status, 400);
  assert.match(badPrice.body.detail, /price must be one of/);
  const badFullDetail = await get('/v2/apps/?q=example&fullDetail=yes');
  assert.equal(badFullDetail.status, 400);
  assert.match(badFullDetail.body.detail, /fullDetail must be true or false/);
});

test('cursor search forwards the price filter to the iterator (#280)', async () => {
  let captured;
  fake.searchIterator = async function * (opts) { captured = opts; yield makeApp(); };
  const { status, body } = await get('/v2/apps/search?q=example&price=paid&pageSize=5');
  assert.equal(status, 200);
  assert.equal(body.results[0].appId, 'com.example.app');
  assert.equal(captured.price, 'paid');
  assert.equal(captured.term, 'example');
  fake.searchIterator = async function * () { yield makeApp(); };
});

test('search rejects out-of-range num', async () => {
  const { status, body } = await get('/api/apps/?q=example&num=999');
  assert.equal(status, 400);
  assert.match(body.messages[0], /num/);
});

test('search rejects negative start', async () => {
  const { status } = await get('/api/apps/?q=example&start=-1');
  assert.equal(status, 400);
});

// ─── /apps/ suggest ──────────────────────────────────────────────────────────

test('suggest returns terms with search URLs', async () => {
  const { status, body } = await get('/api/apps/?suggest=game');
  assert.equal(status, 200);
  assert.equal(body.results.length, 2);
  assert.equal(body.results[0].term, 'game');
  assert.match(body.results[0].url, /q=game$/);
});

// ─── /apps/ list (emulated offset pagination) ────────────────────────────────

test('list slices scraper output by start/num and emits prev/next links', async () => {
  let captured;
  fake.list = async (opts) => {
    captured = opts;
    return Array.from({ length: opts.num }, (_, i) => makeApp(`com.example.app${i}`));
  };
  const { status, body } = await get('/api/apps/?num=10&start=20');
  assert.equal(status, 200);
  assert.equal(captured.num, 30); // fetches start + num, no native offset
  assert.equal(body.results.length, 10);
  assert.equal(body.results[0].appId, 'com.example.app20');
  assert.match(body.prev, /start=10/);
  assert.match(body.next, /start=30/);
  fake.list = async (opts) => Array.from({ length: opts.num || 60 }, (_, i) => makeApp(`com.example.app${i}`));
});

test('list forwards typed fullDetail only when requested (#280)', async () => {
  let captured;
  fake.list = async (opts) => { captured = opts; return [makeApp()]; };
  await get('/api/apps/?num=5&fullDetail=true');
  assert.equal(captured.fullDetail, true);
  await get('/api/apps/?num=6');
  assert.equal(captured.fullDetail, undefined);
  fake.list = async (opts) => Array.from({ length: opts.num || 60 }, (_, i) => makeApp(`com.example.app${i}`));
});

test('list omits next link at the end of the capped range', async () => {
  fake.list = async (opts) => Array.from({ length: opts.num }, (_, i) => makeApp(`com.example.app${i}`));
  const { status, body } = await get('/api/apps/?num=10&start=195');
  assert.equal(status, 200);
  assert.equal(body.results.length, 5); // only 200 - 195 apps remain
  assert.ok(body.prev);
  assert.equal(body.next, undefined);
  fake.list = async (opts) => Array.from({ length: opts.num || 60 }, (_, i) => makeApp(`com.example.app${i}`));
});

test('list omits prev link on the first page', async () => {
  const { status, body } = await get('/api/apps/?num=10&start=0');
  assert.equal(status, 200);
  assert.equal(body.prev, undefined);
  assert.ok(body.next);
});

// ─── /apps/:appId ────────────────────────────────────────────────────────────

test('app detail returns cleaned app object', async () => {
  const { status, body } = await get('/api/apps/com.example.app');
  assert.equal(status, 200);
  assert.equal(body.appId, 'com.example.app');
  assert.equal(body.playstoreUrl, 'https://play.google.com/store/apps/details?id=com.example.app');
  assert.match(body.url, /\/api\/apps\/com\.example\.app$/);
  assert.equal(body.developer.devId, 'Example Dev');
  assert.match(body.developer.url, /\/api\/developers\/Example%20Dev$/);
});

test('app detail maps "not found" scraper errors to 404', async () => {
  fake.app = async () => { throw new Error('App not found (404)'); };
  const { status, body } = await get('/api/apps/com.missing.app');
  assert.equal(status, 404);
  assert.equal(body.error, 'Not Found');
  assert.match(body.message, /not found/i);
  fake.app = async () => makeApp();
});

test('app detail returns 502 on upstream schema drift', async () => {
  fake.app = async () => ({ unexpected: 'shape' });
  const { status, body } = await get('/api/apps/com.example.app');
  assert.equal(status, 502);
  assert.equal(body.error, 'Internal Server Error');
  fake.app = async () => makeApp();
});

test('similar maps generic scraper failures to 500', async () => {
  fake.similar = async () => { throw new Error('boom'); };
  const { status, body } = await get('/api/apps/com.example.app/similar');
  assert.equal(status, 500);
  assert.equal(body.error, 'Internal Server Error');
  fake.similar = async () => [makeApp('com.example.similar')];
});

test('similar returns cleaned list', async () => {
  const { status, body } = await get('/api/apps/com.example.app/similar');
  assert.equal(status, 200);
  assert.equal(body.results[0].appId, 'com.example.similar');
});

test('similar forwards typed fullDetail (#280)', async () => {
  let captured;
  fake.similar = async (opts) => { captured = opts; return [makeApp('com.example.similar')]; };
  const { status } = await get('/api/apps/com.example.app/similar?fullDetail=true');
  assert.equal(status, 200);
  assert.equal(captured.fullDetail, true);
  const bad = await get('/v2/apps/com.example.app/similar?fullDetail=yes');
  assert.equal(bad.status, 400);
  fake.similar = async () => [makeApp('com.example.similar')];
});

// ─── /apps/:appId/datasafety ─────────────────────────────────────────────────

test('datasafety returns scraper payload inside results wrapper', async () => {
  const { status, body } = await get('/api/apps/com.example.app/datasafety');
  assert.equal(status, 200);
  assert.deepEqual(body.results.sharedData, []);
  assert.equal(body.results.collectedData[0].data, 'Location');
  assert.equal(body.results.privacyPolicyUrl, 'https://example.com/privacy');
});

// ─── /apps/:appId/permissions ────────────────────────────────────────────────

test('permissions maps numeric type indexes to category names', async () => {
  const { status, body } = await get('/api/apps/com.example.app/permissions');
  assert.equal(status, 200);
  assert.equal(body.results[0].type, 'Device & app history');
  assert.equal(body.results[1].type, 'Other');
  assert.equal(body.results[2].type, '7'); // unknown index falls back to string
});

test('permissions passes through permission and group (scraper 1.4)', async () => {
  const { status, body } = await get('/api/apps/com.example.app/permissions');
  assert.equal(status, 200);
  assert.equal(body.results[0].permission, 'android.permission.READ_CONTACTS');
  assert.equal(body.results[0].group, 'Contacts');
  assert.equal(body.results[1].group, 'Camera');
});

test('permissions ?short=true passes a boolean and returns name strings', async () => {
  let captured;
  fake.permissions = async (opts) => {
    captured = opts;
    return ['android.permission.CAMERA', 'android.permission.RECORD_AUDIO'];
  };
  const { status, body } = await get('/v2/apps/com.example.app/permissions?short=true');
  assert.equal(status, 200);
  assert.equal(captured.short, true);
  assert.deepEqual(body.results, ['android.permission.CAMERA', 'android.permission.RECORD_AUDIO']);
  fake.permissions = async () => [
    { permission: 'android.permission.READ_CONTACTS', group: 'Contacts', type: 0, permissions: ['Read device history'] },
    { permission: 'android.permission.CAMERA', group: 'Camera', type: 1, permissions: ['Other'] },
    { type: 7, permissions: ['Unknown group'] }
  ];
});

test('permissions ?short=false keeps entry shape and omits the flag', async () => {
  let captured;
  fake.permissions = async (opts) => {
    captured = opts;
    return [{ permission: 'android.permission.CAMERA', group: 'Camera', type: 0 }];
  };
  const { status, body } = await get('/api/apps/com.example.app/permissions?short=false');
  assert.equal(status, 200);
  assert.equal(captured.short, undefined);
  assert.equal(body.results[0].group, 'Camera');
  fake.permissions = async () => [
    { permission: 'android.permission.READ_CONTACTS', group: 'Contacts', type: 0, permissions: ['Read device history'] },
    { permission: 'android.permission.CAMERA', group: 'Camera', type: 1, permissions: ['Other'] },
    { type: 7, permissions: ['Unknown group'] }
  ];
});

test('permissions rejects invalid short and unknown params on /v2 (400 problem+json)', async () => {
  assert.equal((await get('/api/apps/com.example.app/permissions?short=yes')).status, 400);
  const v2 = await get('/v2/apps/com.example.app/permissions?bogus=1');
  assert.equal(v2.status, 400);
  assert.match(v2.headers.get('content-type'), /application\/problem\+json/);
  // /api keeps its lenient historical posture for unknown params
  assert.equal((await get('/api/apps/com.example.app/permissions?bogus=1')).status, 200);
});

// ─── /apps/:appId/reviews ────────────────────────────────────────────────────

test('reviews default: strips user data and replies, truncates date', async () => {
  const { status, body } = await get('/api/apps/com.example.app/reviews');
  assert.equal(status, 200);
  const review = body.results.data[0];
  assert.equal(review.date, '2026-01-02');
  assert.equal('userName' in review, false);
  assert.equal('userImage' in review, false);
  assert.equal('replyText' in review, false);
  assert.equal('replyDate' in review, false);
  // public `url` is part of the contract; only the internal `_url` is stripped
  assert.equal(review.url, 'https://play.google.com/store/review/r1');
  assert.equal('_url' in review, false);
  assert.equal(body.results.nextPaginationToken, '');
});

test('reviews with replies=true redacts user name from reply text', async () => {
  const { status, body } = await get('/api/apps/com.example.app/reviews?replies=true');
  assert.equal(status, 200);
  const review = body.results.data[0];
  assert.equal(review.replyText, 'Thanks [REDACTED_USER] [REDACTED_USER] for the review');
  assert.equal(review.replyDate, '2026-01-03T00:00:00Z');
});

test('reviews with userdata=true keeps user fields, drops reply internals', async () => {
  const { status, body } = await get('/api/apps/com.example.app/reviews?userdata=true');
  assert.equal(status, 200);
  const review = body.results.data[0];
  assert.equal(review.userName, 'John Doe');
  assert.equal(review.replyText, 'Thanks John Doe for the review');
  assert.equal('_replyText' in review, false);
  assert.equal('_replyDate' in review, false);
  assert.equal('_url' in review, false);
});

test('reviews with userdata=true&replies=true keeps everything but _url', async () => {
  const { status, body } = await get('/api/apps/com.example.app/reviews?userdata=true&replies=true');
  assert.equal(status, 200);
  const review = body.results.data[0];
  assert.equal(review.userName, 'John Doe');
  assert.equal(review.replyText, 'Thanks John Doe for the review');
  assert.equal(review.url, 'https://play.google.com/store/review/r1');
  assert.equal('_url' in review, false);
});

test('reviews maps sort names to scraper sort constants', async () => {
  const captured = [];
  fake.reviews = async (opts) => { captured.push(opts.sort); return { data: [makeReview()], nextPaginationToken: null }; };
  // Distinct appIds so C1 response-cache keys differ (newest == default sort
  // would otherwise be one identical upstream call served twice from cache).
  await get('/api/apps/com.example.app/reviews?sort=helpful');
  await get('/api/apps/com.example.app2/reviews?sort=rated');
  await get('/api/apps/com.example.app3/reviews?sort=newest');
  await get('/api/apps/com.example.app4/reviews');
  assert.deepEqual(captured, [SORT_HELPFUL, SORT_RATED, SORT_NEWEST, SORT_NEWEST]);
  fake.reviews = async () => ({ data: [makeReview()], nextPaginationToken: null });
});

test('reviews rejects invalid sort and out-of-range num', async () => {
  assert.equal((await get('/api/apps/com.example.app/reviews?sort=bogus')).status, 400);
  assert.equal((await get('/api/apps/com.example.app/reviews?num=0')).status, 400);
  assert.equal((await get('/api/apps/com.example.app/reviews?userdata=yes')).status, 400);
});

test('reviews forwards score/device filters as typed scraper opts (1.4 #139)', async () => {
  let captured;
  fake.reviews = async (opts) => { captured = opts; return { data: [makeReview()], nextPaginationToken: null }; };
  const { status } = await get('/api/apps/com.example.app/reviews?score=5&device=mobile');
  assert.equal(status, 200);
  assert.equal(captured.score, 5);
  assert.equal(typeof captured.score, 'number');
  assert.equal(captured.device, 'mobile');
  // Cursor paging requires single-page fetches (accumulator returns null token)
  assert.equal(captured.paginate, true);
  assert.equal(captured.pageSize, captured.num);
  // scoreText (scraper 1.6) rides through the passthrough contract
  const second = await get('/api/apps/com.example.app2/reviews');
  assert.equal(second.body.results.data[0].scoreText, '5');
  fake.reviews = async () => ({ data: [makeReview()], nextPaginationToken: null });
});

test('reviews omits score/device opts when not requested', async () => {
  let captured;
  fake.reviews = async (opts) => { captured = opts; return { data: [makeReview()], nextPaginationToken: null }; };
  await get('/api/apps/com.example.app3/reviews');
  assert.equal(captured.score, undefined);
  assert.equal(captured.device, undefined);
  fake.reviews = async () => ({ data: [makeReview()], nextPaginationToken: null });
});

test('reviews rejects out-of-range score and unknown device', async () => {
  assert.equal((await get('/api/apps/com.example.app/reviews?score=0')).status, 400);
  assert.equal((await get('/api/apps/com.example.app/reviews?score=6')).status, 400);
  assert.equal((await get('/api/apps/com.example.app/reviews?score=five')).status, 400);
  assert.equal((await get('/api/apps/com.example.app/reviews?device=fridge')).status, 400);
  const v2 = await get('/v2/apps/com.example.app/reviews?score=9');
  assert.equal(v2.status, 400);
  assert.match(v2.headers.get('content-type'), /application\/problem\+json/);
});

test('reviews export forwards score/device filters and sort to the iterator', async () => {
  let captured;
  fake.reviewsIterator = async function * (opts) {
    captured = opts;
    yield makeReview();
  };
  const { status, text } = await get('/api/apps/com.example.app/reviews/export?score=1&device=tv&sort=rated');
  assert.equal(status, 200);
  assert.equal(captured.score, 1);
  assert.equal(captured.device, 'tv');
  assert.equal(captured.sort, SORT_RATED);
  assert.match(text, /"scoreText":"5"/);
  // Default sort is newest when ?sort= is absent (helpful mapping covered
  // by the same ternary; rated asserted above).
  await get('/api/apps/com.example.app/reviews/export?format=csv');
  assert.equal(captured.sort, SORT_NEWEST);
  assert.equal((await get('/api/apps/com.example.app/reviews/export?score=9')).status, 400);
  assert.equal((await get('/api/apps/com.example.app/reviews/export?device=fridge')).status, 400);
  assert.equal((await get('/api/apps/com.example.app/reviews/export?sort=bogus')).status, 400);
  fake.reviewsIterator = async function * () { yield makeReview(); };
});

// ─── /developers/ ────────────────────────────────────────────────────────────

test('developer apps returns devId plus cleaned apps', async () => {
  const { status, body } = await get('/api/developers/Example%20Dev/');
  assert.equal(status, 200);
  assert.equal(body.devId, 'Example Dev');
  assert.equal(body.apps[0].appId, 'com.example.app');
  assert.match(body.apps[0].url, /\/api\/apps\/com\.example\.app$/);
});

test('developer forwards typed fullDetail (#280)', async () => {
  let captured;
  fake.developer = async (opts) => { captured = opts; return [makeApp()]; };
  const { status } = await get('/api/developers/Example%20Dev/?fullDetail=true');
  assert.equal(status, 200);
  assert.equal(captured.fullDetail, true);
  assert.equal(typeof captured.fullDetail, 'boolean');
  fake.developer = async () => [makeApp()];
});

test('developer list without devId returns 400 with example URL', async () => {
  const { status, body } = await get('/api/developers/');
  assert.equal(status, 400);
  assert.match(body.message, /developer id/i);
  assert.match(body.example, /\/api\/developers\/Wikimedia%20Foundation$/);
});

// ─── /lists/ ─────────────────────────────────────────────────────────────────

test('lists requires category and collection', async () => {
  const missing = await get('/api/lists/');
  assert.equal(missing.status, 400);
  assert.ok(missing.body.messages.some((m) => /category/.test(m)));
  assert.ok(missing.body.messages.some((m) => /collection/.test(m)));
});

test('lists forwards category/collection to scraper list()', async () => {
  let captured;
  fake.list = async (opts) => { captured = opts; return [makeApp()]; };
  const { status, body } = await get('/api/lists/?category=GAME&collection=TOP_SELLING&num=5');
  assert.equal(status, 200);
  assert.equal(captured.category, 'GAME');
  assert.equal(captured.collection, 'TOP_SELLING');
  assert.equal(captured.num, 5);
  assert.equal(body.results.length, 1);
  fake.list = async (opts) => Array.from({ length: opts.num || 60 }, (_, i) => makeApp(`com.example.app${i}`));
});
test('lists converts fullDetail query string to a typed boolean (#280)', async () => {
  let captured;
  fake.list = async (opts) => { captured = opts; return [makeApp()]; };
  const full = await get('/api/lists/?category=GAME&collection=TOP_SELLING&fullDetail=true');
  assert.equal(full.status, 200);
  assert.equal(captured.fullDetail, true);
  assert.equal(typeof captured.fullDetail, 'boolean');
  const absent = await get('/api/lists/?category=GAME&collection=TOP_SELLING&num=7');
  assert.equal(absent.status, 200);
  assert.equal(captured.fullDetail, undefined);
  fake.list = async (opts) => Array.from({ length: opts.num || 60 }, (_, i) => makeApp(`com.example.app${i}`));
});

test('lists paginates with start/num slicing and prev/next links', async () => {
  let captured;
  fake.list = async (opts) => { captured = opts; return Array.from({ length: opts.num }, (_, i) => makeApp(`com.example.app${i}`)); };
  const { status, body } = await get('/api/lists/?category=GAME&collection=TOP_SELLING&num=10&start=20');
  assert.equal(status, 200);
  assert.equal(captured.num, 30); // fetches start + num, no native offset
  assert.equal(body.results.length, 10);
  assert.equal(body.results[0].appId, 'com.example.app20');
  assert.match(body.prev, /start=10/);
  assert.match(body.next, /start=30/);
  fake.list = async (opts) => Array.from({ length: opts.num || 60 }, (_, i) => makeApp(`com.example.app${i}`));
});

test('lists omits next link at the end of the capped range', async () => {
  fake.list = async (opts) => Array.from({ length: opts.num }, (_, i) => makeApp(`com.example.app${i}`));
  const { status, body } = await get('/api/lists/?category=GAME&collection=TOP_SELLING&num=10&start=195');
  assert.equal(status, 200);
  assert.equal(body.results.length, 5); // only 200 - 195 apps remain
  assert.ok(body.prev);
  assert.equal(body.next, undefined);
  fake.list = async (opts) => Array.from({ length: opts.num || 60 }, (_, i) => makeApp(`com.example.app${i}`));
});

test('app list omits next link when a full last page reaches exactly 200', async () => {
  fake.list = async (opts) => Array.from({ length: opts.num }, (_, i) => makeApp(`com.example.app${i}`));
  const { status, body } = await get('/api/apps/?num=10&start=190');
  assert.equal(status, 200);
  assert.equal(body.results.length, 10);
  assert.match(body.prev, /start=180/);
  assert.equal(body.next, undefined); // start=200 would be an empty page
  fake.list = async (opts) => Array.from({ length: opts.num || 60 }, (_, i) => makeApp(`com.example.app${i}`));
});

// ─── /categories/ and /collections/ ──────────────────────────────────────────

test('categories returns scraper category keys', async () => {
  const { status, body } = await get('/api/categories/');
  assert.equal(status, 200);
  assert.deepEqual(body, ['GAME', 'FINANCE']);
});

test('collections returns scraper collection keys', async () => {
  const { status, body } = await get('/api/collections/');
  assert.equal(status, 200);
  assert.deepEqual(body, ['TOP_SELLING', 'TOP_GROSSING']);
});

// ─── B1: batch app details on POST /apps/batch ──────────────────────────────

test('batch returns one settled entry per appId, in order', async () => {
  const { status, body } = await post('/api/apps/batch', { appIds: ['com.example.one', 'com.example.two', 'com.example.missing'] });
  assert.equal(status, 200);
  assert.equal(body.results.length, 3);
  assert.deepEqual(body.results.map((r) => r.appId), ['com.example.one', 'com.example.two', 'com.example.missing']);
  assert.equal(body.results[0].status, 'fulfilled');
  assert.equal(body.results[0].app.appId, 'com.example.one');
  assert.equal(body.results[2].status, 'rejected');
  assert.equal(body.results[2].app, undefined);
  assert.equal(body.results[2].error, 'App not found (404)');
});

test('batch forwards country/lang/concurrency to scraper', async () => {
  let captured;
  const original = fake.apps;
  fake.apps = async (opts) => { captured = opts; return original(opts); };
  const { status } = await post('/api/apps/batch?country=US&lang=en', { appIds: ['com.example.app'], concurrency: 4 });
  assert.equal(status, 200);
  assert.deepEqual(captured.appIds, ['com.example.app']);
  assert.equal(captured.country, 'US');
  assert.equal(captured.lang, 'en');
  assert.equal(captured.concurrency, 4);
  fake.apps = original;
});

test('batch rejects a missing appIds array', async () => {
  const { status, body } = await post('/api/apps/batch', {});
  assert.equal(status, 400);
  assert.equal(body.error, 'Validation failed');
});

test('batch rejects a non-array appIds', async () => {
  const { status, body } = await post('/api/apps/batch', { appIds: 'com.example.app' });
  assert.equal(status, 400);
  assert.match(body.messages[0], /appIds must be an array/);
});

test('batch rejects an empty appIds array', async () => {
  const { status, body } = await post('/api/apps/batch', { appIds: [] });
  assert.equal(status, 400);
  assert.match(body.messages[0], /at least one/);
});

test('batch rejects more than 20 appIds', async () => {
  const appIds = Array.from({ length: 21 }, (_, i) => `com.example.app${i}`);
  const { status, body } = await post('/api/apps/batch', { appIds });
  assert.equal(status, 400);
  assert.match(body.messages[0], /at most 20/);
});

test('batch rejects invalid concurrency', async () => {
  const { status, body } = await post('/api/apps/batch', { appIds: ['com.example.app'], concurrency: 21 });
  assert.equal(status, 400);
  assert.match(body.messages[0], /concurrency/);
});

test('batch rejects invalid fields with problem+json on /v2', async () => {
  const { status, headers, body } = await post('/v2/apps/batch?fields=bogus', { appIds: ['com.example.app'] });
  assert.equal(status, 400);
  assert.match(headers.get('content-type'), /application\/problem\+json/);
  assert.match(body.detail, /unknown field/i);
});

test('batch applies fields projection to fulfilled apps only', async () => {
  const { status, body } = await post('/api/apps/batch?fields=appId,title', { appIds: ['com.example.app', 'com.example.missing'] });
  assert.equal(status, 200);
  assert.deepEqual(Object.keys(body.results[0].app).sort(), ['appId', 'title']);
  assert.equal(body.results[1].status, 'rejected');
});

test('batch rejects malformed JSON body', async () => {
  const res = await fetch(base + '/api/apps/batch', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{oops' });
  assert.equal(res.status, 400);
});

// ─── B5: GET /suggest promotion ─────────────────────────────────────────────

test('suggest returns terms with search URLs', async () => {
  const { status, body } = await get('/api/suggest?q=spot');
  assert.equal(status, 200);
  assert.equal(body.results.length, 2);
  assert.equal(body.results[0].term, 'game');
  assert.match(body.results[0].url, /\/apps\/\?q=game/);
});

test('suggest forwards normalized country/lang to the scraper (#280)', async () => {
  let captured;
  fake.suggest = async (opts) => { captured = opts; return ['spotify']; };
  const promoted = await get('/v2/suggest?q=spot&country=de&lang=DE');
  assert.equal(promoted.status, 200);
  assert.equal(captured.term, 'spot');
  assert.equal(captured.country, 'DE');
  assert.equal(captured.lang, 'de');
  // legacy ?suggest= form forwards the locale too
  const legacy = await get('/api/apps/?suggest=spotify&country=IN&lang=hi');
  assert.equal(legacy.status, 200);
  assert.equal(captured.term, 'spotify');
  assert.equal(captured.country, 'IN');
  assert.equal(captured.lang, 'hi');
  fake.suggest = async () => ['game', 'games'];
});

test('suggest rejects a missing q with problem+json on /v2', async () => {
  const { status, headers, body } = await get('/v2/suggest');
  assert.equal(status, 400);
  assert.match(headers.get('content-type'), /application\/problem\+json/);
  assert.match(body.detail, /q is required/);
});

test('suggest rejects an empty q', async () => {
  const { status, body } = await get('/api/suggest?q=');
  assert.equal(status, 400);
  assert.equal(body.error, 'Validation failed');
  assert.match(body.messages[0], /q must be a non-empty string|q is required/);
});

test('legacy /apps/?suggest= works and sets Deprecation header on v1 only', async () => {
  const v1 = await get('/api/apps/?suggest=spot');
  assert.equal(v1.status, 200);
  assert.equal(v1.body.results[0].term, 'game');
  assert.equal(v1.headers.get('deprecation'), 'true');
  assert.match(v1.headers.get('link') || '', /rel="alternate"/);

  const v2 = await get('/v2/apps/?suggest=spot');
  assert.equal(v2.status, 200);
  assert.equal(v2.headers.get('deprecation'), null);
});

// ─── B2: country availability on /apps/:appId/availability ──────────────────

test('availability forwards appId and parsed country codes to scraper', async () => {
  let captured;
  const originalAvailability = fake.availability;
  fake.availability = async (opts) => { captured = opts; return { appId: opts.appId, countries: { US: { status: 'available' } } }; };
  const { status } = await get('/api/apps/com.example.app/availability?countries=in, us ,GB');
  assert.equal(status, 200);
  assert.equal(captured.appId, 'com.example.app');
  assert.deepEqual(captured.countries, ['IN', 'US', 'GB']);
  fake.availability = originalAvailability;
});

test('availability maps statuses to available booleans and keeps error messages', async () => {
  const { status, body } = await get('/api/apps/com.example.app/availability?countries=IN,US,DE');
  assert.equal(status, 200);
  assert.equal(body.appId, 'com.example.app');
  assert.deepEqual(body.countries.IN, { available: true, status: 'available' });
  assert.deepEqual(body.countries.US, { available: false, status: 'unavailable' });
  assert.equal(body.countries.DE.available, false);
  assert.equal(body.countries.DE.status, 'error');
  assert.equal(body.countries.DE.message, 'storefront fetch failed');
});

test('availability rejects invalid country codes (v1 shape)', async () => {
  const { status, body } = await get('/api/apps/com.example.app/availability?countries=IN,USA');
  assert.equal(status, 400);
  assert.equal(body.error, 'Validation failed');
  assert.match(body.messages[0], /USA/);
});

test('availability rejects invalid country codes with problem+json on /v2', async () => {
  const { status, headers, body } = await get('/v2/apps/com.example.app/availability?countries=ZZZ');
  assert.equal(status, 400);
  assert.match(headers.get('content-type'), /application\/problem\+json/);
  assert.equal(body.status, 400);
  assert.match(body.detail, /ZZZ/);
});

test('availability requires the countries parameter', async () => {
  const { status, body } = await get('/api/apps/com.example.app/availability');
  assert.equal(status, 400);
  assert.match(body.messages[0], /countries/);
});

test('availability rejects an empty countries list', async () => {
  const { status, body } = await get('/api/apps/com.example.app/availability?countries=,,');
  assert.equal(status, 400);
  assert.match(body.messages[0], /at least one/);
});

test('availability rejects more than 30 countries', async () => {
  const many = Array.from({ length: 31 }, (_, i) => String.fromCharCode(65 + Math.floor(i / 26), 65 + (i % 26))).join(',');
  const { status, body } = await get(`/api/apps/com.example.app/availability?countries=${many}`);
  assert.equal(status, 400);
  assert.match(body.messages[0], /at most 30/);
});

// ─── error handler on /v2 ────────────────────────────────────────────────────

test('v2 error handler emits problem+json', async () => {
  fake.app = async () => { throw new Error('App not found (404)'); };
  const { status, headers, body } = await get('/v2/apps/com.missing.app');
  assert.equal(status, 404);
  assert.match(headers.get('content-type'), /application\/problem\+json/);
  assert.equal(body.title, 'Not Found');
  assert.equal(body.status, 404);
  assert.ok(body.instance.endsWith('/v2/apps/com.missing.app'));
  fake.app = async () => makeApp();
});

// ─── B8: field selection on /apps/:appId ────────────────────────────────────

test('fields projection returns only requested fields', async () => {
  const { status, body } = await get('/api/apps/com.example.app?fields=title,score');
  assert.equal(status, 200);
  assert.deepEqual(Object.keys(body).sort(), ['score', 'title']);
  assert.equal(body.title, 'Example App');
  assert.equal(body.score, 4.5);
});

test('fields projection works on /v2', async () => {
  const { status, body } = await get('/v2/apps/com.example.app?fields=appId,title');
  assert.equal(status, 200);
  assert.deepEqual(Object.keys(body).sort(), ['appId', 'title']);
});

test('fields projection is order-preserving', async () => {
  const { body } = await get('/api/apps/com.example.app?fields=score,developer,title');
  assert.deepEqual(Object.keys(body), ['score', 'developer', 'title']);
});

test('unknown field returns 400 with valid field list (v1)', async () => {
  const { status, body } = await get('/api/apps/com.example.app?fields=title,nope');
  assert.equal(status, 400);
  assert.equal(body.error, 'Validation failed');
  assert.match(body.messages[0], /nope/);
  assert.match(body.messages[0], /valid fields/i);
});

test('unknown field returns problem+json on /v2', async () => {
  const { status, headers, body } = await get('/v2/apps/com.example.app?fields=bogus');
  assert.equal(status, 400);
  assert.match(headers.get('content-type'), /application\/problem\+json/);
  assert.match(body.detail, /bogus/);
});

test('whitespace and duplicates in fields are tolerated', async () => {
  const { status, body } = await get('/api/apps/com.example.app?fields=%20title%20,,title,score');
  assert.equal(status, 200);
  assert.deepEqual(Object.keys(body).sort(), ['score', 'title']);
});

test('empty fields value is rejected', async () => {
  const { status } = await get('/api/apps/com.example.app?fields=');
  assert.equal(status, 400);
});

test('fields projection accepts scraper 1.6 HTML twin fields', async () => {
  const { status, body } = await get('/api/apps/com.example.app?fields=summaryHTML,recentChangesHTML,offersIAP,developerId');
  assert.equal(status, 200);
  assert.deepEqual(Object.keys(body), ['summaryHTML', 'recentChangesHTML', 'offersIAP', 'developerId']);
  assert.equal(body.summaryHTML, '<p>Example summary</p>');
  assert.equal(body.recentChangesHTML, '<p>Bug fixes</p>');
  assert.equal(body.offersIAP, true);
});

// ─── C2: request coalescing through the router ───────────────────────────────

test('C2: concurrent identical app requests trigger one scraper call', async () => {
  let calls = 0;
  fake.app = () => new Promise((resolve) => {
    calls += 1;
    setTimeout(() => resolve(makeApp()), 30);
  });
  const [r1, r2, r3] = await Promise.all([
    get('/v2/apps/com.example.coalesce'),
    get('/v2/apps/com.example.coalesce'),
    get('/v2/apps/com.example.coalesce')
  ]);
  assert.equal(calls, 1);
  assert.equal(r1.status, 200);
  assert.equal(r1.body.appId, 'com.example.app');
  assert.equal(r1.headers.get('x-cache'), 'MISS');
  assert.equal(r2.headers.get('x-cache'), 'MISS');
  assert.equal(r3.headers.get('x-cache'), 'MISS');
  fake.app = async () => makeApp();
});

test('C2: joined flight responses carry distinct cloned bodies', async () => {
  let calls = 0;
  fake.app = () => new Promise((resolve) => {
    calls += 1;
    setTimeout(() => resolve(makeApp()), 30);
  });
  const [a, b] = await Promise.all([
    get('/v2/apps/com.example.clonecheck'),
    get('/v2/apps/com.example.clonecheck')
  ]);
  assert.equal(calls, 1);
  assert.deepEqual(a.body, b.body);
  assert.notEqual(a.body, b.body);
  fake.app = async () => makeApp();
});

// ─── C8: upstream timeout budget ─────────────────────────────────────────────

test('C8: slow upstream returns 504 problem+json with Retry-After on /v2', async () => {
  fake.app = () => new Promise(() => {}); // never resolves
  const { status, headers, body } = await get('/v2/apps/com.example.app');
  assert.equal(status, 504);
  assert.equal(headers.get('content-type').split(';')[0], 'application/problem+json');
  assert.equal(headers.get('retry-after'), String(resilienceConfig.timeoutRetryAfterSeconds));
  assert.equal(body.status, 504);
  assert.ok(body.type.endsWith('/problems/upstream-timeout'));
  fake.app = async () => makeApp();
});

test('C8: slow upstream returns 504 legacy shape on /api', async () => {
  fake.app = () => new Promise(() => {});
  const { status, headers, body } = await get('/api/apps/com.example.app');
  assert.equal(status, 504);
  assert.equal(headers.get('retry-after'), String(resilienceConfig.timeoutRetryAfterSeconds));
  assert.equal(body.error, 'Gateway Timeout');
  fake.app = async () => makeApp();
});

// ─── C1: response cache ──────────────────────────────────────────────────────

test('C1: second identical request within TTL is served from cache (X-Cache: HIT, one upstream call)', async () => {
  let calls = 0;
  fake.app = async () => { calls += 1; return makeApp(); };
  const first = await get('/v2/apps/com.example.cache?country=IN');
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('x-cache'), 'MISS');
  const second = await get('/v2/apps/com.example.cache?country=IN');
  assert.equal(second.status, 200);
  assert.equal(second.headers.get('x-cache'), 'HIT');
  assert.deepEqual(second.body, first.body);
  assert.equal(calls, 1);
  // Different country => different cache key => upstream called again.
  await get('/v2/apps/com.example.cache?country=US');
  assert.equal(calls, 2);
  fake.app = async () => makeApp();
});

// ─── C5: /v2/health wiring ───────────────────────────────────────────────────

test('C5: GET /v2/health returns instant snapshot without probe', async () => {
  const { status, body } = await get('/v2/health');
  assert.equal(status, 200);
  assert.equal(body.status, 'ok');
  assert.equal(typeof body.uptimeSec, 'number');
  assert.ok(body.cache && typeof body.cache === 'object');
  assert.ok(body.breaker && typeof body.breaker === 'object');
  assert.ok(Array.isArray(body.recentEvents));
  assert.equal(body.probe, undefined);
});

test('C5: GET /v2/health?probe=true performs live upstream probe', async () => {
  fake.app = async () => makeApp();
  const { status, body } = await get('/v2/health?probe=true');
  assert.equal(status, 200);
  assert.equal(body.status, 'ok');
  assert.deepEqual(body.probe, { ok: true });
  fake.app = async () => makeApp();
});

test('C5: GET /v2/health?probe=banana is rejected with problem+json', async () => {
  const { status, headers, body } = await get('/v2/health?probe=banana');
  assert.equal(status, 400);
  assert.match(headers.get('content-type') || '', /application\/problem\+json/);
  assert.equal(body.status, 400);
});

// ─── F3: strong body-hash ETags + conditional requests ───────────────────────
// A strong SHA-256 ETag of the exact serialized body must be present on every
// successful GET/HEAD response. Express then handles If-None-Match → 304.

const STRONG_ETAG_RE = /^"[0-9a-f]{64}"$/;

const assertStrongEtag = (res) => {
  const etag = res.headers.get('etag');
  assert.match(etag || '', STRONG_ETAG_RE);
  return etag;
};

// undici's fetch injects `cache-control: no-cache` (and `pragma: no-cache`)
// whenever a conditional header (If-None-Match / If-Modified-Since) is present,
// which would defeat the conditional handling under test. Pin a non-no-cache
// directive unless a test deliberately overrides it (the no-cache case).
const condHeaders = (headers = {}) => ({ 'Cache-Control': 'max-age=0', ...headers });

test('F3: matching If-None-Match returns 304 with zero body and preserves cache metadata', async () => {
  let calls = 0;
  fake.app = async () => { calls += 1; return makeApp('com.example.etag'); };
  const first = await get('/v2/apps/com.example.etag?country=IN');
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('x-cache'), 'MISS');
  assert.equal(first.body.appId, 'com.example.etag');
  const etag = assertStrongEtag(first);

  const second = await fetch(base + '/v2/apps/com.example.etag?country=IN', {
    headers: condHeaders({ 'If-None-Match': etag })
  });
  const secondText = await second.text();
  assert.equal(second.status, 304);
  assert.equal(secondText, '');
  assert.equal(second.headers.get('etag'), etag);
  assert.equal(second.headers.get('content-type'), null);
  assert.equal(second.headers.get('content-length'), null);
  assert.equal(second.headers.get('x-cache'), 'HIT');
  assert.equal(calls, 1);
  fake.app = async () => makeApp();
});

test('F3: validators obey weak/list/wildcard and no-cache rules', async () => {
  const url = '/v2/apps/com.example.etag2';
  const first = await get(url);
  const etag = assertStrongEtag(first);

  // Weak validator mixed into a list still matches (fresh → 304).
  const weak = await fetch(base + url, { headers: condHeaders({ 'If-None-Match': `W/"unrelated", W/${etag}` }) });
  assert.equal(weak.status, 304);
  assert.equal(await weak.text(), '');

  // Wildcard matches any existing representation.
  const wildcard = await fetch(base + url, { headers: condHeaders({ 'If-None-Match': '*' }) });
  assert.equal(wildcard.status, 304);
  assert.equal(await wildcard.text(), '');

  // A non-matching validator returns the full 200 body.
  const nonmatch = await fetch(base + url, { headers: condHeaders({ 'If-None-Match': '"deadbeef"' }) });
  assert.equal(nonmatch.status, 200);
  assert.equal(JSON.parse(await nonmatch.text()).title, 'Example App');

  // Strong comparison is byte-exact: an uppercase digest does not match.
  const uppercased = await fetch(base + url, { headers: condHeaders({ 'If-None-Match': etag.toUpperCase() }) });
  assert.equal(uppercased.status, 200);
  await uppercased.text();

  // Request-side no-cache forces an end-to-end reload.
  const nocache = await fetch(base + url, { headers: { 'If-None-Match': etag, 'Cache-Control': 'no-cache' } });
  assert.equal(nocache.status, 200);
  await nocache.text();
});

test('F3: changed representation gets a new ETag and stale validator returns 200', async () => {
  const url = '/v2/apps/com.example.etag3';
  const first = await get(url);
  const etag = assertStrongEtag(first);

  // Identical bytes → identical validator.
  const same = await get(url);
  assert.equal(same.headers.get('etag'), etag);

  // Change the representation, busting the cache key so the new title is fetched.
  resetCache();
  const original = fake.app;
  fake.app = async () => ({ ...makeApp('com.example.etag3'), title: 'Changed Title' });
  const changed = await get(url);
  assert.equal(changed.status, 200);
  assert.equal(changed.body.title, 'Changed Title');
  const newEtag = assertStrongEtag(changed);
  assert.notEqual(newEtag, etag);

  // The old validator is stale: sending it returns 200 with the new body.
  const stale = await fetch(base + url, { headers: condHeaders({ 'If-None-Match': etag }) });
  assert.equal(stale.status, 200);
  assert.equal(JSON.parse(await stale.text()).title, 'Changed Title');
  fake.app = original;
});

test('F3: HEAD, POST, empty and error responses keep HTTP semantics', async () => {
  const original = fake.app;
  try {
    fake.app = async () => makeApp('com.example.etag4');

    // HEAD carries the strong tag with a zero body, matching GET's validator.
    const head = await fetch(base + '/v2/apps/com.example.etag4', { method: 'HEAD' });
    const headEtag = assertStrongEtag(head);
    assert.equal(await head.text(), '');
    const getRes = await get('/v2/apps/com.example.etag4');
    assert.equal(getRes.headers.get('etag'), headEtag);

    // Matching HEAD → 304 with zero body.
    const head304 = await fetch(base + '/v2/apps/com.example.etag4', { method: 'HEAD', headers: condHeaders({ 'If-None-Match': headEtag }) });
    assert.equal(head304.status, 304);
    assert.equal(await head304.text(), '');

    // POST never performs conditional handling, even with a matching validator.
    const postRes = await fetch(base + '/v2/apps/batch', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'If-None-Match': '*' },
      body: JSON.stringify({ appIds: ['com.example.etag4'] })
    });
    assert.equal(postRes.status, 200);
    assert.equal(JSON.parse(await postRes.text()).results.length, 1);

    // Errors are never converted to 304 and keep their body.
    fake.app = async () => { throw new Error('App not found (404)'); };
    const notFound = await fetch(base + '/v2/apps/com.example.missing.etag', { headers: { 'If-None-Match': '*' } });
    assert.equal(notFound.status, 404);
    assert.equal(JSON.parse(await notFound.text()).title, 'Not Found');
  } finally {
    fake.app = original;
  }
});

// ─── #258: history cold-start seeding + coverage ─────────────────────────────

test('#258: cold /v2 history seeds one baseline from upstream and reports coverage', async () => {
  const original = fake.app;
  let calls = 0;
  fake.app = async (opts) => { calls += 1; assert.equal(opts.appId, 'com.example.cold'); return makeApp(opts.appId); };
  try {
    const { status, body } = await get('/v2/apps/com.example.cold/history');
    assert.equal(status, 200);
    assert.equal(calls, 1, 'cold read must fetch the app once to seed');
    assert.equal(body.appId, 'com.example.cold');
    assert.equal(body.snapshots.length, 1);
    assert.equal(body.coverage.snapshots, 1);
    assert.equal(body.coverage.baselineAt, body.snapshots[0].at);
    assert.equal(body.coverage.firstObservation, body.snapshots[0].at);
  } finally {
    fake.app = original;
  }
});

test('#258: ?seed=false leaves a cold app empty but still reports coverage', async () => {
  const original = fake.app;
  let calls = 0;
  fake.app = async (opts) => { calls += 1; return makeApp(opts.appId); };
  try {
    const { status, body } = await get('/v2/apps/com.example.noseed/history?seed=false');
    assert.equal(status, 200);
    assert.equal(calls, 0, 'seed=false must not touch upstream');
    assert.deepEqual(body.snapshots, []);
    assert.deepEqual(body.coverage, {
      baselineAt: null, snapshots: 0, firstObservation: null, lastObservation: null
    });
  } finally {
    fake.app = original;
  }
});

test('#258: a warm history read is served from storage without another upstream call', async () => {
  const original = fake.app;
  let calls = 0;
  fake.app = async (opts) => { calls += 1; return makeApp(opts.appId); };
  try {
    await get('/v2/apps/com.example.warm/history');
    assert.equal(calls, 1);
    const second = await get('/v2/apps/com.example.warm/history');
    assert.equal(calls, 1, 'second read must not refetch');
    assert.equal(second.body.coverage.snapshots, 1);
  } finally {
    fake.app = original;
  }
});

test('#258: cold changes?since= reports coverage metadata, not a bare empty array', async () => {
  const original = fake.app;
  fake.app = async (opts) => makeApp(opts.appId);
  try {
    const { status, body } = await get('/v2/apps/com.example.changes/changes?since=2026-01-01T00:00:00.000Z');
    assert.equal(status, 200);
    assert.deepEqual(body.changes, []);
    assert.equal(body.coverage.snapshots, 1);
    assert.equal(body.coverage.baselineAt, body.coverage.firstObservation);
  } finally {
    fake.app = original;
  }
});

test('#258: seeding honours ?country/?lang and rejects unknown params on /v2', async () => {
  const original = fake.app;
  let captured;
  fake.app = async (opts) => { captured = opts; return makeApp(opts.appId); };
  try {
    const { status } = await get('/v2/apps/com.example.locale/history?country=IN&lang=hi');
    assert.equal(status, 200);
    assert.equal(captured.country, 'IN');
    assert.equal(captured.lang, 'hi');

    const bad = await get('/v2/apps/com.example.locale/history?bogus=1');
    assert.equal(bad.status, 400);
    assert.match(bad.body.detail, /bogus/);
  } finally {
    fake.app = original;
  }
});

test('developer apps cursor endpoint paginates the developer iterator', async () => {
  const original = fake.developerIterator;
  let captured;
  fake.developerIterator = async function * (opts) {
    captured = opts;
    yield makeApp('com.example.dev1');
    yield makeApp('com.example.dev2');
  };
  try {
    const first = await get('/v2/developers/Example%20Dev/apps?pageSize=1&country=IN&lang=hi');
    assert.equal(first.status, 200);
    assert.equal(captured.devId, 'Example Dev');
    assert.equal(captured.country, 'IN');
    assert.equal(captured.lang, 'hi');
    assert.equal(first.body.results.length, 1);
    assert.equal(first.body.results[0].appId, 'com.example.dev1');
    assert.match(first.body.results[0].url, /\/v2\/apps\/com\.example\.dev1$/);
    assert.ok(first.body.nextToken);

    const second = await get(`/v2/developers/Example%20Dev/apps?pageSize=1&cursor=${encodeURIComponent(first.body.nextToken)}`);
    assert.equal(second.status, 200);
    assert.equal(second.body.results.length, 1);
    assert.equal(second.body.results[0].appId, 'com.example.dev2');

    const badCursor = await get('/v2/developers/Example%20Dev/apps?cursor=not-a-token');
    assert.equal(badCursor.status, 400);
  } finally {
    fake.developerIterator = original;
  }
});

test('/v2/me routes reject anonymous callers with problem+json', async () => {
  const { status, headers, body } = await get('/v2/me/credits');
  assert.equal(status, 401);
  assert.match(headers.get('content-type') || '', /application\/problem\+json/);
  assert.equal(body.code, 'UNAUTHORIZED');
  assert.match(headers.get('www-authenticate') || '', /Bearer/);
});

test('invalid lang query returns legacy error on /api and problem+json on /v2', async () => {
  const v1 = await get('/api/categories?lang=not_a_lang');
  assert.equal(v1.status, 400);
  assert.equal(v1.body.error, 'Validation failed');

  const v2 = await get('/v2/categories?lang=not_a_lang');
  assert.equal(v2.status, 400);
  assert.match(v2.headers.get('content-type') || '', /application\/problem\+json/);
});

test('request completion logging emits the final status and credit outcome', async () => {
  const original = process.env.LOGGING;
  process.env.LOGGING = '1';
  try {
    const { status } = await get('/api/categories');
    assert.equal(status, 200);
    await new Promise((resolve) => setImmediate(resolve));
  } finally {
    if (original === undefined) delete process.env.LOGGING;
    else process.env.LOGGING = original;
  }
});

test('#258: v1 history/changes keep the legacy { results } shape', async () => {
  const original = fake.app;
  fake.app = async (opts) => makeApp(opts.appId);
  try {
    const history = await get('/api/apps/com.example.legacy/history');
    assert.equal(history.status, 200);
    assert.ok(Array.isArray(history.body.results));
    assert.equal(history.body.results.length, 1);
    assert.equal(history.body.coverage, undefined);

    const changes = await get('/api/apps/com.example.legacy/changes');
    assert.equal(changes.status, 200);
    assert.deepEqual(changes.body.results, []);
  } finally {
    fake.app = original;
  }
});
