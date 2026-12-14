'use strict';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';

import { getStore, resetStore } from '../lib/store/index.js';
import { createSchema, skipWithoutDb } from './helpers/db.js';
import { authenticate, authModeIssue, isMeteredPath, today, clearKeyVerifyCache } from '../lib/middleware/auth.js';
import { chargeCredits } from '../lib/middleware/credits.js';
import { grantCredits } from '../lib/ledger.js';

const SCRYPT_KEYLEN = 32;

function hashSecret(secret) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(secret, salt, SCRYPT_KEYLEN);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

async function freshStore(t) {
  if (skipWithoutDb(t)) return undefined;
  clearKeyVerifyCache();
  const schema = await createSchema('auth');
  const saved = process.env.DATABASE_URL;
  process.env.DATABASE_URL = schema.url;
  delete process.env.GPLAY_STORE;
  resetStore();

  const store = getStore();
  await store.migrate();
  await store.exec('INSERT INTO orgs (id, name, plan) VALUES (?, ?, ?)', ['org_a', 'acme', 'free']);

  t.after(async () => {
    await store.close();
    resetStore();
    delete process.env.GPLAY_AUTH_MODE;
    delete process.env.GPLAY_ANON_DAILY_CREDITS;
    if (saved === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = saved;
    await schema.drop();
  });
  return store;
}

async function addKey(store, { prefix, secret, status = 'active', orgId = 'org_a' }) {
  await store.exec(
    `INSERT INTO api_keys (id, org_id, name, prefix, last4, hash, status)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [crypto.randomUUID(), orgId, prefix, prefix, secret.slice(-4), hashSecret(secret), status]
  );
}

function fakeRes() {
  const res = Object.assign(new EventEmitter(), {
    statusCode: 200,
    headers: {},
    body: undefined,
    set(name, value) {
      this.headers[name] = value;
      return this;
    },
    setHeader(name, value) {
      this.headers[name] = value;
      return this;
    },
    writeHead(status) {
      this.statusCode = status;
      this.headersSent = true;
      return this;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
    emit(...args) {
      return EventEmitter.prototype.emit.apply(this, args);
    }
  });
  return res;
}

function fakeReq({ path = '/v2/apps/com.example', headers = {}, ip = '203.0.113.7' } = {}) {
  const lowered = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    path,
    ip,
    body: {},
    get(name) {
      return lowered[String(name).toLowerCase()];
    }
  };
}

async function run(middleware, req) {
  const res = fakeRes();
  let nextError;
  let nextCalled = false;
  await middleware(req, res, (err) => {
    nextCalled = true;
    nextError = err;
  });
  return { res, nextCalled, nextError };
}

test('#294 authModeIssue accepts unset/valid modes and rejects bogus values', () => {
  assert.equal(authModeIssue({}), null);
  assert.equal(authModeIssue({ GPLAY_AUTH_MODE: '' }), null);
  assert.equal(authModeIssue({ GPLAY_AUTH_MODE: 'optional' }), null);
  assert.equal(authModeIssue({ GPLAY_AUTH_MODE: ' REQUIRED ' }), null);
  assert.equal(authModeIssue({ GPLAY_AUTH_MODE: 'Off' }), null);
  assert.match(authModeIssue({ GPLAY_AUTH_MODE: 'bogus' }), /GPLAY_AUTH_MODE/);
  assert.match(authModeIssue({ GPLAY_AUTH_MODE: 'enabled' }), /off, optional, required/);
});

test('/v2 health endpoints are never metered or authenticated', () => {
  assert.equal(isMeteredPath('/v2/healthz'), false);
  assert.equal(isMeteredPath('/healthz'), false);
  assert.equal(isMeteredPath('/v2/apps/com.example'), true);
  assert.equal(isMeteredPath('/api/apps/com.example'), false);
});

test('missing key is rejected when GPLAY_AUTH_MODE=required', async (t) => {
  if (!(await freshStore(t))) return;
  process.env.GPLAY_AUTH_MODE = 'required';

  const { res, nextCalled } = await run(authenticate(), fakeReq());
  assert.equal(nextCalled, false);
  assert.equal(res.statusCode, 401);
  assert.equal(res.body.code, 'UNAUTHORIZED');
  assert.equal(res.headers['WWW-Authenticate'], 'Bearer realm="google-play-api"');
});

test('a valid key resolves to its org, plan and limits', async (t) => {
  const store = await freshStore(t);
  if (!store) return;
  process.env.GPLAY_AUTH_MODE = 'required';
  const secret = 'abcdefghijklmnopqrstuvwxyz234567';
  await addKey(store, { prefix: 'aaaaaaaaaa', secret });

  const req = fakeReq({ headers: { authorization: `Bearer gpa_aaaaaaaaaa_${secret}` } });
  const { res, nextCalled } = await run(authenticate(), req);

  assert.equal(nextCalled, true);
  assert.equal(req.auth.kind, 'key');
  assert.equal(req.auth.orgId, 'org_a');
  assert.equal(req.auth.plan, 'free');
  assert.equal(req.auth.planLimits.rpm, 10);
  assert.equal(res.headers['X-RateLimit-Plan'], 'free');
});

test('malformed, unknown and revoked keys fail closed', async (t) => {
  const store = await freshStore(t);
  if (!store) return;
  process.env.GPLAY_AUTH_MODE = 'required';
  const secret = 'abcdefghijklmnopqrstuvwxyz234567';
  await addKey(store, { prefix: 'bbbbbbbbbb', secret, status: 'revoked' });

  const malformed = await run(authenticate(), fakeReq({ headers: { authorization: 'Bearer gpa_nope' } }));
  assert.equal(malformed.res.statusCode, 401);

  const unknown = await run(authenticate(), fakeReq({ headers: { 'X-API-Key': `gpa_cccccccccc_${secret}` } }));
  assert.equal(unknown.res.statusCode, 401);

  const revoked = await run(authenticate(), fakeReq({ headers: { authorization: `Bearer gpa_bbbbbbbbbb_${secret}` } }));
  assert.equal(revoked.res.statusCode, 403);
  assert.equal(revoked.res.body.code, 'KEY_REVOKED');
});

test('without a key the caller becomes anonymous with a hashed IP', async (t) => {
  if (!(await freshStore(t))) return;
  delete process.env.GPLAY_AUTH_MODE;

  const req = fakeReq();
  const { nextCalled } = await run(authenticate(), req);
  assert.equal(nextCalled, true);
  assert.equal(req.auth.kind, 'anon');
  assert.equal(req.auth.ipHash.length, 32);
  assert.notEqual(req.auth.ipHash, '203.0.113.7');
});

test('GPLAY_AUTH_MODE=off skips authentication entirely', async (t) => {
  if (!(await freshStore(t))) return;
  process.env.GPLAY_AUTH_MODE = 'off';

  const req = fakeReq();
  const { nextCalled } = await run(authenticate(), req);
  assert.equal(nextCalled, true);
  assert.equal(req.auth, undefined);
});

test('an exhausted anonymous allowance stops before the upstream call', async (t) => {
  const store = await freshStore(t);
  if (!store) return;
  process.env.GPLAY_ANON_DAILY_CREDITS = '2';

  const req = fakeReq();
  req.auth = { kind: 'anon', ipHash: 'hash_1' };
  req.path = '/v2/apps/com.example/reviews';
  await store.exec('INSERT INTO anon_daily (ip_hash, day, credits) VALUES (?, ?, ?)', ['hash_1', today(), 2]);

  const charged = await run(chargeCredits(), req);
  assert.equal(charged.nextCalled, false);
  assert.equal(charged.res.statusCode, 402);
  assert.equal(charged.res.body.code, 'ANONYMOUS_QUOTA_EXHAUSTED');
  assert.equal(charged.res.body.links.signup, '/auth/login');
  assert.equal(charged.res.body.links.pricing, '/docs/pricing.html');
  assert.match(charged.res.body.detail, /\/auth\/login/);
  assert.match(charged.res.body.detail, /weekly credit allowance/);
  assert.equal(charged.res.headers['X-Credits-Charged'], '0');
});

test('an org with no credits is refused before the upstream call', async (t) => {
  const store = await freshStore(t);
  if (!store) return;

  const req = fakeReq();
  req.auth = { kind: 'key', keyId: 'k1', orgId: 'org_a', plan: 'free', planLimits: { rpm: 10 } };
  req.path = '/v2/apps/com.example/reviews';

  const { res, nextCalled } = await run(chargeCredits(), req);
  assert.equal(nextCalled, false);
  assert.equal(res.statusCode, 402);
  assert.equal(res.body.code, 'INSUFFICIENT_CREDITS');
  assert.equal(res.body.links.topup, '/v2/me/topup');
  assert.equal(res.body.links.dashboard, '/dashboard');
  assert.equal(res.body.links.billing, '/docs/billing.html');
  assert.match(res.body.detail, /Top up at POST \/v2\/me\/topup/);
  assert.match(res.body.detail, /\/dashboard/);
  assert.equal(res.headers['X-Credits-Charged'], '0');
});

test('a successful call debits the ledger and records usage', async (t) => {
  const store = await freshStore(t);
  if (!store) return;
  await grantCredits({ orgId: 'org_a', credits: 10 });

  const req = fakeReq();
  req.auth = { kind: 'key', keyId: 'k1', orgId: 'org_a', plan: 'free', planLimits: { rpm: 10 } };
  req.path = '/v2/apps/com.example/reviews';

  const { res, nextCalled } = await run(chargeCredits(), req);
  assert.equal(nextCalled, true);
  // Header is stamped at writeHead from the actual outcome (#238).
  res.writeHead(200);
  assert.equal(res.headers['X-Credits-Charged'], '1');

  // The debit is written when the response finishes, not when it starts.
  res.emit('finish');

  // The debit and the rollup happen after the response finishes.
  for (let i = 0; i < 50; i++) {
    const row = await store.one('SELECT COUNT(*) AS n FROM ledger WHERE org_id = ? AND kind = ?', ['org_a', 'debit']);
    if (Number(row.n) === 1) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  const debit = await store.one('SELECT SUM(delta) AS d FROM ledger WHERE org_id = ?', ['org_a']);
  assert.equal(Number(debit.d), 9);
});

test('error responses stamp X-Credits-Charged 0 and never debit (#238)', async (t) => {
  const store = await freshStore(t);
  if (!store) return;
  await grantCredits({ orgId: 'org_a', credits: 10 });

  const req = fakeReq();
  req.auth = { kind: 'key', keyId: 'k1', orgId: 'org_a', plan: 'free', planLimits: { rpm: 10 } };
  req.path = '/v2/apps/com.example/reviews';

  const { res, nextCalled } = await run(chargeCredits(), req);
  assert.equal(nextCalled, true);
  // Downstream handler fails: header must reflect the actual 0 charge.
  res.writeHead(404);
  assert.equal(res.headers['X-Credits-Charged'], '0');

  res.emit('finish');
  await new Promise((resolve) => setTimeout(resolve, 60));
  const debit = await store.one('SELECT SUM(delta) AS d FROM ledger WHERE org_id = ?', ['org_a']);
  assert.equal(Number(debit.d), 10);
});
