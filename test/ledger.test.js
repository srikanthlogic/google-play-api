'use strict';

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { getStore, resetStore } from '../lib/store/index.js';
import { createSchema, skipWithoutDb } from './helpers/db.js';
import {
  InsufficientCreditsError,
  grantCredits,
  deductCredits,
  getBalance,
  recomputeBalance
} from '../lib/ledger.js';

// These tests run against a real PostgreSQL server (TEST_DATABASE_URL), the
// same engine as production, so rollback, row locks and concurrent debits are
// exercised for real instead of being asserted against an emulator.

const FIXTURE_ORGS = ['org_a', 'org_b', 'org_c', 'org_d', 'org_e', 'org_f', 'org_g', 'org_h', 'org_u'];

async function freshStore(t) {
  if (skipWithoutDb(t)) return undefined;
  const schema = await createSchema('ledger');
  const saved = process.env.DATABASE_URL;
  process.env.DATABASE_URL = schema.url;
  delete process.env.GPLAY_STORE;
  resetStore();

  const store = getStore();
  await store.migrate();
  for (const orgId of FIXTURE_ORGS) {
    await store.exec('INSERT INTO orgs (id, name, plan) VALUES (?, ?, ?)', [orgId, orgId, 'free']);
  }

  t.after(async () => {
    await store.close();
    resetStore();
    if (saved === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = saved;
    await schema.drop();
  });
  return store;
}

async function ledgerRows(store, orgId) {
  const row = await store.one('SELECT COUNT(*) AS n FROM ledger WHERE org_id = ?', [orgId]);
  return Number(row.n);
}

test('grant then deduct returns the right balance', async (t) => {
  const store = await freshStore(t);

  const granted = await grantCredits({ orgId: 'org_a', credits: 10, note: 'welcome' });
  assert.deepEqual(granted, { balance: 10, granted: true });

  const spent = await deductCredits({
    orgId: 'org_a',
    keyId: 'key_1',
    cost: 3,
    endpoint: 'apps.details',
    requestId: 'req-1'
  });
  assert.deepEqual(spent, { balance: 7, charged: true });
  assert.equal(await getBalance('org_a'), 7);
  assert.equal(await recomputeBalance('org_a'), 7);

  const row = await store.one(
    'SELECT kind, delta, cost, endpoint FROM ledger WHERE request_id = ?',
    ['req-1']
  );
  assert.deepEqual({ ...row }, { kind: 'debit', delta: -3, cost: 3, endpoint: 'apps.details' });
});

test('deducting more than the balance throws and writes nothing', async (t) => {
  const store = await freshStore(t);
  await grantCredits({ orgId: 'org_b', credits: 5 });

  await assert.rejects(
    deductCredits({ orgId: 'org_b', cost: 6, endpoint: 'search' }),
    InsufficientCreditsError
  );
  assert.equal(await getBalance('org_b'), 5);
  assert.equal(await ledgerRows(store, 'org_b'), 1);
});

test('a duplicate requestId is charged once', async (t) => {
  const store = await freshStore(t);
  await grantCredits({ orgId: 'org_d', credits: 10 });

  const first = await deductCredits({
    orgId: 'org_d',
    cost: 3,
    endpoint: 'apps.reviews',
    requestId: 'same-req'
  });
  const second = await deductCredits({
    orgId: 'org_d',
    cost: 3,
    endpoint: 'apps.reviews',
    requestId: 'same-req'
  });

  assert.deepEqual(first, { balance: 7, charged: true });
  assert.deepEqual(second, { balance: 7, charged: false });
  assert.equal(await getBalance('org_d'), 7);

  const row = await store.one('SELECT COUNT(*) AS n FROM ledger WHERE request_id = ?', ['same-req']);
  assert.equal(Number(row.n), 1);
});

test('a repeated grant requestId does not double-grant', async (t) => {
  await freshStore(t);

  const first = await grantCredits({ orgId: 'org_e', credits: 4, requestId: 'grant-once' });
  const again = await grantCredits({ orgId: 'org_e', credits: 4, requestId: 'grant-once' });

  assert.equal(first.granted, true);
  assert.equal(again.granted, false);
  assert.equal(await getBalance('org_e'), 4);
});

test('recomputeBalance matches getBalance after writes', async (t) => {
  await freshStore(t);
  await grantCredits({ orgId: 'org_f', credits: 12 });
  await deductCredits({ orgId: 'org_f', cost: 5, endpoint: 'lists' });
  await grantCredits({ orgId: 'org_f', credits: 2 });

  assert.equal(await getBalance('org_f'), 9);
  assert.equal(await recomputeBalance('org_f'), 9);
  assert.equal(await getBalance('org_f'), 9);
});

test('cost === 0 never writes a ledger row', async (t) => {
  const store = await freshStore(t);
  await grantCredits({ orgId: 'org_g', credits: 8 });
  const before = await ledgerRows(store, 'org_g');

  const result = await deductCredits({
    orgId: 'org_g',
    cost: 0,
    endpoint: 'categories',
    requestId: 'free-req'
  });

  assert.deepEqual(result, { balance: 8, charged: false });
  assert.equal(await ledgerRows(store, 'org_g'), before);
  assert.equal(
    await store.one('SELECT id FROM ledger WHERE request_id = ?', ['free-req']),
    undefined
  );
});

test('negative or non-integer costs are rejected', async (t) => {
  await freshStore(t);
  await grantCredits({ orgId: 'org_h', credits: 8 });

  await assert.rejects(deductCredits({ orgId: 'org_h', cost: -1 }), /non-negative integer/);
  await assert.rejects(deductCredits({ orgId: 'org_h', cost: 1.5 }), /non-negative integer/);
});

test('anonymous spend is a rolling daily bucket', async (t) => {
  const { addAnonSpend, getAnonSpend } = await import('../lib/ledger.js');
  await freshStore(t);

  assert.equal(await getAnonSpend('ip-hash', '2026-12-02'), 0);
  assert.equal(await addAnonSpend('ip-hash', '2026-12-02', 3), 3);
  assert.equal(await addAnonSpend('ip-hash', '2026-12-02', 4), 7);
  assert.equal(await getAnonSpend('ip-hash', '2026-12-03'), 0);
});

test('usage rollups accumulate per org, key, day and endpoint', async (t) => {
  const { recordUsage } = await import('../lib/ledger.js');
  const store = await freshStore(t);
  await grantCredits({ orgId: 'org_u', credits: 10 });

  await recordUsage({ orgId: 'org_u', keyId: 'k1', endpoint: 'apps.details', cost: 1, day: '2026-12-02' });
  await recordUsage({ orgId: 'org_u', keyId: 'k1', endpoint: 'apps.details', cost: 1, day: '2026-12-02' });

  const row = await store.one(
    'SELECT calls, credits FROM usage_daily WHERE org_id = ? AND key_id = ? AND day = ? AND endpoint = ?',
    ['org_u', 'k1', '2026-12-02', 'apps.details']
  );
  assert.equal(Number(row.calls), 2);
  assert.equal(Number(row.credits), 2);
});

test('100 concurrent one-credit deductions never overdraw a 50-credit balance', async (t) => {
  const store = await freshStore(t);
  await grantCredits({ orgId: 'org_c', credits: 50 });

  const outcomes = await Promise.all(
    Array.from({ length: 100 }, async (_, index) => {
      try {
        return await deductCredits({
          orgId: 'org_c',
          keyId: 'key_c',
          cost: 1,
          endpoint: 'search',
          requestId: `burst-${index}`
        });
      } catch (err) {
        assert.ok(err instanceof InsufficientCreditsError, `unexpected error: ${err.message}`);
        return { charged: false, rejected: true };
      }
    })
  );

  const charged = outcomes.filter((outcome) => outcome.charged === true);
  const rejected = outcomes.filter((outcome) => outcome.rejected === true);
  assert.equal(charged.length, 50);
  assert.equal(rejected.length, 50);
  for (const outcome of charged) {
    assert.ok(outcome.balance >= 0, `negative balance leaked: ${outcome.balance}`);
  }

  assert.equal(await recomputeBalance('org_c'), 0);
  assert.equal(await ledgerRows(store, 'org_c'), 51);

  const debits = await store.one(
    'SELECT COUNT(*) AS n, COALESCE(SUM(delta), 0) AS total FROM ledger WHERE org_id = \'org_c\' AND kind = \'debit\''
  );
  assert.equal(Number(debits.n), 50);
  assert.equal(Number(debits.total), -50);
});
