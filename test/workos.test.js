'use strict';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

import Express from 'express';

import { verifyWebhookSignature, workosCookiePasswordIssue, workosConfigIssue } from '../lib/workos.js';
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
