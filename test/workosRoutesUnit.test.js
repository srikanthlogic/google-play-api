'use strict';

import { test, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import Express from 'express';

process.env.NODE_ENV = 'production';

// Session/provisioning branches for the WorkOS surface. Provisioning is mocked
// so signup-cap and failure paths are deterministic without a database.
const provisionState = {
  calls: [],
  error: null,
  result: { orgId: 'org_provisioned', plan: 'free', created: false }
};

mock.module('../lib/provision.js', {
  namedExports: {
    ProvisionCapError: class ProvisionCapError extends Error {
      constructor(ipHash, kind = 'network', domainHash = null) {
        super('signup provisioning cap exceeded');
        this.code = 'SIGNUP_CAP_EXCEEDED';
        this.status = 429;
        this.ipHash = ipHash;
        this.kind = kind;
        this.domainHash = domainHash;
      }
    },
    provisionOrgForWorkosUser: async (args) => {
      provisionState.calls.push(args);
      if (provisionState.error) throw provisionState.error;
      return provisionState.result;
    },
    suspendOrgKeysForWorkosUser: async () => {},
    removeWorkosMembership: async () => {}
  },
  defaultExport: async () => provisionState.result
});

mock.module('../lib/store/index.js', {
  namedExports: {
    storeEnabled: () => true,
    getStore: () => null
  },
  defaultExport: {}
});

mock.module('../lib/logger.js', {
  namedExports: {},
  defaultExport: { error: () => {}, info: () => {}, warn: () => {}, debug: () => {} }
});

const { createAuthRouter, dashboardSession } = await import('../lib/workosRoutes.js');
const { ProvisionCapError } = await import('../lib/provision.js');

function configureWorkos() {
  process.env.WORKOS_API_KEY = 'sk_test_unit_routes';
  process.env.WORKOS_CLIENT_ID = 'client_unit_routes';
  process.env.WORKOS_COOKIE_PASSWORD = 'x'.repeat(32);
  process.env.GPLAY_IP_SALT = 'test-salt';
  delete process.env.WORKOS_REDIRECT_URI;
}

function authClient({ authenticateResult, sessionAuth = null } = {}) {
  return {
    userManagement: {
      getAuthorizationUrl: () => 'https://auth.example/authorize',
      authenticateWithCode: async () => authenticateResult || {
        sealedSession: 'sealed-login',
        user: { id: 'user_login', email: 'login@example.com' },
        organizationId: 'org_login'
      },
      loadSealedSession: () => ({
        async authenticate() {
          return sessionAuth || {
            authenticated: true,
            user: { id: 'user_dash', email: 'dash@example.com' },
            organizationId: 'org_dash'
          };
        },
        async refresh() { return { authenticated: false }; },
        getLogoutUrl() { return 'https://auth.example/logout'; }
      })
    }
  };
}

async function withServer(configure, fn) {
  const app = Express();
  configure(app);
  app.use((err, req, res, _next) => {
    res.status(599).json({ forwarded: err.message });
  });
  let server;
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  try {
    return await fn(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

beforeEach(() => {
  configureWorkos();
  provisionState.calls = [];
  provisionState.error = null;
  provisionState.result = { orgId: 'org_provisioned', plan: 'free', created: false };
});

test('callback provisions the org and sends the cookie when storage is enabled', async () => {
  const client = authClient();
  await withServer((app) => app.use(createAuthRouter(client)), async (base) => {
    const res = await fetch(`${base}/auth/callback?code=code_one`, { redirect: 'manual' });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), '/dashboard');
    assert.equal(provisionState.calls.length, 1);
    assert.equal(provisionState.calls[0].workosUserId, 'user_login');
    assert.equal(provisionState.calls[0].workosOrgId, 'org_login');
    assert.equal(provisionState.calls[0].email, 'login@example.com');
    assert.ok(provisionState.calls[0].ipHash);
  });
});

test('callback renders the signup cap as HTML or problem+json based on Accept', async () => {
  provisionState.error = new ProvisionCapError('ip-hash');
  const client = authClient();
  await withServer((app) => app.use(createAuthRouter(client)), async (base) => {
    const browser = await fetch(`${base}/auth/callback?code=abc`, {
      redirect: 'manual',
      headers: { accept: 'text/html' }
    });
    assert.equal(browser.status, 429);
    assert.match(browser.headers.get('content-type') || '', /text\/html/);
    assert.ok(browser.headers.get('retry-after'));
    assert.match(await browser.text(), /Signup limit reached/);

    const api = await fetch(`${base}/auth/callback?code=abc`, {
      redirect: 'manual',
      headers: { accept: 'application/json' }
    });
    assert.equal(api.status, 429);
    assert.match(api.headers.get('content-type') || '', /application\/problem\+json/);
    const body = await api.json();
    assert.equal(body.code, 'SIGNUP_CAP_EXCEEDED');
  });
});

test('callback forwards unexpected provisioning failures to the error handler', async () => {
  provisionState.error = new Error('provision boom');
  const client = authClient();
  await withServer((app) => app.use(createAuthRouter(client)), async (base) => {
    const res = await fetch(`${base}/auth/callback?code=abc`, { redirect: 'manual' });
    assert.equal(res.status, 599);
    assert.deepEqual(await res.json(), { forwarded: 'provision boom' });
  });
});

test('dashboardSession resolves a cookie session into org auth', async () => {
  const middleware = dashboardSession(authClient());
  const headers = {};
  const req = {
    headers: { cookie: 'wos-session=sealed' },
    get(name) {
      if (name === 'cookie') return this.headers.cookie;
      return name === 'host' ? 'localhost' : undefined;
    },
    ip: '203.0.113.9'
  };
  const res = { set(name, value) { headers[name] = value; return this; } };
  await new Promise((resolve) => { middleware(req, res, resolve); });
  assert.equal(req.auth.kind, 'session');
  assert.equal(req.auth.orgId, 'org_provisioned');
  assert.equal(req.auth.plan, 'free');
  assert.equal(req.auth.workosUserId, 'user_dash');
  assert.equal(req.workosUser.email, 'dash@example.com');
  assert.equal(headers['X-RateLimit-Plan'], 'free');
});

test('dashboardSession maps a provisioning cap to 429 and forwards other errors', async () => {
  provisionState.error = new ProvisionCapError('ip-hash');
  const middleware = dashboardSession(authClient());
  const make = () => {
    const req = {
      headers: { cookie: 'wos-session=sealed' },
      get(name) {
        if (name === 'cookie') return this.headers.cookie;
        return name === 'host' ? 'localhost' : undefined;
      },
      ip: '203.0.113.9'
    };
    const res = {
      statusCode: 200,
      headers: {},
      body: undefined,
      set(name, value) { this.headers[name] = value; return this; },
      status(code) { this.statusCode = code; return this; },
      type(value) { this.headers['content-type'] = value; return this; },
      json(payload) { this.body = payload; return this; }
    };
    return { req, res };
  };

  const capped = make();
  let capNext = false;
  await middleware(capped.req, capped.res, () => { capNext = true; });
  assert.equal(capNext, false);
  assert.equal(capped.res.statusCode, 429);
  assert.equal(capped.res.body.code, 'SIGNUP_CAP_EXCEEDED');
  assert.ok(capped.res.headers['Retry-After']);

  provisionState.error = new Error('db down');
  const failed = make();
  let forwarded;
  await middleware(failed.req, failed.res, (err) => { forwarded = err; });
  assert.equal(forwarded.message, 'db down');
});
