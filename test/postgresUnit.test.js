'use strict';

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { PostgresStore, toPgPlaceholders } from '../lib/store/postgres.js';

test('constructor requires a connection string or an injected pool', () => {
  const saved = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  try {
    assert.throws(() => new PostgresStore(undefined, {}), /requires DATABASE_URL/);
  } finally {
    if (saved !== undefined) process.env.DATABASE_URL = saved;
  }
});

test('constructor accepts an injected pool without opening connections', () => {
  const pool = { query: async () => ({ rows: [], rowCount: 0 }), connect: async () => null, end: async () => {} };
  const store = new PostgresStore(undefined, { pool });
  assert.equal(store.pool, pool);
});

test('toPgPlaceholders numbers placeholders left to right', () => {
  assert.equal(toPgPlaceholders('SELECT ? , ? , ?'), 'SELECT $1 , $2 , $3');
  assert.equal(toPgPlaceholders('no placeholders'), 'no placeholders');
});

test('raw() rewrites placeholders and binds undefined as NULL', async () => {
  const seen = [];
  const client = {
    async query(sql, params) {
      seen.push([sql, params]);
      return { rows: [{ id: 1 }], rowCount: 1 };
    }
  };
  const store = new PostgresStore(undefined, { pool: client });
  const result = await store.raw(client, 'SELECT * FROM t WHERE a = ? AND b = ?', [undefined, 'x']);
  assert.equal(seen[0][0], 'SELECT * FROM t WHERE a = $1 AND b = $2');
  assert.deepEqual(seen[0][1], [null, 'x']);
  assert.equal(result.rows[0].id, 1);
});

test('exec/one/all shape results off the pool', async () => {
  const pool = {
    async query() { return { rows: [{ a: 1 }, { a: 2 }], rowCount: 2 }; },
    async connect() { return null; },
    async end() {}
  };
  const store = new PostgresStore(undefined, { pool });
  assert.deepEqual(await store.exec('UPDATE t SET a = ?', [1]), { changes: 2 });
  assert.deepEqual(await store.one('SELECT a FROM t'), { a: 1 });
  assert.deepEqual(await store.all('SELECT a FROM t'), [{ a: 1 }, { a: 2 }]);
});

test('one() returns undefined when no rows match', async () => {
  const pool = {
    async query() { return { rows: [], rowCount: 0 }; },
    async connect() { return null; },
    async end() {}
  };
  const store = new PostgresStore(undefined, { pool });
  assert.equal(await store.one('SELECT a FROM t'), undefined);
});

test('tx commits on success and releases the client', async () => {
  const events = [];
  const client = {
    async query(sql) { events.push(sql); return { rows: [], rowCount: 0 }; },
    release() { events.push('release'); }
  };
  const pool = {
    async connect() { return client; },
    async query() { return { rows: [], rowCount: 0 }; },
    async end() {}
  };
  const store = new PostgresStore(undefined, { pool });
  const value = await store.tx(async () => {
    // Statements inside tx bind to the tx client (AsyncLocalStorage).
    assert.equal(store.client, client);
    return 42;
  });
  assert.equal(value, 42);
  assert.deepEqual(events, ['BEGIN', 'COMMIT', 'release']);
});

test('tx rolls back and rethrows on failure', async () => {
  const events = [];
  const client = {
    async query(sql) { events.push(sql); return { rows: [], rowCount: 0 }; },
    release() { events.push('release'); }
  };
  const pool = {
    async connect() { return client; },
    async query() { return { rows: [], rowCount: 0 }; },
    async end() {}
  };
  const store = new PostgresStore(undefined, { pool });
  await assert.rejects(store.tx(async () => { throw new Error('boom'); }), /boom/);
  assert.deepEqual(events, ['BEGIN', 'ROLLBACK', 'release']);
});

test('nested tx joins the outer transaction', async () => {
  const client = {
    async query() { return { rows: [], rowCount: 0 }; },
    release() {}
  };
  let connects = 0;
  const pool = {
    async connect() { connects += 1; return client; },
    async query() { return { rows: [], rowCount: 0 }; },
    async end() {}
  };
  const store = new PostgresStore(undefined, { pool });
  await store.tx(async () => {
    await store.tx(async () => 'inner');
  });
  assert.equal(connects, 1);
});

test('close() ends the pool and tolerates a second call', async () => {
  let ended = 0;
  const pool = {
    async query() { return { rows: [], rowCount: 0 }; },
    async connect() { return null; },
    async end() { ended += 1; }
  };
  const store = new PostgresStore(undefined, { pool });
  await store.close();
  await store.close();
  assert.equal(ended, 1);
});
