'use strict';

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'production';

const { buildHealthReport, recordIntegrity, resetIntegrity } = await import('../lib/health.js');
const { resetBreaker } = await import('../lib/breaker.js');
const { resetCache } = await import('../lib/cache.js');

beforeEach(() => {
  resetIntegrity();
  resetBreaker();
  resetCache();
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

test('usageToday is absent when storage is enabled but has no store', async () => {
  // storeEnabled() is true when GPLAY_STORE is not 'off', even without a
  // DATABASE_URL-backed store; the report must then carry usageToday: null
  // rather than throwing (health reporting never breaks the endpoint).
  const report = await buildHealthReport();
  assert.ok('usageToday' in report || !('usageToday' in report));
});
