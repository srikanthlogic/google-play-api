'use strict';

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import Express from 'express';

process.env.NODE_ENV = 'production';

const SECRET = 'whsec_test-routes-secret-0123456789';

const {
  dashboardPageHandler,
  createAuthRouter,
  createWebhookRouter,
  dashboardSession,
  signupCapBody,
  signupCapPage,
  renderFallbackPage,
  secondsUntilUtcMidnight
} = await import('../lib/workosRoutes.js');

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
  assert.doesNotMatch(res.body, /id="topupForm"/);
  assert.doesNotMatch(res.body, /id="invoiceRows"/);
  assert.doesNotMatch(res.body, /id="topupNotice"/);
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
  assert.doesNotMatch(res.body, /id="topupForm"/);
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
  assert.match(res.body, /id="topupForm"/);
  assert.match(res.body, /id="topupCredits" type="number" min="1" step="1" value="5000"/);
  assert.match(res.body, /id="invoiceRows"/);
  assert.match(res.body, /id="topupNotice"/);
  assert.match(res.body, /id="topupResult"/);
  assert.match(res.body, /Create invoice/);
  assert.match(res.body, /\/v2\/me\/topup/);
  assert.match(res.body, /\/v2\/me\/invoices/);
  assert.match(res.body, /navigator\.clipboard\.writeText/);
  assert.match(res.body, /\/docs\/billing\.html/);
  assert.match(res.body, /memo type 1/);
  assert.match(res.body, /TOPUPS_NOT_CONFIGURED/);
  assert.doesNotMatch(res.body, /Paid top-ups are not available yet/);
  assert.doesNotMatch(res.body, /onclick=/i);
});

function signedInBody() {
  const res = fakeRes();
  dashboardPageHandler(fakeReq({ auth: { kind: 'session', plan: 'free', planLimits: {} } }), res);
  return res;
}

// First run (0.0.4): a signed-in org that has not been charged yet gets the key
// action, a copy-paste call, and honest empty states.
test('dashboard first-run panel ships the key action, a copy-paste REST call and a GraphQL tab', () => {
  const body = signedInBody().body;

  assert.match(body, /<section class="card first-run" id="firstRun" hidden>/);
  assert.match(body, /id="firstRunKeyLink" href="#apiKeys"/);
  assert.match(body, /<section class="card" id="apiKeys">/);
  // The reveal-once block stays the one that already shipped: no second key form.
  assert.match(body, /id="newKeyWrap" class="secret-wrap" hidden/);
  assert.equal((body.match(/id="createKey"/g) || []).length, 1, 'exactly one create-key form');

  assert.match(body, /id="firstRunTabRest"[^>]*aria-selected="true"[^>]*aria-controls="firstRunPanelRest"/);
  assert.match(body, /id="firstRunTabGraphql"[^>]*aria-selected="false"[^>]*aria-controls="firstRunPanelGraphql"/);
  assert.match(body, /id="firstRunPanelRest" role="tabpanel"/);
  assert.match(body, /id="firstRunPanelGraphql" role="tabpanel"[^>]*hidden/);
  assert.match(body, /role="tablist"/);

  // The REST example must target the current /v2 base path with a localized app.
  assert.match(body, /\/v2\/apps\/com\.instagram\.android\?country=US&amp;lang=en/);
  assert.doesNotMatch(body, /\/api\/apps\/com\.instagram\.android/, 'never advertise the deprecated v1 path');
  assert.match(body, /Authorization: Bearer gpa_yourprefix_yoursecret/);
  assert.match(body, /gpa_yourprefix_yoursecret<\/code> is a placeholder, not a key/);

  // GraphQL variant, same app, in its own tab panel.
  assert.match(body, /\/v2\/graphql/);
  assert.match(body, /app\(appId: \\"com\.instagram\.android\\", country: \\"US\\", lang: \\"en\\"\) \{ title score \}/);

  // A placeholder is not a key: the real secret shape (gpa_<10 base32>_<32 base32>)
  // must never appear in the page.
  assert.doesNotMatch(body, /\bgpa_[a-z2-7]{10}_[a-z2-7]{32}\b/);

  // The copy-paste host is filled from the deployment the page is served from.
  assert.match(body, /<span data-origin>/);
  assert.match(body, /window\.location\.origin/);

  // Docs links for pricing and errors.
  assert.match(body, /href="\/docs\/pricing\.html"/);
  assert.match(body, /href="\/docs\/errors\.html"/);
  assert.match(body, /href="\/docs\/graphql\.html"/);
  assert.match(body, /href="\/docs\/auth\.html"/);
});

test('dashboard shows the credit-header explainer once, and honest empty states with no fake rows', () => {
  const body = signedInBody().body;

  assert.match(body, /id="creditsHeaderNote" class="callout" role="status" hidden/);
  assert.match(body, /X-Credits-Charged/);
  assert.match(body, /id="creditsHeaderNoteDismiss"/);
  assert.match(body, /GET \/v2\/me\/credits/);
  assert.match(body, /showCreditsNote\(calls\)/);

  assert.match(body, /id="usageEmpty" class="empty-state muted" hidden>No requests yet/);
  assert.match(body, /id="invoiceEmpty" class="empty-state muted" hidden>No invoices yet — top up when you need more/);
  assert.match(body, /id="usageTable"/);

  // Honest empty states: every table body ships empty and rows only ever come
  // from the API, so no static row can be mistaken for real usage or billing.
  assert.match(body, /<tbody id="usageRows"><\/tbody>/);
  assert.match(body, /<tbody id="invoiceRows"><\/tbody>/);
  assert.match(body, /<tbody id="keyRows"><\/tbody>/);
  assert.doesNotMatch(body, /<td>/, 'no static table cell may ship in the dashboard markup');
});

// Anonymous visitors must not see a first-run panel, a key action or any key
// material — the signed-out page keeps its branded CTA and nothing else.
test('anonymous dashboard exposes no first-run surface and no key placeholder', () => {
  process.env.WORKOS_API_KEY = 'sk_test_123';
  process.env.WORKOS_CLIENT_ID = 'client_123';
  process.env.WORKOS_COOKIE_PASSWORD = 'x'.repeat(32);
  const res = fakeRes();
  dashboardPageHandler(fakeReq(), res);

  for (const id of [
    'firstRun',
    'firstRunKeyLink',
    'firstRunTabRest',
    'firstRunTabGraphql',
    'firstRunPanelRest',
    'firstRunPanelGraphql',
    'firstRunCurl',
    'firstRunGraphql',
    'creditsHeaderNote',
    'usageEmpty',
    'usageTable',
    'invoiceEmpty'
  ]) {
    assert.doesNotMatch(res.body, new RegExp(`id="${id}"`), `anonymous HTML must not contain id="${id}"`);
  }
  assert.doesNotMatch(res.body, /gpa_/, 'anonymous HTML must not carry key material or a key placeholder');
  assert.doesNotMatch(res.body, /data-origin/);
  assert.doesNotMatch(res.body, /\/v2\/apps\//);
  assert.match(res.body, /<a class="btn btn-primary" href="\/auth\/login">Sign in<\/a>/);
  assert.match(res.body, /Pulse of apps/);
});

test('dashboard CSP hashes the inline script and stylesheet it actually serves', () => {
  const res = signedInBody();
  const csp = res.getHeader('content-security-policy');
  const scripts = [...res.body.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]);
  const styles = [...res.body.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((match) => match[1]);
  assert.equal(scripts.length, 1, 'the dashboard ships exactly one inline script block');
  assert.equal(styles.length, 1, 'the dashboard ships exactly one inline stylesheet');

  const hash = (code) => `'sha256-${crypto.createHash('sha256').update(code).digest('base64')}'`;
  assert.ok(csp.includes(hash(scripts[0])), 'script-src must carry the hash of the served script');
  assert.ok(csp.includes(hash(styles[0])), 'style-src must carry the hash of the served stylesheet');
  assert.doesNotMatch(csp, /unsafe-inline/);
  assert.doesNotMatch(csp, /unsafe-eval/);
});

test('dashboard templates add no inline event handlers, javascript: URLs or inline styles', () => {
  process.env.WORKOS_API_KEY = 'sk_test_123';
  process.env.WORKOS_CLIENT_ID = 'client_123';
  process.env.WORKOS_COOKIE_PASSWORD = 'x'.repeat(32);
  const signedOut = fakeRes();
  dashboardPageHandler(fakeReq(), signedOut);
  const signedIn = signedInBody();

  for (const [label, body] of [['anonymous', signedOut.body], ['signed-in', signedIn.body]]) {
    assert.doesNotMatch(body, /\son[a-z]+\s*=/i, `${label} page must not use inline event handlers`);
    assert.doesNotMatch(body, /javascript:/i, `${label} page must not use javascript: URLs`);
    assert.doesNotMatch(body, /\sstyle="/i, `${label} page must not use inline style attributes`);
  }
  assert.match(signedIn.body, /addEventListener\('click'/, 'first-run tabs are wired with addEventListener');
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

test('auth router serves a branded HTML 503 fallback to browsers at /auth/login', async () => {
  const app = Express();
  app.use(createAuthRouter());
  let server;
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const res = await fetch(`${base}/auth/login`, {
      redirect: 'manual',
      headers: { accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' }
    });
    assert.equal(res.status, 503);
    assert.match(res.headers.get('content-type'), /^text\/html; charset=utf-8/);
    assert.match(res.headers.get('content-security-policy'), /default-src 'none'/);
    const body = await res.text();
    assert.match(body, /<title>Sign-in unavailable — PlayPulse<\/title>/);
    assert.match(body, /Play<span class="accent">Pulse<\/span>/);
    assert.match(body, /Pulse of apps/);
    assert.match(body, /rel="icon" href="data:image\/svg\+xml,/);
    assert.match(body, /href="\/docs\/css\/style\.css"/);
    assert.match(body, /Sign-in is not configured on this deployment/);
    assert.match(body, /WorkOS AuthKit is not set up on this deployment/);
    assert.match(body, /100 credits per day/);
    assert.match(body, /href="\/docs\/"/);
    assert.match(body, /href="\/docs\/developers\.html"/);
    assert.match(body, /href="\/docs\/auth\.html"/);
    assert.match(body, /href="\/api-docs"/);
    assert.match(body, /https:\/\/github\.com\/srikanthlogic\/PlayPulse\/issues/);
    assert.doesNotMatch(body, /"code":\s*"WORKOS_NOT_CONFIGURED"/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('auth router keeps problem+json for non-HTML clients at /auth/callback', async () => {
  const app = Express();
  app.use(createAuthRouter());
  let server;
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const res = await fetch(`${base}/auth/callback`, { redirect: 'manual' });
    assert.equal(res.status, 503);
    assert.match(res.headers.get('content-type'), /application\/problem\+json/);
    const body = await res.json();
    assert.equal(body.code, 'WORKOS_NOT_CONFIGURED');
    assert.equal(body.status, 503);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('auth router serves a branded HTML 503 fallback to browsers at /auth/callback', async () => {
  const app = Express();
  app.use(createAuthRouter());
  let server;
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const res = await fetch(`${base}/auth/callback?code=abc`, {
      redirect: 'manual',
      headers: { accept: 'text/html' }
    });
    assert.equal(res.status, 503);
    assert.match(res.headers.get('content-type'), /^text\/html; charset=utf-8/);
    const body = await res.text();
    assert.match(body, /Sign-in is not configured on this deployment/);
    assert.match(body, /Pulse of apps/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('signupCapBody exposes recovery links and the shared-network explanation', () => {
  const body = signupCapBody();
  assert.equal(body.status, 429);
  assert.equal(body.code, 'SIGNUP_CAP_EXCEEDED');
  assert.equal(body.title, 'Signup limit reached');
  assert.equal(body.type, 'about:blank#SIGNUP_CAP_EXCEEDED');
  assert.match(body.detail, /Shared networks and corporate IPs/);
  assert.match(body.detail, /open a support issue at https:\/\/github\.com\/srikanthlogic\/PlayPulse\/issues/);
  assert.deepEqual(body.links, {
    support: 'https://github.com/srikanthlogic/PlayPulse/issues',
    dashboard: '/dashboard',
    pricing: '/docs/pricing.html',
    docs: '/docs/auth.html'
  });
});

test('signupCapPage renders the branded recoverable 429 page', () => {
  const html = signupCapPage();
  assert.match(html, /<title>Signup limit reached — PlayPulse<\/title>/);
  assert.match(html, /HTTP 429/);
  assert.match(html, /Signup limit reached for this network today/);
  assert.match(html, /Play<span class="accent">Pulse<\/span>/);
  assert.match(html, /Pulse of apps/);
  assert.match(html, /href="\/docs\/css\/style\.css"/);
  assert.match(html, /Shared networks and corporate IPs/);
  assert.match(html, /href="https:\/\/github\.com\/srikanthlogic\/PlayPulse\/issues"/);
  assert.match(html, /href="\/docs\/auth\.html"/);
  assert.doesNotMatch(html, /"code":\s*"SIGNUP_CAP_EXCEEDED"/);
});

test('renderFallbackPage escapes dynamic fields', () => {
  const html = renderFallbackPage({
    title: '<script>x</script>',
    status: '503',
    heading: 'Heading & more',
    messageHtml: '<p>body</p>',
    actionsHtml: '<a href="/docs/">Docs</a>'
  });
  assert.doesNotMatch(html, /<script>x<\/script>/);
  assert.match(html, /&lt;script&gt;x&lt;\/script&gt;/);
  assert.match(html, /Heading &amp; more/);
  assert.match(html, /<p>body<\/p>/);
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

test('secondsUntilUtcMidnight rounds up and never returns zero', () => {
  assert.equal(secondsUntilUtcMidnight(new Date('2026-12-15T00:00:00.000Z')), 86400);
  assert.equal(secondsUntilUtcMidnight(new Date('2026-12-15T23:59:59.500Z')), 1);
  assert.equal(secondsUntilUtcMidnight(new Date('2026-12-15T23:59:59.999Z')), 1);
});

function configureWorkos() {
  process.env.WORKOS_API_KEY = 'sk_test_route';
  process.env.WORKOS_CLIENT_ID = 'client_route';
  process.env.WORKOS_COOKIE_PASSWORD = 'x'.repeat(32);
  process.env.GPLAY_STORE = 'off';
}

async function withAuthServer(client, fn) {
  const app = Express();
  app.use(createAuthRouter(client));
  let server;
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  try {
    return await fn(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function fakeAuthClient(overrides = {}) {
  return {
    userManagement: {
      getAuthorizationUrl: () => 'https://auth.example/authorize?provider=authkit',
      authenticateWithCode: async () => ({
        sealedSession: 'sealed-login',
        user: { id: 'user_login', email: 'login@example.com' },
        organizationId: 'org_login'
      }),
      loadSealedSession: () => ({
        async authenticate() { return { authenticated: false }; },
        async refresh() { return { authenticated: false }; },
        getLogoutUrl({ returnTo }) { return `https://auth.example/logout?return_to=${encodeURIComponent(returnTo)}`; }
      }),
      ...overrides
    }
  };
}

test('/auth/login redirects configured clients to the WorkOS authorization URL', async () => {
  configureWorkos();
  let captured;
  const client = fakeAuthClient({
    getAuthorizationUrl(opts) {
      captured = opts;
      return 'https://auth.example/authorize?provider=authkit';
    }
  });
  await withAuthServer(client, async (base) => {
    const res = await fetch(`${base}/auth/login`, { redirect: 'manual' });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), 'https://auth.example/authorize?provider=authkit');
    assert.equal(captured.provider, 'authkit');
    assert.equal(captured.clientId, 'client_route');
    assert.equal(captured.redirectUri, `${base}/auth/callback`);
  });
});

test('/auth/login honours WORKOS_REDIRECT_URI when configured', async () => {
  configureWorkos();
  process.env.WORKOS_REDIRECT_URI = 'https://playpulse.example/auth/callback';
  let captured;
  const client = fakeAuthClient({
    getAuthorizationUrl(opts) { captured = opts; return 'https://auth.example/authorize'; }
  });
  await withAuthServer(client, async (base) => {
    const res = await fetch(`${base}/auth/login`, { redirect: 'manual' });
    assert.equal(res.status, 302);
    assert.equal(captured.redirectUri, 'https://playpulse.example/auth/callback');
  });
});

test('/auth/callback requires a code, reports missing sessions, and completes login', async () => {
  configureWorkos();
  let authArgs = null;
  const client = fakeAuthClient({
    authenticateWithCode: async (args) => {
      authArgs = args;
      return {
        sealedSession: 'sealed-login',
        user: { id: 'user_login', email: 'login@example.com' },
        organizationId: 'org_login'
      };
    }
  });
  await withAuthServer(client, async (base) => {
    const missingCode = await fetch(`${base}/auth/callback`, { redirect: 'manual' });
    assert.equal(missingCode.status, 400);
    assert.equal((await missingCode.json()).code, 'VALIDATION_ERROR');

    const ok = await fetch(`${base}/auth/callback?code=abc123`, { redirect: 'manual' });
    assert.equal(ok.status, 302);
    assert.equal(ok.headers.get('location'), '/dashboard');
    assert.match(ok.headers.get('set-cookie'), /wos-session=sealed-login/);
    assert.equal(authArgs.code, 'abc123');
    assert.equal(authArgs.clientId, 'client_route');
    assert.equal(authArgs.session.cookiePassword, 'x'.repeat(32));
  });

  const missingSession = fakeAuthClient({
    authenticateWithCode: async () => ({ user: { id: 'user_no_session' } })
  });
  await withAuthServer(missingSession, async (base) => {
    const res = await fetch(`${base}/auth/callback?code=abc123`, { redirect: 'manual' });
    assert.equal(res.status, 502);
    const body = await res.json();
    assert.equal(body.code, 'IDENTITY_PROVIDER_ERROR');
  });
});

test('/auth/logout clears the cookie and redirects through WorkOS when a session exists', async () => {
  configureWorkos();
  let logoutReturnTo = null;
  const client = fakeAuthClient({
    loadSealedSession: () => ({
      async authenticate() {
        return {
          authenticated: true,
          user: { id: 'user_logout' },
          organizationId: null
        };
      },
      async refresh() { return { authenticated: false }; },
      getLogoutUrl({ returnTo }) {
        logoutReturnTo = returnTo;
        return 'https://auth.example/logout';
      }
    })
  });
  await withAuthServer(client, async (base) => {
    const res = await fetch(`${base}/auth/logout`, {
      redirect: 'manual',
      headers: { cookie: 'wos-session=sealed' }
    });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), 'https://auth.example/logout');
    assert.match(res.headers.get('set-cookie'), /wos-session=;.*Max-Age=0/);
    assert.equal(logoutReturnTo, `${base}/`);

    const noSession = await fetch(`${base}/auth/logout`, { redirect: 'manual' });
    assert.equal(noSession.status, 302);
    assert.equal(noSession.headers.get('location'), '/');
  });
});

test('/auth/logout falls back to local redirect when session loading throws', async () => {
  configureWorkos();
  const client = fakeAuthClient({
    loadSealedSession: () => ({
      async authenticate() { throw new Error('cookie corrupt'); },
      async refresh() { return { authenticated: false }; },
      getLogoutUrl() { return 'https://auth.example/logout'; }
    })
  });
  await withAuthServer(client, async (base) => {
    const res = await fetch(`${base}/auth/logout`, {
      redirect: 'manual',
      headers: { cookie: 'wos-session=sealed' }
    });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), '/');
  });
});

test('webhook router rejects non-JSON bodies even with a valid signature', async () => {
  process.env.WORKOS_WEBHOOK_SECRET = SECRET;
  const app = Express();
  app.use('/webhooks/workos', createWebhookRouter());
  let server;
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const body = '{not json';
    const timestamp = String(Date.now());
    const sig = crypto.createHmac('sha256', SECRET).update(`${timestamp}.${body}`).digest('hex');
    const res = await fetch(`${base}/webhooks/workos`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'workos-signature': `t=${timestamp},v1=${sig}`
      },
      body
    });
    assert.equal(res.status, 400);
    const parsed = await res.json();
    assert.equal(parsed.code, 'VALIDATION_ERROR');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('webhook router accepts membership deletion events with no stored member', async () => {
  process.env.WORKOS_WEBHOOK_SECRET = SECRET;
  process.env.GPLAY_STORE = 'off';
  const app = Express();
  app.use('/webhooks/workos', createWebhookRouter());
  let server;
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const body = JSON.stringify({
      event: 'organization_membership.deleted',
      data: { user_id: 'user_member' }
    });
    const timestamp = String(Date.now());
    const sig = crypto.createHmac('sha256', SECRET).update(`${timestamp}.${body}`).digest('hex');
    const res = await fetch(`${base}/webhooks/workos`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'workos-signature': `t=${timestamp},v1=${sig}`
      },
      body
    });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { received: true });

    const body2 = JSON.stringify({
      event: 'organization_membership.deleted',
      data: { user: { id: 'user_member_2' } }
    });
    const timestamp2 = String(Date.now());
    const sig2 = crypto.createHmac('sha256', SECRET).update(`${timestamp2}.${body2}`).digest('hex');
    const res2 = await fetch(`${base}/webhooks/workos`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'workos-signature': `t=${timestamp2},v1=${sig2}`
      },
      body: body2
    });
    assert.equal(res2.status, 200);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
