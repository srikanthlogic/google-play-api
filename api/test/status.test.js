'use strict';

import { test, before, beforeEach, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import Express from 'express';

process.env.NODE_ENV = 'production';

// A probe failure is exactly "upstream scraper is down" for the status page.
let probeImpl = async () => ({ appId: 'com.google.android.gm' });
mock.module('@mradex77/google-play-scraper', {
  namedExports: {},
  defaultExport: { app: (opts) => probeImpl(opts) }
});

const { buildStatusView, renderStatusPage, getStatusView, resetStatusCache, statusJsonHandler, statusPageHandler } =
  await import('../lib/status.js');
const { resetBreaker, recordFailure, breakerConfig } = await import('../lib/breaker.js');
const { resetStore } = await import('../lib/store/index.js');

beforeEach(() => {
  resetStatusCache();
  resetBreaker();
  probeImpl = async () => ({ appId: 'com.google.android.gm' });
});

// ─── Pure view mapping ───────────────────────────────────────────────────────

test('#153: a healthy report renders every component operational with 200', () => {
  const view = buildStatusView({ status: 'ok', breaker: { state: 'closed' }, probe: { ok: true } }, {
    now: new Date('2026-12-14T00:00:00.000Z')
  });
  assert.equal(view.status, 'ok');
  assert.equal(view.checkedAt, '2026-12-14T00:00:00.000Z');
  assert.deepEqual(view.components.map((c) => c.status), ['operational', 'operational']);
  assert.deepEqual(view.incidents, []);
});

test('#153: an injected upstream failure degrades the status and marks the scraper outage', () => {
  const view = buildStatusView({ status: 'degraded', breaker: { state: 'closed' }, probe: { ok: false } });
  assert.equal(view.status, 'degraded');
  const scraper = view.components.find((c) => c.name === 'Upstream scraper');
  assert.equal(scraper.status, 'outage');
});

test('#153: an open breaker degrades the page even when a probe succeeds', () => {
  const view = buildStatusView({ status: 'ok', breaker: { state: 'open' }, probe: { ok: true } });
  assert.equal(view.status, 'degraded');
  assert.equal(view.components.find((c) => c.name === 'Upstream scraper').status, 'degraded');
});

test('#153: storage appears only when the report carries it, and null is degraded', () => {
  const noStore = buildStatusView({ status: 'ok', breaker: { state: 'closed' }, probe: { ok: true } });
  assert.equal(noStore.components.some((c) => c.name === 'Storage'), false);

  const brokenStore = buildStatusView({ status: 'ok', breaker: { state: 'closed' }, probe: { ok: true }, usageToday: null });
  assert.equal(brokenStore.components.find((c) => c.name === 'Storage').status, 'degraded');

  const goodStore = buildStatusView({ status: 'ok', breaker: { state: 'closed' }, probe: { ok: true }, usageToday: { calls: 1 } });
  assert.equal(goodStore.components.find((c) => c.name === 'Storage').status, 'operational');
});

test('#294 storage-off and unenforced auth surface in the view and degrade it', () => {
  const view = buildStatusView({
    status: 'ok',
    breaker: { state: 'closed' },
    probe: { ok: true },
    auth: {
      mode: 'optional',
      storage: 'off',
      workosConfigured: false,
      adminConfigured: false,
      enforced: false
    }
  });
  assert.equal(view.status, 'degraded');
  assert.deepEqual(view.auth, {
    mode: 'optional',
    storage: 'off',
    workosConfigured: false,
    adminConfigured: false
  });
  assert.equal(view.components.find((c) => c.name === 'Storage').status, 'degraded');
  assert.equal(view.components.find((c) => c.name === 'Auth').status, 'degraded');
});

test('#294 enforced auth with storage is operational in the public view', () => {
  const view = buildStatusView({
    status: 'ok',
    breaker: { state: 'closed' },
    probe: { ok: true },
    usageToday: { calls: 2, credits: 2 },
    auth: {
      mode: 'required',
      storage: 'postgres',
      workosConfigured: true,
      adminConfigured: true,
      enforced: true
    }
  });
  assert.equal(view.status, 'ok');
  assert.equal(view.auth.mode, 'required');
  assert.equal(view.auth.storage, 'postgres');
  assert.equal(view.auth.workosConfigured, true);
  assert.equal(view.auth.adminConfigured, true);
  assert.equal(view.components.find((c) => c.name === 'Storage').status, 'operational');
  assert.equal(view.components.find((c) => c.name === 'Auth').status, 'operational');
  assert.equal('enforced' in view.auth, false);
});

test('#153: incident notes render and are HTML-escaped', () => {
  const view = buildStatusView({ status: 'ok', breaker: { state: 'closed' }, probe: { ok: true } }, {
    incident: 'Elevated 504s <script>'
  });
  assert.deepEqual(view.incidents, [{ title: 'Elevated 504s <script>', status: 'investigating' }]);
  const html = renderStatusPage(view);
  assert.match(html, /Elevated 504s &lt;script&gt;/);
  assert.equal(html.includes('<script>'), false);
});

test('#153: the page names the machine-readable twin and refreshes', () => {
  const html = renderStatusPage(buildStatusView({ status: 'ok', breaker: { state: 'closed' }, probe: { ok: true } }));
  assert.match(html, /\/status\.json/);
  assert.match(html, /http-equiv="refresh" content="30"/);
  assert.match(html, /All systems operational/);
});

// ─── Handler + probe wiring ─────────────────────────────────────────────────

const app = Express();
app.get('/status', statusPageHandler);
app.get('/status.json', statusJsonHandler);
app.use((err, req, res, _next) => res.status(500).json({ error: err.message }));

let server;
let base;
before(async () => {
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => new Promise((resolve) => server.close(resolve)));

test('#153/#294: GET /status.json reports the probe plus storage-off auth state', async () => {
  // CI sets DATABASE_URL and GPLAY_AUTH_MODE=off for the server suites; this
  // case explicitly asserts the storage-off/optional default, so pin it here
  // rather than depending on the ambient environment.
  const saved = {
    GPLAY_STORE: process.env.GPLAY_STORE,
    DATABASE_URL: process.env.DATABASE_URL,
    GPLAY_AUTH_MODE: process.env.GPLAY_AUTH_MODE
  };
  process.env.GPLAY_STORE = 'off';
  delete process.env.DATABASE_URL;
  delete process.env.GPLAY_AUTH_MODE;
  resetStore();
  resetStatusCache();
  try {
    const res = await fetch(base + '/status.json');
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(body.probe, { ok: true });
    assert.equal(body.auth.storage, 'off');
    assert.equal(body.auth.mode, 'optional');
    assert.equal(body.components.find((c) => c.name === 'Upstream scraper').status, 'operational');
    assert.equal(body.components.find((c) => c.name === 'Storage').status, 'degraded');
    assert.equal(body.components.find((c) => c.name === 'Auth').status, 'degraded');
    assert.equal(body.status, 'degraded');
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    resetStore();
    resetStatusCache();
  }
});

test('#153: GET /status reflects an injected upstream failure with a 503', async () => {
  probeImpl = async () => { throw new Error('upstream unavailable'); };
  resetStatusCache();
  const res = await fetch(base + '/status');
  assert.equal(res.status, 503);
  assert.match(res.headers.get('content-type'), /text\/html/);
  const html = await res.text();
  assert.match(html, /Degraded performance/);
  assert.match(html, /outage/);
});

test('#153: a forced-open breaker degrades the JSON view even if the probe is fine', async () => {
  for (let i = 0; i < breakerConfig.failureThreshold; i += 1) {
    recordFailure(Object.assign(new Error('503'), { statusCode: 503 }));
  }
  resetStatusCache();
  const res = await fetch(base + '/status.json');
  const body = await res.json();
  assert.equal(body.status, 'degraded');
  const scraper = body.components.find((c) => c.name === 'Upstream scraper');
  assert.equal(scraper.status, 'degraded');
  resetBreaker();
});

test('#153: the probe is memoised so the status page cannot hammer upstream', async () => {
  let calls = 0;
  probeImpl = async () => { calls += 1; return { appId: 'x' }; };
  resetStatusCache();
  await getStatusView();
  await getStatusView();
  assert.equal(calls, 1);
  await getStatusView({ force: true });
  assert.equal(calls, 2);
});
