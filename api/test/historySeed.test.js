'use strict';

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import * as history from '../lib/history.js';
import { seedApps } from '../lib/historySeed.js';

beforeEach(() => {
  history.resetHistoryCache();
  process.env.HISTORY_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'b9-seed-'));
});

const makeApp = (appId, over = {}) => Object.assign({
  appId,
  title: 'Example',
  url: `https://play.google.com/store/apps/details?id=${appId}`,
  version: '1.0.0',
  score: 4.2,
  price: 0,
  contentRating: 'Everyone'
}, over);

test('#258: bulk seeder writes a baseline for every app and reports counts', async () => {
  const seen = [];
  const summary = await seedApps({
    appIds: ['com.a', 'com.b'],
    fetchApp: async ({ appId }) => makeApp(appId),
    onResult: (r) => seen.push(r.appId)
  });

  assert.equal(summary.total, 2);
  assert.equal(summary.seeded, 2);
  assert.equal(summary.unchanged, 0);
  assert.equal(summary.failed, 0);
  assert.deepEqual(seen, ['com.a', 'com.b']);
  assert.equal((await history.getHistory('com.a')).length, 1);
});

test('#258: bulk seeder is idempotent — a second run over unchanged apps writes nothing', async () => {
  const fetchApp = async ({ appId }) => makeApp(appId);
  const first = await seedApps({ appIds: ['com.idem'], fetchApp });
  assert.equal(first.seeded, 1);

  const second = await seedApps({ appIds: ['com.idem'], fetchApp });
  assert.equal(second.seeded, 0);
  assert.equal(second.unchanged, 1);
  assert.equal((await history.getHistory('com.idem')).length, 1, 'no duplicate baseline');
});

test('#258: bulk seeder records a change when a tracked field moves', async () => {
  await seedApps({ appIds: ['com.changed'], fetchApp: async ({ appId }) => makeApp(appId) });
  const summary = await seedApps({
    appIds: ['com.changed'],
    fetchApp: async ({ appId }) => makeApp(appId, { version: '2.0.0', score: 4.6 })
  });
  assert.equal(summary.seeded, 1);
  assert.equal((await history.getHistory('com.changed')).length, 2);
});

test('#258: bulk seeder isolates failures and keeps going', async () => {
  const errors = [];
  const summary = await seedApps({
    appIds: ['com.ok', 'com.bad', 'com.ok2'],
    fetchApp: async ({ appId }) => {
      if (appId === 'com.bad') throw new Error('App not found (404)');
      return makeApp(appId);
    },
    onError: (appId, err) => errors.push(`${appId}:${err.message}`)
  });
  assert.equal(summary.seeded, 2);
  assert.equal(summary.failed, 1);
  assert.deepEqual(errors, ['com.bad:App not found (404)']);
  assert.equal((await history.getHistory('com.ok2')).length, 1);
});

test('#258: bulk seeder validates before persisting (bad shape is a failure, no snapshot)', async () => {
  const errors = [];
  const summary = await seedApps({
    appIds: ['com.invalid'],
    fetchApp: async () => ({ not: 'an app' }),
    onError: (appId, err) => errors.push(`${appId}:${err.message}`)
  });
  assert.equal(summary.failed, 1);
  assert.equal(summary.seeded, 0);
  assert.equal(errors.length, 1);
  assert.deepEqual(await history.getHistory('com.invalid'), []);
});
