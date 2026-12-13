'use strict';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';

import { ipSaltIssue } from '../lib/middleware/auth.js';
import { REDACT_PATHS } from '../lib/logger.js';
import { adminPageHandler } from '../lib/admin.js';
import { countExpensiveRootFields, graphqlCost } from '../lib/graphql/cost.js';
import { chargeCredits } from '../lib/middleware/credits.js';
import { getBalance, grantCredits } from '../lib/ledger.js';
import { getStore, resetStore } from '../lib/store/index.js';
import { createSchema, skipWithoutDb } from './helpers/db.js';

// Security milestone §7b: fail-closed secrets, header/CSP posture, log
// redaction, free 304s, and GraphQL fan-out costing.

test('ipSaltIssue rejects missing, placeholder and short salts', () => {
  assert.match(ipSaltIssue({}), /not set/);
  assert.match(ipSaltIssue({ GPLAY_IP_SALT: 'gplay-anon-v1' }), /placeholder/);
  assert.match(ipSaltIssue({ GPLAY_IP_SALT: 'change-me' }), /placeholder|too short/);
  assert.match(ipSaltIssue({ GPLAY_IP_SALT: 'abc123' }), /too short/);
  assert.equal(ipSaltIssue({ GPLAY_IP_SALT: 'a-random-secret-salt-value-0123456789' }), null);
});

test('pino redaction covers every credential header shape', () => {
  for (const path of [
    'req.headers.authorization',
    'req.headers["x-api-key"]',
    'headers.authorization',
    'headers["x-api-key"]'
  ]) {
    assert.ok(REDACT_PATHS.includes(path), `missing redaction for ${path}`);
  }
});

test('admin console is served with a hash-based CSP and no unsafe-inline', () => {
  const headers = {};
  const res = {
    setHeader(name, value) { headers[name.toLowerCase()] = value; },
    type() { return this; },
    send() { return this; }
  };
  adminPageHandler({}, res);
  const csp = headers['content-security-policy'];
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /script-src 'sha256-[A-Za-z0-9+/=]+'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.doesNotMatch(csp, /unsafe-inline/);
});

test('GraphQL cost counts aliases and fragment spreads, not nested fields', () => {
  const aliased = '{ a: app(appId:"x") { title } b: app(appId:"y") { title } }';
  assert.equal(countExpensiveRootFields(aliased), 2);

  const fragmented = 'query { ...Q } fragment Q on Query { app(appId:"x") { title } search(term:"y") { appId } }';
  assert.equal(countExpensiveRootFields(fragmented), 2);

  const nested = '{ app(appId:"x") { permissions similar reviews } }';
  assert.equal(countExpensiveRootFields(nested), 1);

  assert.equal(countExpensiveRootFields('{ app('), null);
  assert.equal(graphqlCost('{ categories }'), 2);
  assert.equal(graphqlCost(aliased), 2);
  assert.equal(graphqlCost('{ a: app(appId:"x"){title} b: app(appId:"y"){title} c: app(appId:"z"){title} }'), 3);
  assert.equal(graphqlCost(null), 2);
});

// --- chargeCredits: 304s are free -------------------------------------------

async function freshStore(t) {
  if (skipWithoutDb(t)) return undefined;
  const schema = await createSchema('security');
  const saved = process.env.DATABASE_URL;
  process.env.DATABASE_URL = schema.url;
  delete process.env.GPLAY_STORE;
  resetStore();
  const store = getStore();
  await store.migrate();
  t.after(async () => {
    await store.close();
    resetStore();
    if (saved === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = saved;
    await schema.drop();
  });
  return store;
}

function fakeReqRes({ orgId, headers = {}, path = '/v2/apps/com.example', body, query } = {}) {
  const req = {
    path,
    method: 'GET',
    body,
    query,
    auth: { kind: 'key', orgId, keyId: 'k1', plan: 'free' },
    get(name) { return headers[name.toLowerCase()] || undefined; }
  };
  const res = new EventEmitter();
  res.statusCode = 200;
  res.set = () => {};
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = () => res;
  return { req, res };
}

async function runMiddleware(req, res) {
  let nextCalled = false;
  await chargeCredits()(req, res, () => { nextCalled = true; });
  return nextCalled;
}

async function waitForBalance(orgId, expected) {
  for (let i = 0; i < 50; i += 1) {
    if ((await getBalance(orgId)) === expected) return;
    await new Promise((resolve) => { setTimeout(resolve, 20); });
  }
  assert.equal(await getBalance(orgId), expected);
}

test('a 304 conditional response is never debited', async (t) => {
  const store = await freshStore(t);
  if (!store) return;
  await store.exec('INSERT INTO orgs (id, name, plan) VALUES (\'org304\', \'org304\', \'free\')');
  await grantCredits({ orgId: 'org304', credits: 10, requestId: 'seed-304' });

  const { req, res } = fakeReqRes({ orgId: 'org304', headers: { 'if-none-match': '"abc"' } });
  assert.equal(await runMiddleware(req, res), true);
  res.statusCode = 304;
  res.emit('finish');
  await new Promise((resolve) => { setTimeout(resolve, 100); });
  assert.equal(await getBalance('org304'), 10);
});

test('a conditional request that returns 200 is debited normally', async (t) => {
  const store = await freshStore(t);
  if (!store) return;
  await store.exec('INSERT INTO orgs (id, name, plan) VALUES (\'org200\', \'org200\', \'free\')');
  await grantCredits({ orgId: 'org200', credits: 10, requestId: 'seed-200' });

  const { req, res } = fakeReqRes({ orgId: 'org200', headers: { 'if-none-match': '"stale"' } });
  assert.equal(await runMiddleware(req, res), true);
  res.statusCode = 200;
  res.emit('finish');
  await waitForBalance('org200', 9);
});

test('a broke org with a conditional header passes pre-check (304 may be free)', async (t) => {
  const store = await freshStore(t);
  if (!store) return;
  await store.exec('INSERT INTO orgs (id, name, plan) VALUES (\'org0\', \'org0\', \'free\')');

  const { req, res } = fakeReqRes({ orgId: 'org0', headers: { 'if-none-match': '"abc"' } });
  assert.equal(await runMiddleware(req, res), true);

  const broke = fakeReqRes({ orgId: 'org0' });
  assert.equal(await runMiddleware(broke.req, broke.res), false);
  assert.equal(broke.res.statusCode, 402);
});

test('GraphQL queries beyond the resource cap are rejected with 400', async (t) => {
  const store = await freshStore(t);
  if (!store) return;
  await store.exec('INSERT INTO orgs (id, name, plan) VALUES (\'orgql\', \'orgql\', \'free\')');
  await grantCredits({ orgId: 'orgql', credits: 100, requestId: 'seed-ql' });

  const fields = Array.from({ length: 21 }, (_, i) => `f${i}: app(appId:"com.example.${i}") { title }`).join(' ');
  const { req, res } = fakeReqRes({
    orgId: 'orgql',
    path: '/v2/graphql',
    body: { query: `{ ${fields} }` }
  });
  req.method = 'POST';
  assert.equal(await runMiddleware(req, res), false);
  assert.equal(res.statusCode, 400);
});
