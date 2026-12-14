'use strict';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import Express from 'express';

import { getStore, resetStore } from '../lib/store/index.js';
import { createSchema, skipWithoutDb } from './helpers/db.js';
import { authenticate } from '../lib/middleware/auth.js';
import { grantCredits } from '../lib/ledger.js';
import {
  MeCreditsSchema,
  MeUsageSchema,
  MeKeysSchema
} from '../lib/schemas.js';
import router, { errorHandler } from '../lib/index.js';
import { getUsageReport } from '../lib/me.js';

const SCRYPT_KEYLEN = 32;
const DAY_MS = 24 * 60 * 60 * 1000;

function hashSecret(secret) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(secret, salt, SCRYPT_KEYLEN);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

function day(offset = 0) {
  return new Date(Date.now() + offset * DAY_MS).toISOString().slice(0, 10);
}

function previousMonthDay() {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 15))
    .toISOString()
    .slice(0, 10);
}

async function addOrg(store, { id, plan = 'free' }) {
  await store.exec('INSERT INTO orgs (id, name, plan) VALUES (?, ?, ?)', [id, id, plan]);
}

/**
 * Mint a key the same way the operator CLI does: only the scrypt hash is
 * stored, and the prefix is what authenticate() looks up.
 */
async function addKey(store, {
  orgId,
  name = 'key',
  prefix = 'aaaaaaaaaa',
  secret = 'abcdefghijklmnopqrstuvwxyz234567',
  status = 'active',
  createdAt = new Date().toISOString(),
  rotatedFrom = null,
  graceUntil = null
}) {
  const id = crypto.randomUUID();
  await store.exec(
    `INSERT INTO api_keys
       (id, org_id, name, prefix, last4, hash, status, created_at, rotated_from, grace_until)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, orgId, name, prefix, secret.slice(-4), hashSecret(secret), status, createdAt, rotatedFrom, graceUntil]
  );
  return { id, prefix, secret, token: `gpa_${prefix}_${secret}` };
}

async function addUsage(store, { orgId, keyId = '', day: bucket = day(), endpoint, calls = 1, credits = 0 }) {
  await store.exec(
    `INSERT INTO usage_daily (org_id, key_id, day, endpoint, calls, credits)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (org_id, key_id, day, endpoint)
     DO UPDATE SET calls = usage_daily.calls + excluded.calls,
                   credits = usage_daily.credits + excluded.credits`,
    [orgId, keyId, bucket, endpoint, calls, credits]
  );
}

/**
 * Fresh schema + a real Express app wired the way server.js wires /v2:
 * authenticate() globally, then the shared router. No chargeCredits: these
 * tests assert the read surface, not metering.
 */
async function setup(t) {
  if (skipWithoutDb(t)) return undefined;

  const schema = await createSchema('me');
  const savedDb = process.env.DATABASE_URL;
  const savedAuthMode = process.env.GPLAY_AUTH_MODE;

  process.env.DATABASE_URL = schema.url;
  process.env.GPLAY_AUTH_MODE = 'required';
  delete process.env.GPLAY_STORE;
  resetStore();

  const store = getStore();
  await store.migrate();

  const app = Express();
  app.use(authenticate());
  app.use('/v2', router);
  app.use(errorHandler);

  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await store.close();
    resetStore();
    if (savedDb === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = savedDb;
    if (savedAuthMode === undefined) delete process.env.GPLAY_AUTH_MODE;
    else process.env.GPLAY_AUTH_MODE = savedAuthMode;
    await schema.drop();
  });

  return { store, base };
}

async function get(base, path, token) {
  const res = await fetch(base + path, {
    headers: token ? { authorization: `Bearer ${token}` } : {}
  });
  const text = await res.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  return { status: res.status, headers: res.headers, body, text };
}

const rowByBucket = (rows, bucket) => rows.find((row) => row.bucket === bucket);

test('GET /v2/me/credits reports the authenticated org balance, plan and month spend', async (t) => {
  const ctx = await setup(t);
  if (!ctx) return;
  const { store, base } = ctx;

  await addOrg(store, { id: 'org_a', plan: 'pro' });
  await grantCredits({ orgId: 'org_a', credits: 250 });
  const key = await addKey(store, { orgId: 'org_a', name: 'primary', prefix: 'aaaaaaaaaa' });
  await addKey(store, { orgId: 'org_a', name: 'second', prefix: 'bbbbbbbbbb' });
  await addKey(store, { orgId: 'org_a', name: 'old', prefix: 'cccccccccc', status: 'revoked' });

  await addUsage(store, { orgId: 'org_a', keyId: key.id, day: day(), endpoint: 'search', calls: 3, credits: 3 });
  await addUsage(store, { orgId: 'org_a', keyId: key.id, day: day(), endpoint: 'apps.details', calls: 7, credits: 7 });
  await addUsage(store, { orgId: 'org_a', keyId: key.id, day: previousMonthDay(), endpoint: 'search', calls: 100, credits: 99 });

  const { status, body } = await get(base, '/v2/me/credits', key.token);

  assert.equal(status, 200);
  assert.deepEqual(body, {
    orgId: 'org_a',
    plan: 'pro',
    balance: 250,
    weeklyCredits: 50000,
    balanceCap: 200000,
    spentThisWeek: 10,
    keyCount: 2
  });
  assert.equal(MeCreditsSchema.safeParse(body).success, true);
});

test('GET /v2/me/usage defaults to the last 30 days grouped by endpoint', async (t) => {
  const ctx = await setup(t);
  if (!ctx) return;
  const { store, base } = ctx;

  await addOrg(store, { id: 'org_a' });
  const first = await addKey(store, { orgId: 'org_a', name: 'primary', prefix: 'aaaaaaaaaa' });
  const second = await addKey(store, { orgId: 'org_a', name: 'secondary', prefix: 'bbbbbbbbbb' });

  await addUsage(store, { orgId: 'org_a', keyId: first.id, day: day(), endpoint: 'apps.details', calls: 2, credits: 2 });
  await addUsage(store, { orgId: 'org_a', keyId: second.id, day: day(), endpoint: 'apps.details', calls: 1, credits: 1 });
  await addUsage(store, { orgId: 'org_a', keyId: first.id, day: day(), endpoint: 'search', calls: 4, credits: 4 });
  await addUsage(store, { orgId: 'org_a', keyId: second.id, day: day(-1), endpoint: 'search', calls: 3, credits: 3 });

  const { status, body } = await get(base, '/v2/me/usage', first.token);

  assert.equal(status, 200);
  assert.equal(body.from, day(-29));
  assert.equal(body.to, day());
  assert.equal(body.groupBy, 'endpoint');
  assert.deepEqual(body.rows, [
    { bucket: 'apps.details', calls: 3, credits: 3 },
    { bucket: 'search', calls: 7, credits: 7 }
  ]);
  assert.equal(MeUsageSchema.safeParse(body).success, true);
});

test('GET /v2/me/usage groups by day and by key within an explicit range', async (t) => {
  const ctx = await setup(t);
  if (!ctx) return;
  const { store, base } = ctx;

  await addOrg(store, { id: 'org_a' });
  const first = await addKey(store, { orgId: 'org_a', name: 'primary', prefix: 'aaaaaaaaaa' });
  const second = await addKey(store, { orgId: 'org_a', name: 'secondary', prefix: 'bbbbbbbbbb' });

  await addUsage(store, { orgId: 'org_a', keyId: first.id, day: day(-1), endpoint: 'apps.details', calls: 2, credits: 2 });
  await addUsage(store, { orgId: 'org_a', keyId: second.id, day: day(-1), endpoint: 'search', calls: 3, credits: 3 });
  await addUsage(store, { orgId: 'org_a', keyId: first.id, day: day(), endpoint: 'search', calls: 4, credits: 4 });

  const byDay = await get(base, `/v2/me/usage?from=${day(-1)}&to=${day()}&groupBy=day`, first.token);
  assert.equal(byDay.status, 200);
  assert.deepEqual(byDay.body.rows, [
    { bucket: day(-1), calls: 5, credits: 5 },
    { bucket: day(), calls: 4, credits: 4 }
  ]);

  const byKey = await get(base, `/v2/me/usage?from=${day(-1)}&to=${day()}&groupBy=key`, first.token);
  assert.equal(byKey.status, 200);
  assert.deepEqual(rowByBucket(byKey.body.rows, 'primary'), { bucket: 'primary', calls: 6, credits: 6 });
  assert.deepEqual(rowByBucket(byKey.body.rows, 'secondary'), { bucket: 'secondary', calls: 3, credits: 3 });
});

test('GET /v2/me/usage rejects inverted and over-long ranges with INVALID_RANGE', async (t) => {
  const ctx = await setup(t);
  if (!ctx) return;
  const { store, base } = ctx;

  await addOrg(store, { id: 'org_a' });
  const key = await addKey(store, { orgId: 'org_a' });

  const inverted = await get(base, '/v2/me/usage?from=2026-02-01&to=2026-01-01', key.token);
  assert.equal(inverted.status, 400);
  assert.match(inverted.headers.get('content-type'), /application\/problem\+json/);
  assert.equal(inverted.body.type, 'about:blank#INVALID_RANGE');
  assert.equal(inverted.body.code, 'INVALID_RANGE');
  assert.equal(inverted.body.status, 400);

  const overLong = await get(base, '/v2/me/usage?from=2020-01-01&to=2026-01-01', key.token);
  assert.equal(overLong.status, 400);
  assert.equal(overLong.body.type, 'about:blank#INVALID_RANGE');
  assert.equal(overLong.body.code, 'INVALID_RANGE');

  const invalidDate = await get(base, '/v2/me/usage?from=2026-13-01', key.token);
  assert.equal(invalidDate.status, 400);
  assert.equal(invalidDate.body.code, 'VALIDATION_ERROR');
});

test('GET /v2/me/usage accepts a 366-day inclusive range', async (t) => {
  const ctx = await setup(t);
  if (!ctx) return;
  const { store, base } = ctx;

  await addOrg(store, { id: 'org_a' });
  const key = await addKey(store, { orgId: 'org_a' });

  const { status, body } = await get(base, '/v2/me/usage?from=2025-01-01&to=2026-01-01', key.token);
  assert.equal(status, 200);
  assert.deepEqual(body.rows, []);
});

test('GET /v2/me/keys lists only safe key metadata for the org', async (t) => {
  const ctx = await setup(t);
  if (!ctx) return;
  const { store, base } = ctx;

  // Derived from the clock so the rotation grace window never lapses: a past
  // date would make authenticate() reject the request with 401 KEY_EXPIRED.
  const graceUntil = new Date(Date.now() + 7 * DAY_MS).toISOString();

  await addOrg(store, { id: 'org_a', plan: 'scale' });
  const key = await addKey(store, {
    orgId: 'org_a',
    name: 'primary',
    prefix: 'aaaaaaaaaa',
    createdAt: '2026-01-02T03:04:05.000Z',
    rotatedFrom: 'old-key-id',
    graceUntil
  });
  await addKey(store, { orgId: 'org_a', name: 'revoked', prefix: 'bbbbbbbbbb', status: 'revoked' });

  const { status, body, text } = await get(base, '/v2/me/keys', key.token);

  assert.equal(status, 200);
  assert.equal(MeKeysSchema.safeParse(body).success, true);
  assert.equal(body.keys.length, 2);

  const listed = body.keys.find((item) => item.id === key.id);
  assert.deepEqual(listed, {
    id: key.id,
    name: 'primary',
    prefix: 'aaaaaaaaaa',
    last4: key.secret.slice(-4),
    plan: 'scale',
    status: 'active',
    createdAt: '2026-01-02T03:04:05.000Z',
    rotatedFrom: 'old-key-id',
    graceUntil
  });
  assert.equal(Object.hasOwn(listed, 'hash'), false);
  assert.equal(text.includes('scrypt$'), false);
  assert.equal(text.includes(key.secret), false);
});

test('one org key never sees another org credits, usage or keys', async (t) => {
  const ctx = await setup(t);
  if (!ctx) return;
  const { store, base } = ctx;

  await addOrg(store, { id: 'org_a', plan: 'free' });
  await addOrg(store, { id: 'org_b', plan: 'pro' });
  await grantCredits({ orgId: 'org_a', credits: 500 });
  await grantCredits({ orgId: 'org_b', credits: 40 });

  const keyA = await addKey(store, { orgId: 'org_a', name: 'a-key', prefix: 'aaaaaaaaaa' });
  const keyB = await addKey(store, { orgId: 'org_b', name: 'b-key', prefix: 'bbbbbbbbbb' });

  await addUsage(store, { orgId: 'org_a', keyId: keyA.id, day: day(), endpoint: 'search', calls: 5, credits: 9 });
  await addUsage(store, { orgId: 'org_b', keyId: keyB.id, day: day(), endpoint: 'suggest', calls: 2, credits: 2 });

  const creditsB = await get(base, '/v2/me/credits', keyB.token);
  assert.equal(creditsB.status, 200);
  assert.deepEqual(creditsB.body, {
    orgId: 'org_b',
    plan: 'pro',
    balance: 40,
    weeklyCredits: 50000,
    balanceCap: 200000,
    spentThisWeek: 2,
    keyCount: 1
  });

  // ?orgId= is not a documented parameter: unknown params are ignored.
  const usageB = await get(base, '/v2/me/usage?orgId=org_a', keyB.token);
  assert.equal(usageB.status, 200);
  assert.deepEqual(usageB.body.rows, [
    { bucket: 'suggest', calls: 2, credits: 2 }
  ]);

  const keysB = await get(base, '/v2/me/keys', keyB.token);
  assert.equal(keysB.status, 200);
  assert.deepEqual(keysB.body.keys.map((item) => item.id), [keyB.id]);
  assert.equal(keysB.body.keys.some((item) => item.id === keyA.id), false);
});

test('/v2/me endpoints require a valid API key', async (t) => {
  const ctx = await setup(t);
  if (!ctx) return;
  const { base } = ctx;

  for (const path of ['/v2/me/credits', '/v2/me/usage', '/v2/me/keys']) {
    const { status, body } = await get(base, path);
    assert.equal(status, 401, path);
    assert.equal(body.code, 'UNAUTHORIZED', path);
  }
});

// #229: a non-string org selector must fail closed, never fall through to
// aggregate mode (which would return every org's rows to a scoped caller).
test('#229: getUsageReport rejects array/object/empty org selectors with INVALID_ORG', async () => {
  for (const bad of [['org_a', 'org_b'], { id: 'org_a' }, 42, true, '']) {
    await assert.rejects(
      () => getUsageReport(bad, { from: day(-1), to: day(), groupBy: 'day' }),
      (err) => err.code === 'INVALID_ORG' && err.status === 400,
      `expected INVALID_ORG for ${JSON.stringify(bad)}`
    );
  }
});
