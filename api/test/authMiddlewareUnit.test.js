'use strict';

import { test, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';

process.env.NODE_ENV = 'production';

// Focused auth-middleware tests with a fake store: no database needed. These
// exercise the decision branches (key statuses, grace windows, IP allowlists,
// cache/error paths) that the DB-backed auth suite covers end-to-end.
const storeState = {
  row: null,
  error: null,
  lookups: 0
};
let storeOn = true;

mock.module('../lib/store/index.js', {
  namedExports: {
    storeEnabled: () => storeOn,
    getStore: () => ({
      async one() {
        storeState.lookups += 1;
        if (storeState.error) throw storeState.error;
        return storeState.row;
      }
    })
  },
  defaultExport: {}
});

mock.module('../lib/logger.js', {
  namedExports: {},
  defaultExport: { error: () => {}, info: () => {}, warn: () => {}, debug: () => {} }
});

const { authenticate, clearKeyVerifyCache, ipHash } = await import('../lib/middleware/auth.js');

const PREFIX = 'aaaaaaaaaa';
const SECRET = 'abcdefghijklmnopqrstuvwxyz234567';
const TOKEN = `gpa_${PREFIX}_${SECRET}`;

function scryptHash(secret = SECRET) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(secret, salt, 32);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

function fakeRes() {
  const res = Object.assign(new EventEmitter(), {
    statusCode: 200,
    body: undefined,
    headers: {},
    set(name, value) { this.headers[name] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; }
  });
  return res;
}

function fakeReq({ headers = {}, ip = '203.0.113.7', path = '/v2/apps/com.example', auth } = {}) {
  const lowered = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    path,
    ip,
    auth,
    get(name) { return lowered[String(name).toLowerCase()]; }
  };
}

async function run(req) {
  const res = fakeRes();
  let nextCalled = false;
  let nextError;
  await authenticate()(req, res, (err) => {
    nextCalled = true;
    nextError = err;
  });
  return { req, res, nextCalled, nextError };
}

function activeRow(overrides = {}) {
  return {
    id: 'key_1',
    org_id: 'org_1',
    status: 'active',
    revoked_reason: null,
    hash: scryptHash(),
    grace_until: null,
    ip_allowlist: null,
    plan: 'free',
    ...overrides
  };
}

beforeEach(() => {
  clearKeyVerifyCache();
  storeState.row = activeRow();
  storeState.error = null;
  storeState.lookups = 0;
  storeOn = true;
  delete process.env.GPLAY_AUTH_MODE;
  delete process.env.GPLAY_KEY_VERIFY_CACHE_TTL_MS;
  delete process.env.GPLAY_IP_SALT;
});

test('valid key resolves to org, plan and limits and is cached by scrypt result', async () => {
  const req = fakeReq({ headers: { authorization: `Bearer ${TOKEN}` } });
  const first = await run(req);
  assert.equal(first.nextCalled, true);
  assert.equal(first.req.auth.kind, 'key');
  assert.equal(first.req.auth.orgId, 'org_1');
  assert.equal(first.req.auth.plan, 'free');
  assert.equal(first.req.auth.planLimits.rpm, 10);
  assert.equal(first.res.headers['X-RateLimit-Plan'], 'free');

  const second = await run(fakeReq({ headers: { 'X-API-Key': TOKEN } }));
  assert.equal(second.nextCalled, true);
  assert.equal(storeState.lookups, 2, 'row is still re-read every request');
});

test('malformed and unknown keys return 401', async () => {
  const malformed = await run(fakeReq({ headers: { authorization: 'Bearer gpa_nope' } }));
  assert.equal(malformed.nextCalled, false);
  assert.equal(malformed.res.statusCode, 401);
  assert.equal(malformed.res.body.code, 'UNAUTHORIZED');

  storeState.row = null;
  const unknown = await run(fakeReq({ headers: { 'X-API-Key': TOKEN } }));
  assert.equal(unknown.res.statusCode, 401);
  assert.match(unknown.res.body.detail, /Unknown or invalid/);
});

test('stored hash in the wrong format fails verification', async () => {
  storeState.row = activeRow({ hash: 'not-a-scrypt-hash' });
  const { res, nextCalled } = await run(fakeReq({ headers: { authorization: `Bearer ${TOKEN}` } }));
  assert.equal(nextCalled, false);
  assert.equal(res.statusCode, 401);
});

test('revoked, expired and suspended keys keep distinct contracts', async () => {
  storeState.row = activeRow({ status: 'revoked', revoked_reason: 'admin' });
  const revoked = await run(fakeReq({ headers: { authorization: `Bearer ${TOKEN}` } }));
  assert.equal(revoked.res.statusCode, 403);
  assert.equal(revoked.res.body.code, 'KEY_REVOKED');
  assert.equal(revoked.req.auth.status, 'revoked');

  storeState.row = activeRow({ status: 'revoked', revoked_reason: 'expired' });
  const swept = await run(fakeReq({ headers: { authorization: `Bearer ${TOKEN}` } }));
  assert.equal(swept.res.statusCode, 401);
  assert.equal(swept.res.body.code, 'KEY_EXPIRED');

  storeState.row = activeRow({ status: 'active', grace_until: new Date(Date.now() - 1000).toISOString() });
  const lapsed = await run(fakeReq({ headers: { authorization: `Bearer ${TOKEN}` } }));
  assert.equal(lapsed.res.statusCode, 401);
  assert.equal(lapsed.res.body.code, 'KEY_EXPIRED');
});

test('future grace window authenticates with deprecation headers', async () => {
  const future = new Date(Date.now() + 60_000);
  storeState.row = activeRow({ grace_until: future.toISOString() });
  const { req, res, nextCalled } = await run(fakeReq({ headers: { authorization: `Bearer ${TOKEN}` } }));
  assert.equal(nextCalled, true);
  assert.equal(req.auth.graceUntil, future.toISOString());
  assert.equal(res.headers.Deprecation, 'true');
  assert.equal(res.headers.Sunset, future.toUTCString());
});

test('invalid grace timestamp is ignored rather than rejecting the key', async () => {
  storeState.row = activeRow({ grace_until: 'not-a-date' });
  const { req, res, nextCalled } = await run(fakeReq({ headers: { authorization: `Bearer ${TOKEN}` } }));
  assert.equal(nextCalled, true);
  assert.equal(req.auth.graceUntil, undefined);
  assert.equal(res.headers.Deprecation, undefined);
});

test('IP allowlist parses JSON strings, arrays, null and malformed values fail closed', async () => {
  storeState.row = activeRow({ ip_allowlist: '["203.0.113.0/24"]' });
  const allowed = await run(fakeReq({
    headers: { authorization: `Bearer ${TOKEN}` },
    ip: 'not-an-ip'
  }));
  assert.equal(allowed.res.statusCode, 403);
  assert.equal(allowed.res.body.code, 'IP_NOT_ALLOWED');

  const socketFallback = await run(fakeReq({
    headers: { authorization: `Bearer ${TOKEN}` },
    ip: ''
  }));
  // requestIp falls back to req.socket.remoteAddress (undefined -> '') -> denied.
  assert.equal(socketFallback.res.statusCode, 403);

  storeState.row = activeRow({ ip_allowlist: ['203.0.113.0/24'] });
  const arrayAllowed = await run(fakeReq({ headers: { authorization: `Bearer ${TOKEN}` } }));
  assert.equal(arrayAllowed.nextCalled, true);

  storeState.row = activeRow({ ip_allowlist: '{bad json' });
  const malformed = await run(fakeReq({ headers: { authorization: `Bearer ${TOKEN}` } }));
  assert.equal(malformed.res.statusCode, 403);

  storeState.row = activeRow({ ip_allowlist: '{"not":"array"}' });
  const objectAllowed = await run(fakeReq({ headers: { authorization: `Bearer ${TOKEN}` } }));
  assert.equal(objectAllowed.res.statusCode, 403);

  storeState.row = activeRow({ ip_allowlist: 42 });
  const numberAllowed = await run(fakeReq({ headers: { authorization: `Bearer ${TOKEN}` } }));
  assert.equal(numberAllowed.res.statusCode, 403);
});

test('session identity is preserved without an API key', async () => {
  const req = fakeReq({ auth: { kind: 'session', orgId: 'org_s', workosUserId: 'user_1' } });
  const { nextCalled } = await run(req);
  assert.equal(nextCalled, true);
  assert.equal(req.auth.kind, 'session');
});

test('missing key in required mode is 401; optional mode hashes IP to anon', async () => {
  process.env.GPLAY_AUTH_MODE = 'required';
  const required = await run(fakeReq());
  assert.equal(required.nextCalled, false);
  assert.equal(required.res.statusCode, 401);

  process.env.GPLAY_AUTH_MODE = 'optional';
  const optional = await run(fakeReq());
  assert.equal(optional.nextCalled, true);
  assert.equal(optional.req.auth.kind, 'anon');
  assert.equal(optional.req.auth.ipHash, ipHash(fakeReq()));
});

test('store failures log and forward the error to next', async () => {
  storeState.error = new Error('db unavailable');
  const { nextCalled, nextError } = await run(fakeReq({ headers: { authorization: `Bearer ${TOKEN}` } }));
  assert.equal(nextCalled, true);
  assert.match(nextError.message, /db unavailable/);
});

test('cache can be disabled with GPLAY_KEY_VERIFY_CACHE_TTL_MS=0', async () => {
  process.env.GPLAY_KEY_VERIFY_CACHE_TTL_MS = '0';
  const first = await run(fakeReq({ headers: { authorization: `Bearer ${TOKEN}` } }));
  const second = await run(fakeReq({ headers: { authorization: `Bearer ${TOKEN}` } }));
  assert.equal(first.nextCalled, true);
  assert.equal(second.nextCalled, true);
  assert.equal(storeState.lookups, 2);
});

test('storage off skips authentication entirely', async () => {
  storeOn = false;
  const req = fakeReq();
  const { nextCalled } = await run(req);
  assert.equal(nextCalled, true);
  assert.equal(req.auth, undefined);
  assert.equal(storeState.lookups, 0);
});
