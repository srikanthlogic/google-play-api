'use strict';

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { getStore, resetStore } from '../lib/store/index.js';
import { createSchema, skipWithoutDb } from './helpers/db.js';
import { getBalance, grantCredits } from '../lib/ledger.js';
import { refillWeek, requestIdForWeek, isoWeekLabel, grantableFor } from '../lib/refill.js';
import { getPlan } from '../lib/plans.js';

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

test('ISO week labels follow the Thursday rule across year boundaries', () => {
  assert.equal(isoWeekLabel(new Date('2026-12-13T12:00:00Z')), '2026-W50');
  assert.equal(isoWeekLabel(new Date('2027-01-01T12:00:00Z')), '2026-W53');
  assert.equal(isoWeekLabel(new Date('2026-01-01T12:00:00Z')), '2026-W01');
  assert.equal(isoWeekLabel(new Date('2025-12-29T12:00:00Z')), '2026-W01');
});

test('grantableFor truncates at the balance cap', () => {
  const plan = getPlan('free');
  assert.equal(plan.weeklyCredits, 5000);
  assert.equal(plan.balanceCap, 20000);
  assert.deepEqual(grantableFor(plan, 0), { requested: 5000, grantable: 5000 });
  assert.deepEqual(grantableFor(plan, 19000), { requested: 5000, grantable: 1000 });
  assert.deepEqual(grantableFor(plan, 25000), { requested: 5000, grantable: 0 });
});

test('refill grants each org its weekly allowance once', async (t) => {
  const store = await freshStore(t);
  if (!store) return;

  const first = await refillWeek({ week: '2026-W50' });
  assert.deepEqual(first.granted.map((g) => g.org).sort(), ['free-co', 'pro-co']);
  assert.equal(await getBalance('org_free'), 5000);
  assert.equal(await getBalance('org_pro'), 50000);
});

test('a second run in the same week grants nothing', async (t) => {
  const store = await freshStore(t);
  if (!store) return;

  await refillWeek({ week: '2026-W50' });
  const second = await refillWeek({ week: '2026-W50' });

  assert.deepEqual(second.granted, []);
  assert.equal(second.skipped.length, 2);
  assert.equal(await getBalance('org_free'), 5000, 'balance must not double');
});

test('the next week grants again, on top of the previous balance', async (t) => {
  const store = await freshStore(t);
  if (!store) return;

  await refillWeek({ week: '2026-W49' });
  await refillWeek({ week: '2026-W50' });

  assert.equal(await getBalance('org_free'), 10000);
});

test('grants near the cap are truncated and the note says so', async (t) => {
  const store = await freshStore(t);
  if (!store) return;
  await grantCredits({ orgId: 'org_free', credits: 19000, requestId: 'seed-cap' });

  const summary = await refillWeek({ week: '2026-W50' });
  const freeGrant = summary.granted.find((g) => g.org === 'free-co');
  assert.equal(freeGrant.credits, 1000);
  assert.equal(freeGrant.requested, 5000);
  assert.equal(await getBalance('org_free'), 20000);

  const row = await store.one('SELECT note FROM ledger WHERE request_id = ?', [
    requestIdForWeek('org_free', '2026-W50')
  ]);
  assert.match(row.note, /at balance cap/);
});

test('at the cap the refill skips without recording a grant row', async (t) => {
  const store = await freshStore(t);
  if (!store) return;
  await grantCredits({ orgId: 'org_free', credits: 20000, requestId: 'seed-full' });

  const summary = await refillWeek({ week: '2026-W50' });
  const skipped = summary.skipped.find((s) => s.org === 'free-co');
  assert.equal(skipped.reason, 'at balance cap');
  assert.equal(await getBalance('org_free'), 20000);
});

test('ledger rows are tagged with the week so a run is auditable', async (t) => {
  const store = await freshStore(t);
  if (!store) return;

  await refillWeek({ week: '2026-W50' });
  const row = await store.one('SELECT request_id, note FROM ledger WHERE request_id = ?', [
    requestIdForWeek('org_free', '2026-W50')
  ]);

  assert.equal(row.request_id, 'weekly:org_free:2026-W50');
  assert.match(row.note, /weekly allowance for 2026-W50/);
});

test('dry-run reports what would be granted and writes nothing', async (t) => {
  const store = await freshStore(t);
  if (!store) return;

  const preview = await refillWeek({ week: '2026-W50', dryRun: true });

  assert.equal(preview.granted.length, 2);
  assert.equal(preview.totalCredits, 55000);
  assert.equal(await getBalance('org_free'), 0);
});

test('a malformed week is rejected before any write', async (t) => {
  const store = await freshStore(t);
  if (!store) return;

  await assert.rejects(() => refillWeek({ week: '2026-13' }), /YYYY-Www/);
  await assert.rejects(() => refillWeek({ week: '2026-W54' }), /YYYY-Www/);
  assert.equal(await getBalance('org_free'), 0);
});
