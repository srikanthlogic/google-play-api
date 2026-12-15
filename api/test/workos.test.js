'use strict';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

import Express from 'express';

import {
  verifyWebhookSignature,
  workosCookiePasswordIssue,
  workosConfigIssue,
  workosConfig,
  workosConfigured,
  webhookConfigured,
  getWorkosClient,
  resetWorkosClient,
  cookieValue,
  sessionCookieHeader,
  clearSessionCookieHeader,
  loadSession,
  SESSION_COOKIE
} from '../lib/workos.js';
import {
  provisionOrgForWorkosUser,
  suspendOrgKeysForWorkosUser,
  removeWorkosMembership,
  ProvisionCapError
} from '../lib/provision.js';
import { createWebhookRouter, dashboardSession } from '../lib/workosRoutes.js';
import { createKeyHandler } from '../lib/me.js';
import { getBalance } from '../lib/ledger.js';
import { getStore, resetStore } from '../lib/store/index.js';
import { createSchema, skipWithoutDb } from './helpers/db.js';

// WorkOS milestone §2: signature verification, JIT provisioning with farm
// caps, lifecycle webhooks, session/key audience separation, key creation.

function sign({ timestampMs = 1700000000000, body, secret }) {
  return crypto.createHmac('sha256', secret).update(`${timestampMs}.${body}`).digest('hex');
}

const SECRET = 'whsec_test-webhook-secret-0123456789';

test('#294 workosCookiePasswordIssue rejects a short configured password only', () => {
  assert.equal(workosCookiePasswordIssue({}), null);
  assert.equal(workosCookiePasswordIssue({ WORKOS_COOKIE_PASSWORD: '' }), null);
  assert.match(workosCookiePasswordIssue({ WORKOS_COOKIE_PASSWORD: 'short-secret' }), /WORKOS_COOKIE_PASSWORD/);
  assert.notEqual(workosCookiePasswordIssue({ WORKOS_COOKIE_PASSWORD: 'x'.repeat(31) }), null);
  assert.equal(workosCookiePasswordIssue({ WORKOS_COOKIE_PASSWORD: 'x'.repeat(32) }), null);
  assert.notEqual(workosConfigIssue({ WORKOS_COOKIE_PASSWORD: 'short' }), null);
});

test('webhook signatures verify for a correctly signed payload', () => {
  const body = JSON.stringify({ id: 'evt_1', event: 'user.created', data: { id: 'user_1' } });
  const ts = 1700000000000;
  const headers = { 'workos-signature': `t=${ts},v1=${sign({ timestampMs: ts, body, secret: SECRET })}` };
  assert.equal(verifyWebhookSignature({ rawBody: body, headers, secret: SECRET, nowMs: ts + 1000 }), true);
});

test('tampered bodies, stale timestamps and missing headers are rejected', () => {
  const body = JSON.stringify({ event: 'user.deleted', data: { id: 'user_1' } });
  const ts = 1700000000000;
  const headers = { 'workos-signature': `t=${ts},v1=${sign({ timestampMs: ts, body, secret: SECRET })}` };
  assert.equal(verifyWebhookSignature({ rawBody: `${body}x`, headers, secret: SECRET, nowMs: ts + 1000 }), false);
  assert.equal(verifyWebhookSignature({ rawBody: body, headers, secret: SECRET, nowMs: ts + 400000 }), false);
  assert.equal(verifyWebhookSignature({ rawBody: body, headers: {}, secret: SECRET, nowMs: ts + 1000 }), false);
  assert.equal(verifyWebhookSignature({ rawBody: body, headers, secret: '', nowMs: ts + 1000 }), false);
});

test('workos config detection requires api key, client id and cookie password', () => {
  assert.deepEqual(workosConfig({}), { apiKey: '', clientId: '', webhookSecret: '', cookiePassword: '' });
  assert.equal(workosConfigured({}), false);
  assert.equal(workosConfigured({
    WORKOS_API_KEY: 'sk_test',
    WORKOS_CLIENT_ID: 'client_1'
  }), false);
  assert.equal(workosConfigured({
    WORKOS_API_KEY: 'sk_test',
    WORKOS_CLIENT_ID: 'client_1',
    WORKOS_COOKIE_PASSWORD: 'x'.repeat(32)
  }), true);
  assert.equal(webhookConfigured({ WORKOS_WEBHOOK_SECRET: 'whsec' }), true);
  assert.equal(webhookConfigured({}), false);
});

test('getWorkosClient returns null without an API key and caches the SDK client', () => {
  const saved = process.env.WORKOS_API_KEY;
  try {
    delete process.env.WORKOS_API_KEY;
    resetWorkosClient();
    assert.equal(getWorkosClient(), null);

    process.env.WORKOS_API_KEY = 'sk_test_cached_client';
    const first = getWorkosClient();
    assert.ok(first);
    assert.equal(getWorkosClient(), first);
    resetWorkosClient();
    const fresh = getWorkosClient();
    assert.ok(fresh);
    assert.notEqual(fresh, first);
  } finally {
    resetWorkosClient();
    if (saved === undefined) delete process.env.WORKOS_API_KEY;
    else process.env.WORKOS_API_KEY = saved;
  }
});

test('cookieValue parses one named cookie and tolerates malformed segments', () => {
  const req = (cookie) => ({ get: (name) => (name === 'cookie' ? cookie : undefined) });
  assert.equal(cookieValue(req(`${SESSION_COOKIE}=sealed%20value; other=1`), SESSION_COOKIE), 'sealed value');
  assert.equal(cookieValue(req('junk; a=1; wos-session=second'), SESSION_COOKIE), 'second');
  assert.equal(cookieValue(req('no-equals; other=1'), SESSION_COOKIE), null);
  assert.equal(cookieValue(req('other=1'), SESSION_COOKIE), null);
  assert.equal(cookieValue(req(undefined), SESSION_COOKIE), null);
});

test('session cookie headers are HttpOnly, SameSite=Lax and Secure in production', () => {
  process.env.NODE_ENV = 'development';
  try {
    const plain = sessionCookieHeader({ secure: false }, 'sealed-value');
    assert.match(plain, /^wos-session=sealed-value;/);
    assert.match(plain, /HttpOnly/);
    assert.match(plain, /SameSite=Lax/);
    assert.doesNotMatch(plain, /Secure/);

    const secureReq = sessionCookieHeader({ secure: true }, 'sealed-value');
    assert.match(secureReq, /; Secure$/);

    process.env.NODE_ENV = 'production';
    const production = sessionCookieHeader({ secure: false }, 'a b');
    assert.match(production, /wos-session=a%20b/);
    assert.match(production, /; Secure$/);
  } finally {
    process.env.NODE_ENV = 'test';
  }

  assert.equal(clearSessionCookieHeader(), 'wos-session=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0');
});

function sessionReq(cookie = `${SESSION_COOKIE}=sealed`) {
  return { secure: false, get: (name) => (name === 'cookie' ? cookie : undefined) };
}

function sessionRes() {
  const headers = {};
  return { headers, setHeader(name, value) { headers[name] = value; } };
}

function fakeWorkosSession({ authenticated, refreshResult, refreshThrows = false } = {}) {
  return {
    async authenticate() {
      return authenticated;
    },
    async refresh() {
      if (refreshThrows) throw new Error('refresh failed');
      return refreshResult;
    },
    getLogoutUrl({ returnTo }) {
      return `https://auth.example/logout?return_to=${encodeURIComponent(returnTo)}`;
    }
  };
}

function fakeWorkosClient(session) {
  return {
    userManagement: {
      loadSealedSession: () => session
    }
  };
}

test('loadSession handles missing client/cookie/password and authenticated sessions', async () => {
  const saved = process.env.WORKOS_COOKIE_PASSWORD;
  try {
    process.env.WORKOS_COOKIE_PASSWORD = 'x'.repeat(32);
    assert.equal(await loadSession(sessionReq(), sessionRes(), null), null);
    assert.equal(await loadSession(sessionReq('other=1'), sessionRes(), fakeWorkosClient(
      fakeWorkosSession({ authenticated: false })
    )), null);

    delete process.env.WORKOS_COOKIE_PASSWORD;
    assert.equal(await loadSession(sessionReq(), sessionRes(), fakeWorkosClient(
      fakeWorkosSession({ authenticated: true })
    )), null);

    process.env.WORKOS_COOKIE_PASSWORD = 'x'.repeat(32);
    const session = fakeWorkosSession({
      authenticated: { authenticated: true, user: { id: 'user_1' }, organizationId: 'org_1' }
    });
    const loaded = await loadSession(sessionReq(), sessionRes(), fakeWorkosClient(session));
    assert.deepEqual(loaded, {
      user: { id: 'user_1' },
      organizationId: 'org_1',
      session
    });

    const noOrg = await loadSession(sessionReq(), sessionRes(), fakeWorkosClient(
      fakeWorkosSession({ authenticated: { authenticated: true, user: { id: 'user_2' } } })
    ));
    assert.equal(noOrg.organizationId, null);
  } finally {
    if (saved === undefined) delete process.env.WORKOS_COOKIE_PASSWORD;
    else process.env.WORKOS_COOKIE_PASSWORD = saved;
  }
});

test('loadSession refreshes an expired session and defaults to logged out on failure', async () => {
  const saved = process.env.WORKOS_COOKIE_PASSWORD;
  try {
    process.env.WORKOS_COOKIE_PASSWORD = 'x'.repeat(32);
    const refreshedSession = fakeWorkosSession({
      authenticated: { authenticated: false },
      refreshResult: {
        authenticated: true,
        sealedSession: 'fresh-sealed',
        user: { id: 'user_refreshed' },
        organizationId: 'org_refreshed'
      }
    });
    const res = sessionRes();
    const refreshed = await loadSession(sessionReq(), res, fakeWorkosClient(refreshedSession));
    assert.equal(refreshed.user.id, 'user_refreshed');
    assert.equal(refreshed.organizationId, 'org_refreshed');
    assert.match(res.headers['Set-Cookie'], /wos-session=fresh-sealed/);

    const failedRefresh = await loadSession(sessionReq(), sessionRes(), fakeWorkosClient(
      fakeWorkosSession({
        authenticated: { authenticated: false },
        refreshResult: { authenticated: false }
      })
    ));
    assert.equal(failedRefresh, null);

    const thrownRefresh = await loadSession(sessionReq(), sessionRes(), fakeWorkosClient(
      fakeWorkosSession({ authenticated: { authenticated: false }, refreshThrows: true })
    ));
    assert.equal(thrownRefresh, null);
  } finally {
    if (saved === undefined) delete process.env.WORKOS_COOKIE_PASSWORD;
    else process.env.WORKOS_COOKIE_PASSWORD = saved;
  }
});

async function freshStore(t) {
  if (skipWithoutDb(t)) return undefined;
  const schema = await createSchema('workos');
  const saved = {
    DATABASE_URL: process.env.DATABASE_URL,
    GPLAY_STORE: process.env.GPLAY_STORE,
    SIGNUP_IP_DAILY_CAP: process.env.SIGNUP_IP_DAILY_CAP
  };
  process.env.DATABASE_URL = schema.url;
  delete process.env.GPLAY_STORE;
  resetStore();
  const store = getStore();
  await store.migrate();
  t.after(async () => {
    await store.close();
    resetStore();
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await schema.drop();
  });
  return store;
}

async function addActiveKey(store, orgId, keyId) {
  await store.exec(
    'INSERT INTO api_keys (id, org_id, name, prefix, last4, hash, status) VALUES (?, ?, \'k\', ?, \'last\', \'x\', \'active\')',
    [keyId, orgId, `pfx-${keyId}`]
  );
}

test('provisioning creates one org with the first weekly grant, exactly once', async (t) => {
  const store = await freshStore(t);
  if (!store) return;

  const first = await provisionOrgForWorkosUser({ workosUserId: 'user_a', ipHash: 'ip1' });
  assert.equal(first.created, true);
  assert.equal(first.plan, 'free');
  assert.equal(await getBalance(first.orgId), 5000);

  const second = await provisionOrgForWorkosUser({ workosUserId: 'user_a', ipHash: 'ip1' });
  assert.equal(second.created, false);
  assert.equal(second.orgId, first.orgId);
  assert.equal(await getBalance(first.orgId), 5000, 're-login must not re-grant');
});

test('the per-IP provisioning cap refuses farm signups', async (t) => {
  const store = await freshStore(t);
  if (!store) return;
  process.env.SIGNUP_IP_DAILY_CAP = '1';

  await provisionOrgForWorkosUser({ workosUserId: 'user_a', ipHash: 'ip-farm' });
  await assert.rejects(
    () => provisionOrgForWorkosUser({ workosUserId: 'user_b', ipHash: 'ip-farm' }),
    (err) => err instanceof ProvisionCapError
  );
  await provisionOrgForWorkosUser({ workosUserId: 'user_c', ipHash: 'ip-other' });
});

test('user deletion suspends the org keys; last-member removal does too', async (t) => {
  const store = await freshStore(t);
  if (!store) return;

  const one = await provisionOrgForWorkosUser({ workosUserId: 'user_del', ipHash: 'ip2' });
  await addActiveKey(store, one.orgId, 'key-del');
  assert.equal(await suspendOrgKeysForWorkosUser('user_del', 'test'), one.orgId);
  let row = await store.one('SELECT status FROM api_keys WHERE id = ?', ['key-del']);
  assert.equal(row.status, 'suspended');

  const two = await provisionOrgForWorkosUser({ workosUserId: 'user_rem', ipHash: 'ip3' });
  await addActiveKey(store, two.orgId, 'key-rem');
  await removeWorkosMembership('user_rem');
  row = await store.one('SELECT status FROM api_keys WHERE id = ?', ['key-rem']);
  assert.equal(row.status, 'suspended');
});

function fakeSessionClient(userId) {
  return {
    userManagement: {
      loadSealedSession() {
        return {
          async authenticate() {
            return { authenticated: true, user: { id: userId, email: 'a@example.com' }, organizationId: null };
          },
          async refresh() { return { authenticated: false }; }
        };
      }
    }
  };
}

function fakeReq(headers = {}) {
  const values = { cookie: 'wos-session=sealed-value', ...headers };
  return {
    ip: '203.0.113.9',
    get(name) { return values[name.toLowerCase()]; }
  };
}

function fakeRes() {
  return { setHeader() {}, set() {}, statusCode: 200, body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
    type() { return this; } };
}

test('dashboard session resolves to the provisioned org; API key headers win', async (t) => {
  const store = await freshStore(t);
  if (!store) return;
  process.env.WORKOS_API_KEY = 'sk_test_fake';
  process.env.WORKOS_CLIENT_ID = 'client_fake';
  process.env.WORKOS_COOKIE_PASSWORD = 'test-cookie-password-0123456789ab';
  t.after(() => {
    delete process.env.WORKOS_API_KEY;
    delete process.env.WORKOS_CLIENT_ID;
    delete process.env.WORKOS_COOKIE_PASSWORD;
  });

  const middleware = dashboardSession(fakeSessionClient('user_sess'));
  const req = fakeReq();
  let nextCalled = false;
  await middleware(req, fakeRes(), () => { nextCalled = true; });
  assert.equal(nextCalled, true);
  assert.equal(req.auth.kind, 'session');
  assert.ok(req.auth.orgId.startsWith('org_'));
  assert.equal(await getBalance(req.auth.orgId), 5000);

  const keyedReq = fakeReq({ authorization: 'Bearer gpa_whatever_whatever' });
  let keyedNext = false;
  await middleware(keyedReq, fakeRes(), () => { keyedNext = true; });
  assert.equal(keyedNext, true);
  assert.equal(keyedReq.auth, undefined, 'explicit API key bypasses session resolution');
});

test('webhook endpoint verifies signatures and suspends on user.deleted', async (t) => {
  const store = await freshStore(t);
  if (!store) return;
  process.env.WORKOS_WEBHOOK_SECRET = SECRET;
  t.after(() => { delete process.env.WORKOS_WEBHOOK_SECRET; });

  const provisioned = await provisionOrgForWorkosUser({ workosUserId: 'user_hook', ipHash: 'ip4' });
  await addActiveKey(store, provisioned.orgId, 'key-hook');

  const app = Express();
  app.use('/webhooks/workos', createWebhookRouter());
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(() => server.close());

  const body = JSON.stringify({ id: 'evt_9', event: 'user.deleted', data: { id: 'user_hook' } });
  const timestamp = String(Date.now());
  const signature = sign({ timestampMs: timestamp, body, secret: SECRET });
  const headers = {
    'content-type': 'application/json',
    'workos-signature': `t=${timestamp},v1=${signature}`
  };

  const forged = await fetch(`${base}/webhooks/workos`, { method: 'POST', headers: { ...headers, 'workos-signature': `t=${timestamp},v1=AAAA` }, body });
  assert.equal(forged.status, 401);

  const ok = await fetch(`${base}/webhooks/workos`, { method: 'POST', headers, body });
  assert.equal(ok.status, 200);
  const row = await store.one('SELECT status FROM api_keys WHERE id = ?', ['key-hook']);
  assert.equal(row.status, 'suspended');
});

test('POST /v2/me/keys creates a key once and enforces the plan ceiling', async (t) => {
  const store = await freshStore(t);
  if (!store) return;
  const provisioned = await provisionOrgForWorkosUser({ workosUserId: 'user_keys', ipHash: 'ip5' });

  async function create(body) {
    const req = { auth: { kind: 'session', orgId: provisioned.orgId, plan: 'free' }, body };
    const res = fakeRes();
    let nextErr = null;
    await createKeyHandler(req, res, (err) => { nextErr = err; });
    return { res, nextErr };
  }

  const first = await create({ name: 'dash' });
  assert.equal(first.nextErr, null);
  assert.equal(first.res.statusCode, 201);
  assert.match(first.res.body.key, /^gpa_[a-z2-7]{10}_[a-z2-7]{32}$/);
  const stored = await store.one('SELECT hash FROM api_keys WHERE id = ?', [first.res.body.id]);
  assert.notEqual(stored.hash, first.res.body.key);
  assert.match(stored.hash, /^scrypt\$/);

  await create({ name: 'second' });
  const third = await create({ name: 'third' });
  assert.equal(third.res.statusCode, 409);
  assert.equal(third.res.body.code, 'KEY_CEILING');
});
