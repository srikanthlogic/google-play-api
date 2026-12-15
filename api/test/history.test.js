'use strict';

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import * as history from '../lib/history.js';

beforeEach(() => {
  history.resetHistoryCache();
  process.env.HISTORY_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'b9-history-'));
});

const app = (over = {}) => Object.assign({
  appId: 'com.example.hist',
  title: 'Example',
  url: 'https://play.google.com/store/apps/details?id=com.example.hist',
  version: '1.0.0',
  score: 4.2,
  price: 0,
  contentRating: 'Everyone'
}, over);

test('B9: first snapshot is written and second identical snapshot is deduped', async () => {
  const wrote = await history.snapshotApp(app());
  assert.equal(wrote, true);
  // identical field values -> no duplicate line
  const dup = await history.snapshotApp(app());
  assert.equal(dup, false);
  const snaps = await history.getHistory('com.example.hist');
  assert.equal(snaps.length, 1);
  assert.equal(snaps[0].version, '1.0.0');
  assert.equal(snaps[0].appId, 'com.example.hist');
});

test('B9: changed fields produce a new snapshot and field-level diffs', async () => {
  await history.snapshotApp(app());
  await history.snapshotApp(app({ version: '1.1.0', score: 4.5 }));
  const changes = await history.getChanges('com.example.hist', null);
  assert.equal(changes.length, 2);
  const versionChange = changes.find(c => c.field === 'version');
  assert.deepEqual({ from: versionChange.from, to: versionChange.to }, { from: '1.0.0', to: '1.1.0' });
  const scoreChange = changes.find(c => c.field === 'score');
  assert.equal(scoreChange.to, 4.5);
  assert.ok(versionChange.at && scoreChange.at);
});

test('B9: getChanges filters by ?since= ISO date', async () => {
  await history.snapshotApp(app({ version: '1.0.0', score: 4 }));
  const snaps = await history.getHistory('com.example.hist');
  const mid = new Date(new Date(snaps[0].at).getTime() + 1).toISOString();
  await new Promise(r => setTimeout(r, 5));
  await history.snapshotApp(app({ version: '2.0.0', score: 4 }));
  const all = await history.getChanges('com.example.hist', null);
  assert.equal(all.length, 1);
  const afterMid = await history.getChanges('com.example.hist', mid);
  assert.equal(afterMid.length, 1);
  assert.equal(afterMid[0].to, '2.0.0');
  const beforeAll = await history.getChanges('com.example.hist', new Date(Date.now() + 60_000).toISOString());
  assert.deepEqual(beforeAll, []);
});

test('B9: unknown app returns empty results (200, not 404)', async () => {
  assert.deepEqual(await history.getHistory('com.unknown.app'), []);
  assert.deepEqual(await history.getChanges('com.unknown.app', null), []);
});

test('B9: snapshot ignores apps without an id and tolerates missing optional fields', async () => {
  assert.equal(await history.snapshotApp({ title: 'no id' }), false);
  const ok = await history.snapshotApp({ appId: 'com.example.min', title: 'Min' });
  assert.equal(ok, true);
});

// #258: coverage metadata + pure diffing.

test('B9: corrupt JSONL lines are skipped when reading file history', async () => {
  await history.snapshotApp(app({ version: '1.0.0' }));
  const file = path.join(process.env.HISTORY_DIR, `${encodeURIComponent('com.example.hist')}.jsonl`);
  const fsp = await import('node:fs/promises');
  await fsp.appendFile(file, '{not-json}\n');
  const snaps = await history.getHistory('com.example.hist');
  assert.equal(snaps.length, 1);
  assert.equal(snaps[0].version, '1.0.0');
});

test('B9: a file write failure is logged and reported as false', async () => {
  const fsp = await import('node:fs/promises');
  const fileAsDir = path.join(process.env.HISTORY_DIR, 'not-a-directory');
  await fsp.writeFile(fileAsDir, 'x');
  history.resetHistoryCache();
  process.env.HISTORY_DIR = fileAsDir;
  const wrote = await history.snapshotApp(app({ version: '9.9.9' }));
  assert.equal(wrote, false);
});

test('#258: coverageOf reports an empty timeline as no baseline', () => {
  assert.deepEqual(history.coverageOf([]), {
    baselineAt: null,
    snapshots: 0,
    firstObservation: null,
    lastObservation: null
  });
});

test('#258: coverageOf reports baseline, count and observations', async () => {
  await history.snapshotApp(app({ version: '1.0.0' }));
  await new Promise(r => setTimeout(r, 5));
  await history.snapshotApp(app({ version: '1.1.0' }));
  const snaps = await history.getHistory('com.example.hist');
  const coverage = history.coverageOf(snaps);
  assert.equal(coverage.snapshots, 2);
  assert.equal(coverage.baselineAt, snaps[0].at);
  assert.equal(coverage.firstObservation, snaps[0].at);
  assert.equal(coverage.lastObservation, snaps[1].at);
});

test('#258: diffSnapshots is pure over a timeline and honours since', async () => {
  await history.snapshotApp(app({ version: '1.0.0', score: 4 }));
  const mid = new Date(Date.now() + 1).toISOString();
  await new Promise(r => setTimeout(r, 5));
  await history.snapshotApp(app({ version: '2.0.0', score: 4 }));
  const snaps = await history.getHistory('com.example.hist');

  const all = history.diffSnapshots(snaps, null);
  assert.equal(all.length, 1);
  assert.equal(all[0].to, '2.0.0');

  // Pure: does not mutate the input.
  assert.equal(snaps.length, 2);
  assert.deepEqual(history.diffSnapshots(snaps, new Date(Date.now() + 60_000).toISOString()), []);
  // `mid` is between the two snapshots, so the later change is still included.
  assert.equal(history.diffSnapshots(snaps, mid).length, 1);
});
