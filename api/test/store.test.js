'use strict';

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { getStore, resetStore, Store, storeEnabled, storageDriver } from '../lib/store/index.js';
import { toPgPlaceholders } from '../lib/store/postgres.js';
import { createSchema, skipWithoutDb } from './helpers/db.js';

const INTERFACE = ['migrate', 'exec', 'one', 'all', 'tx', 'close'];

function assertInterface(store) {
  for (const method of INTERFACE) {
    assert.equal(typeof store[method], 'function', `${method} must be implemented`);
  }
}

async function freshStore(t) {
  const schema = await createSchema('store');
  const saved = process.env.DATABASE_URL;
  process.env.DATABASE_URL = schema.url;
  delete process.env.GPLAY_STORE;
  resetStore();

  const store = getStore();
  await store.migrate();

  t.after(async () => {
    await store.close();
    resetStore();
    if (saved === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = saved;
    await schema.drop();
  });

  return store;
}

test('the driver migrates idempotently and exposes the full interface', async (t) => {
  if (skipWithoutDb(t)) return;
  const store = await freshStore(t);
  assertInterface(store);

  await store.migrate();
  await store.migrate();

  const rows = await store.all('SELECT version FROM schema_migrations ORDER BY version');
  assert.deepEqual(rows.map((row) => Number(row.version)), [1, 2, 3, 4, 5, 6, 7]);
});

test('the base Store class documents the contract by throwing', async () => {
  const store = new Store();
  await assert.rejects(store.migrate(), /not implemented/);
  for (const method of ['exec', 'one', 'all', 'tx', 'close']) {
    await assert.rejects(store[method](), /not implemented/);
  }
});

test('toPgPlaceholders numbers every placeholder from one', () => {
  assert.equal(
    toPgPlaceholders('SELECT * FROM ledger WHERE org_id = ? AND request_id = ?'),
    'SELECT * FROM ledger WHERE org_id = $1 AND request_id = $2'
  );
  assert.equal(toPgPlaceholders('SELECT 1'), 'SELECT 1');
});

test('#294 storageDriver reports the effective driver without touching the singleton', () => {
  assert.equal(storageDriver({}), 'off');
  assert.equal(storageDriver({ GPLAY_STORE: 'off', DATABASE_URL: 'postgres://x' }), 'off');
  assert.equal(storageDriver({ GPLAY_STORE: 'none' }), 'off');
  assert.equal(storageDriver({ DATABASE_URL: 'postgres://x' }), 'postgres');
  assert.equal(storageDriver({ GPLAY_STORE: 'PG' }), 'postgres');
  assert.equal(storageDriver({ GPLAY_STORE: 'postgres' }), 'postgres');
});

test('GPLAY_STORE=off disables the substrate instead of half-configuring it', () => {
  const saved = { url: process.env.DATABASE_URL, driver: process.env.GPLAY_STORE };
  delete process.env.DATABASE_URL;
  process.env.GPLAY_STORE = 'off';
  resetStore();
  try {
    assert.equal(storeEnabled(), false);
  } finally {
    resetStore();
    if (saved.driver === undefined) delete process.env.GPLAY_STORE;
    else process.env.GPLAY_STORE = saved.driver;
    if (saved.url !== undefined) process.env.DATABASE_URL = saved.url;
  }
});

test('the postgres driver refuses to start without a connection string', () => {
  const saved = { url: process.env.DATABASE_URL, driver: process.env.GPLAY_STORE };
  delete process.env.DATABASE_URL;
  process.env.GPLAY_STORE = 'postgres';
  resetStore();
  try {
    assert.throws(() => getStore(), /DATABASE_URL|connectionString|required/i);
  } finally {
    resetStore();
    if (saved.driver === undefined) delete process.env.GPLAY_STORE;
    else process.env.GPLAY_STORE = saved.driver;
    if (saved.url !== undefined) process.env.DATABASE_URL = saved.url;
  }
});

test('org names and key prefixes are unique', async (t) => {
  if (skipWithoutDb(t)) return;
  const store = await freshStore(t);

  await store.exec('INSERT INTO orgs (id, name, plan) VALUES (\'o1\', \'acme\', \'free\')');
  await assert.rejects(
    store.exec('INSERT INTO orgs (id, name, plan) VALUES (\'o2\', \'acme\', \'pro\')'),
    /duplicate key|unique/i
  );

  const key = (id, prefix) => store.exec(
    `INSERT INTO api_keys (id, org_id, name, prefix, last4, hash)
     VALUES (?, 'o1', ?, ?, 'abcd', 'scrypt$00$00')`,
    [id, id, prefix]
  );
  await key('k1', 'pref1');
  await assert.rejects(key('k2', 'pref1'), /duplicate key|unique/i);
});

test('a request_id is recorded once and repeated NULLs are allowed', async (t) => {
  if (skipWithoutDb(t)) return;
  const store = await freshStore(t);
  await store.exec('INSERT INTO orgs (id, name, plan) VALUES (\'o1\', \'acme\', \'free\')');

  const debit = (requestId) => store.exec(
    'INSERT INTO ledger (org_id, kind, delta, request_id) VALUES (?, ?, -1, ?) ON CONFLICT DO NOTHING',
    ['o1', 'debit', requestId]
  );

  assert.equal((await debit('req_1')).changes, 1);
  assert.equal((await debit('req_1')).changes, 0);
  assert.equal((await debit(null)).changes, 1);
  assert.equal((await debit(null)).changes, 1);
});

test('tx commits on success and rolls back on throw', async (t) => {
  if (skipWithoutDb(t)) return;
  const store = await freshStore(t);
  await store.exec('INSERT INTO orgs (id, name, plan) VALUES (\'o1\', \'acme\', \'free\')');

  await store.tx(async () => {
    await store.exec('INSERT INTO ledger (org_id, kind, delta) VALUES (\'o1\', \'grant\', 5)');
  });
  assert.equal(Number((await store.one('SELECT SUM(delta) AS d FROM ledger WHERE org_id = \'o1\'')).d), 5);

  await assert.rejects(
    store.tx(async () => {
      await store.exec('INSERT INTO ledger (org_id, kind, delta) VALUES (\'o1\', \'grant\', 7)');
      throw new Error('boom');
    }),
    /boom/
  );
  assert.equal(Number((await store.one('SELECT SUM(delta) AS d FROM ledger WHERE org_id = \'o1\'')).d), 5);
});

test('nested tx joins the outer transaction', async (t) => {
  if (skipWithoutDb(t)) return;
  const store = await freshStore(t);
  await store.exec('INSERT INTO orgs (id, name, plan) VALUES (\'o1\', \'acme\', \'free\')');

  await store.tx(async () => {
    await store.exec('INSERT INTO ledger (org_id, kind, delta) VALUES (\'o1\', \'grant\', 3)');
    await store.tx(async () => {
      await store.exec('INSERT INTO ledger (org_id, kind, delta) VALUES (\'o1\', \'grant\', 4)');
    });
  });

  assert.equal(Number((await store.one('SELECT SUM(delta) AS d FROM ledger WHERE org_id = \'o1\'')).d), 7);
});

test('deleting an org cascades to its keys and ledger', async (t) => {
  if (skipWithoutDb(t)) return;
  const store = await freshStore(t);
  await store.exec('INSERT INTO orgs (id, name, plan) VALUES (\'o1\', \'acme\', \'free\')');
  await store.exec(
    `INSERT INTO api_keys (id, org_id, name, prefix, last4, hash)
     VALUES ('k1', 'o1', 'ci', 'pref1', 'abcd', 'scrypt$00$00')`
  );
  await store.exec('INSERT INTO ledger (org_id, kind, delta) VALUES (\'o1\', \'grant\', 5)');

  await store.exec('DELETE FROM orgs WHERE id = \'o1\'');
  assert.equal((await store.all('SELECT id FROM api_keys')).length, 0);
  assert.equal((await store.all('SELECT id FROM ledger')).length, 0);
});
