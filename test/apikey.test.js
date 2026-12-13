'use strict';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

import { createSchema, skipWithoutDb } from './helpers/db.js';
import { PLANS } from '../lib/plans.js';

const run = promisify(execFile);
const CLI = fileURLToPath(new URL('../scripts/apikey.mjs', import.meta.url));

function cli(url, args) {
  return run(process.execPath, [CLI, ...args], {
    env: { ...process.env, DATABASE_URL: url, GPLAY_STORE: 'postgres' }
  });
}

test('the plan catalogue matches the published pricing page', () => {
  assert.deepEqual(Object.keys(PLANS).sort(), ['free', 'pro', 'scale']);
  assert.equal(PLANS.free.rpm, 10);
  assert.equal(PLANS.free.weeklyCredits, 5000);
  assert.equal(PLANS.free.balanceCap, 20000);
  assert.equal(PLANS.free.maxKeys, 2);
  assert.equal(PLANS.pro.rpm, 60);
  assert.equal(PLANS.scale.rpm, 300);
});

test('apikey create stops at the plan key ceiling', async (t) => {
  if (skipWithoutDb(t)) return;
  const schema = await createSchema('apikey');
  t.after(() => schema.drop());

  await cli(schema.url, ['create', '--org', 'acme', '--name', 'ci-1']);
  await cli(schema.url, ['create', '--org', 'acme', '--name', 'ci-2']);

  await assert.rejects(
    () => cli(schema.url, ['create', '--org', 'acme', '--name', 'ci-3']),
    (err) => /already holds 2 active keys/.test(err.stderr || err.message)
  );
});
