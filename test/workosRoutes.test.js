'use strict';

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import Express from 'express';

process.env.NODE_ENV = 'production';

const { dashboardPageHandler, createAuthRouter, createWebhookRouter, dashboardSession } =
  await import('../lib/workosRoutes.js');

const savedEnv = { ...process.env };

beforeEach(() => {
  for (const key of Object.keys(process.env)) {
    if (!(key in savedEnv)) delete process.env[key];
  }
  Object.assign(process.env, savedEnv);
  delete process.env.WORKOS_CLIENT_ID;
  delete process.env.WORKOS_API_KEY;
  delete process.env.WORKOS_WEBHOOK_SECRET;
  delete process.env.WORKOS_COOKIE_PASSWORD;
});

function fakeRes() {
  const headers = new Map();
  return {
    statusCode: 200,
    body: null,
    headers,
    setHeader(name, value) { headers.set(name.toLowerCase(), value); },
    getHeader(name) { return headers.get(name.toLowerCase()); },
    status(code) { this.statusCode = code; return this; },
    type() { return this; },
    json(payload) { this.body = payload; return this; },
    send(payload) { this.body = payload; return this; },
    redirect(url) { this.redirectTo = url; return this; },
    set(name, value) { headers.set(name.toLowerCase(), value); return this; }
  };
}

function fakeReq(overrides = {}) {
  const hdrs = {};
  return {
    headers: hdrs,
    query: {},
    protocol: 'https',
    get(name) { return hdrs[name.toLowerCase()]; },
    ...overrides
  };
}

test('dashboardPageHandler serves branded anonymous HTML with a hash-based CSP and no account surface', () => {
  const res = fakeRes();
  dashboardPageHandler(fakeReq(), res);
  const csp = res.getHeader('content-security-policy');
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /script-src 'sha256-/);
  assert.match(csp, /style-src 'sha256-/);
  assert.match(csp, /img-src 'self' data:/);
  assert.match(csp, /connect-src 'self'/);
  assert.match(csp, /base-uri 'none'/);
  assert.match(csp, /form-action 'self'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(res.body, /<!DOCTYPE html>/i);
  assert.match(res.body, /<title>Dashboard — PlayPulse<\/title>/);
  assert.match(res.body, /Play<span class="accent">Pulse<\/span>/);
  assert.match(res.body, /Pulse of apps/);
  assert.match(res.body, /rel="icon" href="data:image\/svg\+xml,/);
  assert.doesNotMatch(res.body, /id="createKey"/);
  assert.doesNotMatch(res.body, /id="usageRows"/);
  assert.doesNotMatch(res.body, /id="keyRows"/);
  assert.match(res.body, /Sign-in is not configured on this deployment\./);
  assert.match(res.body, /href="\/docs\/"/);
  assert.match(res.body, /href="\/api-docs"/);
  assert.doesNotMatch(res.body, /\/auth\/login/);
});

test('dashboardPageHandler anonymous state links to /auth/login when WorkOS is configured', () => {
  process.env.WORKOS_API_KEY = 'sk_test_123';
  process.env.WORKOS_CLIENT_ID = 'client_123';
  process.env.WORKOS_COOKIE_PASSWORD = 'x'.repeat(32);
  const res = fakeRes();
  dashboardPageHandler(fakeReq(), res);
  assert.match(res.body, /href="\/auth\/login"/);
  assert.doesNotMatch(res.body, /Sign-in is not configured/);
  assert.doesNotMatch(res.body, /id="createKey"/);
});

test('dashboardPageHandler renders the account shell only for a session identity', () => {
  const res = fakeRes();
  dashboardPageHandler(fakeReq({ auth: { kind: 'session', plan: 'free', planLimits: {} } }), res);
  const csp = res.getHeader('content-security-policy');
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /script-src 'sha256-/);
  assert.match(csp, /img-src 'self' data:/);
  assert.match(res.body, /<title>Dashboard — PlayPulse<\/title>/);
  assert.match(res.body, /Play<span class="accent">Pulse<\/span>/);
  assert.match(res.body, /Pulse of apps/);
  assert.match(res.body, /id="summary"/);
  assert.match(res.body, /id="createKey"/);
  assert.match(res.body, /id="usageRows"/);
  assert.match(res.body, /id="keyRows"/);
  assert.match(res.body, /href="\/auth\/logout"/);
  assert.match(res.body, /\/v2\/me\/credits/);
  assert.match(res.body, /\/v2\/me\/usage/);
  assert.match(res.body, /\/v2\/me\/keys/);
  assert.match(res.body, /id="accountBody" hidden/);
});

test('auth router serves the branded anonymous dashboard at /dashboard', async () => {
  const app = Express();
  app.use(createAuthRouter());
  let server;
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const res = await fetch(`${base}/dashboard`, { redirect: 'manual' });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-security-policy'), /default-src 'none'/);
    const body = await res.text();
    assert.match(body, /Pulse of apps/);
    assert.doesNotMatch(body, /id="createKey"/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('dashboardSession passes through anonymously when WorkOS is unconfigured', async () => {
  const mw = dashboardSession();
  const req = fakeReq();
  let nextArg = 'not-called';
  await mw(req, fakeRes(), (err) => { nextArg = err || null; });
  assert.equal(nextArg, null);
  assert.equal(req.auth, undefined);
});

test('auth router answers 503 WORKOS_NOT_CONFIGURED when unconfigured', async () => {
  const app = Express();
  app.use(createAuthRouter());
  let server;
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const res = await fetch(`${base}/auth/login`, { redirect: 'manual' });
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.equal(body.code, 'WORKOS_NOT_CONFIGURED');
    assert.equal(body.status, 503);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('webhook router answers 503 when no webhook secret is configured', async () => {
  const app = Express();
  app.use('/webhooks/workos', createWebhookRouter());
  let server;
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const res = await fetch(`${base}/webhooks/workos`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ event: 'user.deleted', data: { id: 'user_1' } })
    });
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.equal(body.code, 'WEBHOOKS_NOT_CONFIGURED');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
