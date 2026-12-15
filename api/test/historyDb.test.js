'use strict';

import { test, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'production';

// DB-backed history branches, exercised through a fake store so this stays a
// pure unit suite (the store contract itself is covered by postgres tests).
const state = {
  ok: true,
  rows: [],
  last: null,
  execCalls: [],
  oneCalls: [],
  allCalls: []
};

const fakeStore = {
  async one(sql, params) {
    state.oneCalls.push({ sql, params });
    if (!state.ok) throw new Error('db one failed');
    return state.last;
  },
  async exec(sql, params) {
    state.execCalls.push({ sql, params });
    if (!state.ok) throw new Error('db exec failed');
    return { changes: 1 };
  },
  async all(sql, params) {
    state.allCalls.push({ sql, params });
    if (!state.ok) throw new Error('db all failed');
    return state.rows;
  }
};

mock.module('../lib/store/index.js', {
  namedExports: {
    storeEnabled: () => true,
    getStore: () => fakeStore
  },
  defaultExport: {}
});

const history = await import('../lib/history.js');

beforeEach(() => {
  delete process.env.HISTORY_DIR;
  state.ok = true;
  state.rows = [];
  state.last = null;
  state.execCalls = [];
  state.oneCalls = [];
  state.allCalls = [];
  history.resetHistoryCache();
});

const app = (over = {}) => Object.assign({
  appId: 'com.example.dbhist',
  title: 'Example',
  version: '1.0.0',
  score: 4.2,
  price: 0
}, over);

test('DB mode loads the last snapshot, writes only on changes and dedupes', async () => {
  state.last = null;
  const first = await history.snapshotApp(app());
  assert.equal(first, true);
  assert.equal(state.oneCalls.length, 1);
  assert.match(state.oneCalls[0].sql, /app_history_snapshots/);
  assert.equal(state.execCalls.length, 1);
  assert.match(state.execCalls[0].sql, /INSERT INTO app_history_snapshots/);
  assert.equal(state.execCalls[0].params[0], 'com.example.dbhist');

  // Cache returns the stored snapshot; identical fields are deduped.
  const dup = await history.snapshotApp(app());
  assert.equal(dup, false);
  assert.equal(state.execCalls.length, 1);

  // A changed field writes a new snapshot (cache updated in place).
  const changed = await history.snapshotApp(app({ version: '2.0.0' }));
  assert.equal(changed, true);
  assert.equal(state.execCalls.length, 2);
});

test('DB mode seeds cache from a persisted last snapshot and rejects identical updates', async () => {
  state.last = { snapshot: { at: '2026-01-01T00:00:00.000Z', appId: 'com.example.dbhist', version: '1.0.0', score: 4.2 } };
  const same = await history.snapshotApp(app());
  assert.equal(same, false);
  assert.equal(state.execCalls.length, 0);
  assert.equal(state.oneCalls.length, 1);
});

test('DB read failure is treated as no history yet', async () => {
  state.ok = false;
  // loadLastSnapshot catches read errors, then persist fails -> false.
  const wrote = await history.snapshotApp(app());
  assert.equal(wrote, false);
});

test('getHistory reads from DB and applies locale filters', async () => {
  state.rows = [
    { snapshot: { at: '2026-01-01T00:00:00.000Z', appId: 'com.example.dbhist', version: '1.0.0' } },
    { snapshot: null },
    { snapshot: { at: '2026-02-01T00:00:00.000Z', appId: 'com.example.dbhist', version: '2.0.0' } }
  ];
  const snaps = await history.getHistory('com.example.dbhist', 'IN', 'hi');
  assert.equal(snaps.length, 2);
  assert.equal(snaps[1].version, '2.0.0');
  assert.match(state.allCalls[0].sql, /app_id = \? AND country = \? AND lang = \?/);
  assert.deepEqual(state.allCalls[0].params, ['com.example.dbhist', 'IN', 'hi']);

  const all = await history.getHistory('com.example.dbhist');
  assert.equal(all.length, 2);
  assert.match(state.allCalls[1].sql, /WHERE app_id = \? ORDER BY/);
  assert.deepEqual(state.allCalls[1].params, ['com.example.dbhist']);
});

test('getHistory returns an empty timeline when DB query fails', async () => {
  state.ok = false;
  assert.deepEqual(await history.getHistory('com.example.dbhist'), []);
});
