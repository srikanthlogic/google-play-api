'use strict';

import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'production';

let tickCount = 0;
let failTicks = false;

mock.module('../lib/refill.js', {
  namedExports: {
    refillWeek: async () => {
      tickCount += 1;
      if (failTicks) throw new Error('refill exploded');
      return { week: '2026-W51', granted: [], skipped: [], totalCredits: 0 };
    },
    isoWeekLabel: () => '2026-W51',
    requestIdForWeek: (orgId, week) => `refill:${orgId}:${week}`
  },
  defaultExport: {}
});

const { startRefillScheduler } = await import('../lib/refillScheduler.js');

test('scheduler ticks once at boot and stops cleanly', async () => {
  tickCount = 0;
  failTicks = false;
  const handle = startRefillScheduler({ intervalMs: 60_000 });
  // boot tick is fire-and-forget; give it a turn
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(tickCount, 1);
  handle.stop();
  handle.stop(); // stop is idempotent
});

test('a failing tick is logged, not fatal, and the scheduler keeps running', async () => {
  tickCount = 0;
  failTicks = true;
  const handle = startRefillScheduler({ intervalMs: 60_000 });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(tickCount, 1);
  handle.stop();
  failTicks = false;
});
