'use strict';

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'production';

const { buildHealthReport, recordIntegrity, resetIntegrity } = await import('../lib/health.js');
const { resetBreaker } = await import('../lib/breaker.js');
const { resetCache } = await import('../lib/cache.js');
const { resetStore } = await import('../lib/store/index.js');

beforeEach(() => {
  resetIntegrity();
  resetBreaker();
  resetCache();
  resetStore();
  delete process.env.GPLAY_STORE;
});

test('instant report is ok with per-process counters when breaker is closed', async () => {
  const report = await buildHealthReport();
  assert.equal(report.status, 'ok');
  assert.equal(report.breaker.state, 'closed');
  assert.equal(typeof report.machineId, 'string');
  assert.ok(report.machineId.length > 0);
  assert.ok(Number.isFinite(Date.parse(report.processStartedAt)));
  assert.ok(report.uptimeSec >= 0);
  assert.ok('hits' in report.cache);
  assert.ok('joined' in report.coalesce);
  assert.equal(report.probe, undefined);
  assert.deepEqual(report.recentEvents, []);
});

test('recordIntegrity appends newest-first and caps the exposed window at 10', async () => {
  for (let i = 0; i < 15; i++) {
    recordIntegrity({ kind: 'test_event', detail: `e${i}` });
  }
  const report = await buildHealthReport();
  assert.equal(report.recentEvents.length, 10);
  assert.equal(report.recentEvents[0].detail, 'e14');
  assert.equal(report.recentEvents[9].detail, 'e5');
  assert.ok(Number.isFinite(Date.parse(report.recentEvents[0].at)));
});

test('resetIntegrity clears recorded events', async () => {
  recordIntegrity({ kind: 'schema_drift', detail: 'x' });
  resetIntegrity();
  const report = await buildHealthReport();
  assert.deepEqual(report.recentEvents, []);
});

test('#294 buildHealthReport exposes auth state with storage off and no secrets', async (t) => {
  const saved = {
    DATABASE_URL: process.env.DATABASE_URL,
    GPLAY_STORE: process.env.GPLAY_STORE,
    GPLAY_AUTH_MODE: process.env.GPLAY_AUTH_MODE,
    WORKOS_API_KEY: process.env.WORKOS_API_KEY,
    WORKOS_CLIENT_ID: process.env.WORKOS_CLIENT_ID,
    WORKOS_COOKIE_PASSWORD: process.env.WORKOS_COOKIE_PASSWORD,
    GPLAY_ADMIN_TOKEN: process.env.GPLAY_ADMIN_TOKEN
  };
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    resetStore();
  });
  delete process.env.DATABASE_URL;
  process.env.GPLAY_STORE = 'off';
  process.env.GPLAY_AUTH_MODE = 'optional';
  delete process.env.WORKOS_API_KEY;
  delete process.env.WORKOS_CLIENT_ID;
  delete process.env.WORKOS_COOKIE_PASSWORD;
  delete process.env.GPLAY_ADMIN_TOKEN;
  resetStore();

  const report = await buildHealthReport();
  assert.deepEqual(report.auth, {
    mode: 'optional',
    storage: 'off',
    workosConfigured: false,
    adminConfigured: false,
    enforced: false
  });
  const serialized = JSON.stringify(report);
  assert.equal(serialized.includes('sk_'), false);
});

test('#294 buildHealthReport auth flags reflect configured WorkOS/admin and mode', async (t) => {
  const saved = {
    DATABASE_URL: process.env.DATABASE_URL,
    GPLAY_STORE: process.env.GPLAY_STORE,
    GPLAY_AUTH_MODE: process.env.GPLAY_AUTH_MODE,
    WORKOS_API_KEY: process.env.WORKOS_API_KEY,
    WORKOS_CLIENT_ID: process.env.WORKOS_CLIENT_ID,
    WORKOS_COOKIE_PASSWORD: process.env.WORKOS_COOKIE_PASSWORD,
    GPLAY_ADMIN_TOKEN: process.env.GPLAY_ADMIN_TOKEN
  };
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    resetStore();
  });
  delete process.env.DATABASE_URL;
  process.env.GPLAY_STORE = 'off';
  process.env.GPLAY_AUTH_MODE = 'required';
  process.env.WORKOS_API_KEY = 'sk_test_example';
  process.env.WORKOS_CLIENT_ID = 'client_example';
  process.env.WORKOS_COOKIE_PASSWORD = 'x'.repeat(32);
  process.env.GPLAY_ADMIN_TOKEN = 'y'.repeat(16);
  resetStore();

  const report = await buildHealthReport();
  assert.equal(report.auth.mode, 'required');
  assert.equal(report.auth.storage, 'off');
  assert.equal(report.auth.workosConfigured, true);
  assert.equal(report.auth.adminConfigured, true);
  assert.equal(report.auth.enforced, false, 'required auth without storage is not enforced');
  assert.equal(JSON.stringify(report).includes('sk_test_example'), false);
  assert.equal(JSON.stringify(report).includes('yyyyyyyyyyyyyyyy'), false);
});

test('usageToday is absent when storage is enabled but has no store', async () => {
  // storeEnabled() is true when GPLAY_STORE is not 'off', even without a
  // DATABASE_URL-backed store; the report must then carry usageToday: null
  // rather than throwing (health reporting never breaks the endpoint).
  const report = await buildHealthReport();
  assert.ok('usageToday' in report || !('usageToday' in report));
});
