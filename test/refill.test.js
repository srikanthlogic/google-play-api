'use strict';

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { getStore, resetStore } from '../lib/store/index.js';
import { createSchema, skipWithoutDb } from './helpers/db.js';
import { getBalance } from '../lib/ledger.js';
import { refillMonth, requestIdFor } from '../scripts/monthly-refill.mjs';

async function freshStore(t) {
  if (skipWithoutDb(t)) return undefined;
  const schema = await createSchema('refill');
  const saved = process.env.DATABASE_URL;
  process.env.DATABASE_URL = schema.url;
  delete process.env.GPLAY_STORE;
  resetStore();

  const store = getStore();
  await store.migrate();
  await store.exec('INSERT INTO orgs (id, name, plan) VALUES (?, ?, ?)', ['org_free', 'free-co', 'free']);
  await store.exec('INSERT INTO orgs (id, name, plan) VALUES (?, ?, ?)', ['org_pro', 'pro-co', 'pro']);

  t.after(async () => {
    await store.close();
    resetStore();
    if (saved === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = saved;
    await schema.drop();
  });
  return store;
}

test('refill grants each org its plan allowance once', async (t) => {
  const store = await freshStore(t);
  if (!store) return;

  const first = await refillMonth({ month: '2026-12' });
  assert.deepEqual(first.granted.map((g) => g.org).sort(), ['free-co', 'pro-co']);
  assert.equal(await getBalance('org_free'), 1000);
  assert.equal(await getBalance('org_pro'), 50000);
});

test('a second run in the same month grants nothing', async (t) => {
  const store = await freshStore(t);
  if (!store) return;

  await refillMonth({ month: '2026-12' });
  const second = await refillMonth({ month: '2026-12' });

  assert.deepEqual(second.granted, []);
  assert.equal(second.skipped.length, 2);
  assert.equal(await getBalance('org_free'), 1000, 'balance must not double');
});

test('the next month grants again, on top of the previous balance', async (t) => {
  const store = await freshStore(t);
  if (!store) return;

  await refillMonth({ month: '2026-11' });
  await refillMonth({ month: '2026-12' });

  assert.equal(await getBalance('org_free'), 2000);
});

test('ledger rows are tagged with the period so a run is auditable', async (t) => {
  const store = await freshStore(t);
  if (!store) return;

  await refillMonth({ month: '2026-12' });
  const row = await store.one('SELECT request_id, note FROM ledger WHERE request_id = ?', [
    requestIdFor('org_free', '2026-12')
  ]);

  assert.equal(row.request_id, 'monthly:org_free:2026-12');
  assert.match(row.note, /free plan allowance for 2026-12/);
});

test('dry-run reports what would be granted and writes nothing', async (t) => {
  const store = await freshStore(t);
  if (!store) return;

  const preview = await refillMonth({ month: '2026-12', dryRun: true });

  assert.equal(preview.granted.length, 2);
  assert.equal(preview.totalCredits, 51000);
  assert.equal(await getBalance('org_free'), 0);
});

test('a malformed month is rejected before any write', async (t) => {
  const store = await freshStore(t);
  if (!store) return;

  await assert.rejects(() => refillMonth({ month: '2026-13' }), /YYYY-MM/);
  assert.equal(await getBalance('org_free'), 0);
});
