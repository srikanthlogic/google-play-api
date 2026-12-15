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
  MeKeysSchema,
  MeRevokedKeySchema,
  MeRotatedKeySchema
} from '../lib/schemas.js';
import router, { errorHandler } from '../lib/index.js';
import { getUsageReport, revokeKeyHandler, rotateKeyHandler } from '../lib/me.js';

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
  graceUntil = null,
  ipAllowlist = null
}) {
  const id = crypto.randomUUID();
  await store.exec(
    `INSERT INTO api_keys
       (id, org_id, name, prefix, last4, hash, status, created_at, rotated_from, grace_until, ip_allowlist)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?::jsonb)`,
    [
      id,
      orgId,
      name,
      prefix,
      secret.slice(-4),
      hashSecret(secret),
      status,
      createdAt,
      rotatedFrom,
      graceUntil,
      ipAllowlist === null ? null : JSON.stringify(ipAllowlist)
    ]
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
  app.use(Express.json());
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

async function request(base, method, path, token, body) {
  const headers = token ? { authorization: `Bearer ${token}` } : {};
  const options = { method, headers };
  if (body !== undefined) {
    headers['content-type'] = 'application/json';
    options.body = JSON.stringify(body);
  }
  const res = await fetch(base + path, options);
  const text = await res.text();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = text;
  }
  return { status: res.status, headers: res.headers, body: parsed, text };
}

function fakeJsonRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    type() { return this; },
    json(payload) { this.body = payload; return this; }
  };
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

test('POST /v2/me/keys creates a key; DELETE revokes it and bites on the next call', async (t) => {
  const ctx = await setup(t);
  if (!ctx) return;
  const { store, base } = ctx;

  await addOrg(store, { id: 'org_a', plan: 'free' });
  const primary = await addKey(store, { orgId: 'org_a', name: 'primary', prefix: 'aaaaaaaaaa' });

  const created = await request(base, 'POST', '/v2/me/keys', primary.token, { name: 'second' });
  assert.equal(created.status, 201);
  assert.match(created.body.key, /^gpa_[a-z2-7]{10}_[a-z2-7]{32}$/);

  const revoked = await request(base, 'DELETE', `/v2/me/keys/${created.body.prefix}`, created.body.key);
  assert.equal(revoked.status, 200);
  assert.equal(MeRevokedKeySchema.safeParse(revoked.body).success, true);
  assert.equal(revoked.body.id, created.body.id);
  assert.equal(revoked.body.name, 'second');
  assert.equal(revoked.body.prefix, created.body.prefix);
  assert.equal(revoked.body.last4, created.body.last4);
  assert.equal(revoked.body.status, 'revoked');
  assert.equal(Number.isFinite(Date.parse(revoked.body.revokedAt)), true);

  const row = await store.one('SELECT status, revoked_at FROM api_keys WHERE id = ?', [created.body.id]);
  assert.equal(row.status, 'revoked');
  assert.ok(row.revoked_at);

  const audit = await store.one(
    `SELECT actor, action, target, key_id, meta FROM audit_events
     WHERE org_id = ? AND action = 'revoke' ORDER BY id DESC LIMIT 1`,
    ['org_a']
  );
  assert.equal(audit.actor, 'api-key');
  assert.equal(audit.action, 'revoke');
  assert.equal(audit.target, created.body.id);
  assert.equal(audit.key_id, created.body.id);
  assert.deepEqual(audit.meta, { name: 'second', prefix: created.body.prefix, via: 'key' });

  const nextCall = await get(base, '/v2/me/credits', created.body.key);
  assert.equal(nextCall.status, 403);
  assert.equal(nextCall.body.code, 'KEY_REVOKED');
});

test('DELETE /v2/me/keys validates the prefix, scopes to org and rejects non-active keys', async (t) => {
  const ctx = await setup(t);
  if (!ctx) return;
  const { store, base } = ctx;

  await addOrg(store, { id: 'org_a', plan: 'free' });
  await addOrg(store, { id: 'org_b', plan: 'free' });
  const keyA = await addKey(store, { orgId: 'org_a', name: 'a-key', prefix: 'aaaaaaaaaa' });
  const keyB = await addKey(store, { orgId: 'org_b', name: 'b-key', prefix: 'bbbbbbbbbb' });
  const revokedKey = await addKey(store, { orgId: 'org_a', name: 'old', prefix: 'cccccccccc', status: 'revoked' });

  const malformed = await request(base, 'DELETE', '/v2/me/keys/NOT-A-PREFIX', keyA.token);
  assert.equal(malformed.status, 400);
  assert.match(malformed.headers.get('content-type'), /application\/problem\+json/);
  assert.equal(malformed.body.code, 'VALIDATION_ERROR');

  const uppercase = await request(base, 'DELETE', '/v2/me/keys/AAAAAAAAAA', keyA.token);
  assert.equal(uppercase.status, 400);
  assert.equal(uppercase.body.code, 'VALIDATION_ERROR');

  const unknown = await request(base, 'DELETE', '/v2/me/keys/zzzzzzzzzz', keyA.token);
  assert.equal(unknown.status, 404);
  assert.match(unknown.headers.get('content-type'), /application\/problem\+json/);
  assert.equal(unknown.body.code, 'KEY_NOT_FOUND');
  assert.equal(unknown.body.status, 404);

  const otherOrg = await request(base, 'DELETE', `/v2/me/keys/${keyB.prefix}`, keyA.token);
  assert.equal(otherOrg.status, 404);
  assert.equal(otherOrg.body.code, 'KEY_NOT_FOUND');
  const untouchedB = await store.one('SELECT status, revoked_at FROM api_keys WHERE id = ?', [keyB.id]);
  assert.equal(untouchedB.status, 'active');
  assert.equal(untouchedB.revoked_at, null);

  const already = await request(base, 'DELETE', `/v2/me/keys/${revokedKey.prefix}`, keyA.token);
  assert.equal(already.status, 409);
  assert.match(already.headers.get('content-type'), /application\/problem\+json/);
  assert.equal(already.body.code, 'KEY_NOT_ACTIVE');
  assert.equal(already.body.status, 409);
  assert.match(already.body.detail, /revoked/);
});

test('revoking a key frees a plan slot at the free key ceiling', async (t) => {
  const ctx = await setup(t);
  if (!ctx) return;
  const { store, base } = ctx;

  await addOrg(store, { id: 'org_a', plan: 'free' });
  const first = await addKey(store, { orgId: 'org_a', name: 'first', prefix: 'aaaaaaaaaa' });
  const second = await addKey(store, { orgId: 'org_a', name: 'second', prefix: 'bbbbbbbbbb' });

  const blocked = await request(base, 'POST', '/v2/me/keys', first.token, { name: 'third' });
  assert.equal(blocked.status, 409);
  assert.equal(blocked.body.code, 'KEY_CEILING');

  const revoked = await request(base, 'DELETE', `/v2/me/keys/${second.prefix}`, first.token);
  assert.equal(revoked.status, 200);

  const created = await request(base, 'POST', '/v2/me/keys', first.token, { name: 'third' });
  assert.equal(created.status, 201);
  assert.equal(created.body.name, 'third');
  const count = await store.one('SELECT COUNT(*) AS count FROM api_keys WHERE org_id = ? AND status = \'active\'', ['org_a']);
  assert.equal(Number(count.count), 2);
});

test('POST /v2/me/keys/:prefix/rotate issues a replacement with a grace window and audit', async (t) => {
  const ctx = await setup(t);
  if (!ctx) return;
  const { store, base } = ctx;

  await addOrg(store, { id: 'org_a', plan: 'free' });
  const old = await addKey(store, { orgId: 'org_a', name: 'primary', prefix: 'aaaaaaaaaa' });

  const before = Date.now();
  const rotated = await request(base, 'POST', `/v2/me/keys/${old.prefix}/rotate`, old.token);
  const after = Date.now();

  assert.equal(rotated.status, 201);
  assert.equal(MeRotatedKeySchema.safeParse(rotated.body).success, true);
  assert.match(rotated.body.key, /^gpa_[a-z2-7]{10}_[a-z2-7]{32}$/);
  assert.match(rotated.body.prefix, /^[a-z2-7]{10}$/);
  assert.notEqual(rotated.body.prefix, old.prefix);
  assert.equal(rotated.body.last4, rotated.body.key.split('_')[2].slice(-4));
  assert.equal(rotated.body.name, 'primary (rotated)');
  assert.equal(rotated.body.status, 'active');
  assert.equal(rotated.body.rotatedFrom, old.id);
  assert.equal(Number.isFinite(Date.parse(rotated.body.createdAt)), true);
  const graceMs = Date.parse(rotated.body.graceUntil);
  assert.ok(graceMs >= before + 24 * 60 * 60 * 1000 - 1000);
  assert.ok(graceMs <= after + 24 * 60 * 60 * 1000 + 1000);

  const oldRow = await store.one('SELECT status, grace_until FROM api_keys WHERE id = ?', [old.id]);
  assert.equal(oldRow.status, 'active');
  assert.equal(new Date(oldRow.grace_until).getTime(), graceMs);

  const newRow = await store.one(
    `SELECT id, org_id, name, status, rotated_from, grace_until, hash, ip_allowlist
     FROM api_keys WHERE prefix = ?`,
    [rotated.body.prefix]
  );
  assert.equal(newRow.id, rotated.body.id);
  assert.equal(newRow.org_id, 'org_a');
  assert.equal(newRow.name, 'primary (rotated)');
  assert.equal(newRow.status, 'active');
  assert.equal(newRow.rotated_from, old.id);
  assert.equal(newRow.grace_until, null);
  assert.equal(newRow.ip_allowlist, null);
  assert.match(newRow.hash, /^scrypt\$/);
  assert.equal(newRow.hash.includes(rotated.body.key), false);

  const audit = await store.one(
    `SELECT actor, action, target, key_id, meta FROM audit_events
     WHERE org_id = ? AND action = 'rotate' ORDER BY id DESC LIMIT 1`,
    ['org_a']
  );
  assert.equal(audit.actor, 'api-key');
  assert.equal(audit.action, 'rotate');
  assert.equal(audit.target, rotated.body.id);
  assert.equal(audit.key_id, rotated.body.id);
  assert.deepEqual(audit.meta, {
    name: 'primary (rotated)',
    prefix: rotated.body.prefix,
    rotatedFrom: old.id,
    oldPrefix: old.prefix,
    graceUntil: rotated.body.graceUntil,
    via: 'key'
  });

  const newCall = await get(base, '/v2/me/credits', rotated.body.key);
  assert.equal(newCall.status, 200);
  assert.equal(newCall.headers.get('deprecation'), null);

  const oldCall = await get(base, '/v2/me/credits', old.token);
  assert.equal(oldCall.status, 200);
  assert.equal(oldCall.headers.get('deprecation'), 'true');
  assert.equal(oldCall.headers.get('sunset'), new Date(rotated.body.graceUntil).toUTCString());
});

test('rotate with graceHours=0 expires the old key on the next call', async (t) => {
  const ctx = await setup(t);
  if (!ctx) return;
  const { store, base } = ctx;

  await addOrg(store, { id: 'org_a', plan: 'free' });
  const old = await addKey(store, { orgId: 'org_a', name: 'primary', prefix: 'aaaaaaaaaa' });

  const rotated = await request(base, 'POST', `/v2/me/keys/${old.prefix}/rotate`, old.token, { graceHours: 0 });
  assert.equal(rotated.status, 201);
  assert.ok(Date.parse(rotated.body.graceUntil) <= Date.now() + 1000);

  const expired = await get(base, '/v2/me/credits', old.token);
  assert.equal(expired.status, 401);
  assert.equal(expired.body.code, 'KEY_EXPIRED');

  const fresh = await get(base, '/v2/me/credits', rotated.body.key);
  assert.equal(fresh.status, 200);
});

test('rotate at the plan key ceiling returns KEY_CEILING without changing the old key', async (t) => {
  const ctx = await setup(t);
  if (!ctx) return;
  const { store, base } = ctx;

  await addOrg(store, { id: 'org_a', plan: 'free' });
  const first = await addKey(store, { orgId: 'org_a', name: 'first', prefix: 'aaaaaaaaaa' });
  await addKey(store, { orgId: 'org_a', name: 'second', prefix: 'bbbbbbbbbb' });

  const blocked = await request(base, 'POST', `/v2/me/keys/${first.prefix}/rotate`, first.token, {});
  assert.equal(blocked.status, 409);
  assert.match(blocked.headers.get('content-type'), /application\/problem\+json/);
  assert.equal(blocked.body.code, 'KEY_CEILING');
  assert.equal(blocked.body.detail, 'Plan free allows at most 2 active keys');

  const oldRow = await store.one('SELECT status, grace_until FROM api_keys WHERE id = ?', [first.id]);
  assert.equal(oldRow.status, 'active');
  assert.equal(oldRow.grace_until, null);
  const count = await store.one('SELECT COUNT(*) AS count FROM api_keys WHERE org_id = ?', ['org_a']);
  assert.equal(Number(count.count), 2);
  const audit = await store.one(
    'SELECT COUNT(*) AS count FROM audit_events WHERE org_id = ? AND action = \'rotate\'',
    ['org_a']
  );
  assert.equal(Number(audit.count), 0);
});

test('rotate validates body and prefix, scopes to org and rejects non-active keys', async (t) => {
  const ctx = await setup(t);
  if (!ctx) return;
  const { store, base } = ctx;

  await addOrg(store, { id: 'org_a', plan: 'free' });
  await addOrg(store, { id: 'org_b', plan: 'free' });
  const keyA = await addKey(store, { orgId: 'org_a', name: 'a-key', prefix: 'aaaaaaaaaa' });
  const keyB = await addKey(store, { orgId: 'org_b', name: 'b-key', prefix: 'bbbbbbbbbb' });
  const revokedKey = await addKey(store, { orgId: 'org_a', name: 'old', prefix: 'cccccccccc', status: 'revoked' });

  const malformed = await request(base, 'POST', '/v2/me/keys/bad/rotate', keyA.token, {});
  assert.equal(malformed.status, 400);
  assert.equal(malformed.body.code, 'VALIDATION_ERROR');

  for (const badBody of [
    { graceHours: 169 },
    { graceHours: -1 },
    { graceHours: 1.5 },
    { graceHours: '24' },
    { graceHours: 24, extra: true },
    { extra: true }
  ]) {
    const bad = await request(base, 'POST', `/v2/me/keys/${keyA.prefix}/rotate`, keyA.token, badBody);
    assert.equal(bad.status, 400, JSON.stringify(badBody));
    assert.match(bad.headers.get('content-type'), /application\/problem\+json/);
    assert.equal(bad.body.code, 'VALIDATION_ERROR');
  }

  const otherOrg = await request(base, 'POST', `/v2/me/keys/${keyB.prefix}/rotate`, keyA.token, {});
  assert.equal(otherOrg.status, 404);
  assert.equal(otherOrg.body.code, 'KEY_NOT_FOUND');
  const untouchedB = await store.one('SELECT status, grace_until FROM api_keys WHERE id = ?', [keyB.id]);
  assert.equal(untouchedB.status, 'active');
  assert.equal(untouchedB.grace_until, null);
  const orgBCount = await store.one('SELECT COUNT(*) AS count FROM api_keys WHERE org_id = ?', ['org_b']);
  assert.equal(Number(orgBCount.count), 1);

  const nonActive = await request(base, 'POST', `/v2/me/keys/${revokedKey.prefix}/rotate`, keyA.token, {});
  assert.equal(nonActive.status, 409);
  assert.equal(nonActive.body.code, 'KEY_NOT_ACTIVE');
  assert.match(nonActive.body.detail, /revoked/);

  const untouchedA = await store.one('SELECT status, grace_until FROM api_keys WHERE id = ?', [keyA.id]);
  assert.equal(untouchedA.status, 'active');
  assert.equal(untouchedA.grace_until, null);
});

test('rotate copies the old key IP allowlist and honors custom graceHours', async (t) => {
  const ctx = await setup(t);
  if (!ctx) return;
  const { store, base } = ctx;

  await addOrg(store, { id: 'org_a', plan: 'free' });
  const old = await addKey(store, {
    orgId: 'org_a',
    name: 'pinned',
    prefix: 'aaaaaaaaaa',
    ipAllowlist: ['0.0.0.0/0', '::/0']
  });

  const before = Date.now();
  const rotated = await request(base, 'POST', `/v2/me/keys/${old.prefix}/rotate`, old.token, { graceHours: 4 });
  const after = Date.now();
  assert.equal(rotated.status, 201);

  const graceMs = Date.parse(rotated.body.graceUntil);
  assert.ok(graceMs >= before + 4 * 60 * 60 * 1000 - 1000);
  assert.ok(graceMs <= after + 4 * 60 * 60 * 1000 + 1000);

  const newRow = await store.one('SELECT ip_allowlist FROM api_keys WHERE prefix = ?', [rotated.body.prefix]);
  assert.deepEqual(newRow.ip_allowlist, ['0.0.0.0/0', '::/0']);
});

test('session-authenticated rotate and revoke audit as workos-user', async (t) => {
  const ctx = await setup(t);
  if (!ctx) return;
  const { store } = ctx;

  await addOrg(store, { id: 'org_a', plan: 'free' });
  const old = await addKey(store, { orgId: 'org_a', name: 'dash', prefix: 'aaaaaaaaaa' });

  const rotateReq = {
    auth: { kind: 'session', orgId: 'org_a', plan: 'free' },
    params: { prefix: old.prefix },
    body: { graceHours: 4 },
    originalUrl: `/v2/me/keys/${old.prefix}/rotate`
  };
  const rotateRes = fakeJsonRes();
  let rotateErr = null;
  await rotateKeyHandler(rotateReq, rotateRes, (err) => { rotateErr = err; });
  assert.equal(rotateErr, null);
  assert.equal(rotateRes.statusCode, 201);
  const rotated = rotateRes.body;

  const rotateAudit = await store.one(
    'SELECT actor, meta FROM audit_events WHERE org_id = ? AND action = \'rotate\' ORDER BY id DESC LIMIT 1',
    ['org_a']
  );
  assert.equal(rotateAudit.actor, 'workos-user');
  assert.equal(rotateAudit.meta.via, 'session');

  const revokeReq = {
    auth: { kind: 'session', orgId: 'org_a', plan: 'free' },
    params: { prefix: rotated.prefix },
    body: {},
    originalUrl: `/v2/me/keys/${rotated.prefix}`
  };
  const revokeRes = fakeJsonRes();
  let revokeErr = null;
  await revokeKeyHandler(revokeReq, revokeRes, (err) => { revokeErr = err; });
  assert.equal(revokeErr, null);
  assert.equal(revokeRes.statusCode, 200);
  assert.equal(revokeRes.body.status, 'revoked');

  const revokeAudit = await store.one(
    'SELECT actor, target, meta FROM audit_events WHERE org_id = ? AND action = \'revoke\' ORDER BY id DESC LIMIT 1',
    ['org_a']
  );
  assert.equal(revokeAudit.actor, 'workos-user');
  assert.equal(revokeAudit.target, rotated.id);
  assert.equal(revokeAudit.meta.via, 'session');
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

test('POST /v2/me/keys respects the per-org daily key creation cap (sequential and concurrent)', async (t) => {
  const ctx = await setup(t);
  if (!ctx) return;
  const { store, base } = ctx;
  const savedCap = process.env.KEY_CREATE_DAILY_CAP;
  process.env.KEY_CREATE_DAILY_CAP = '2';
  t.after(() => {
    if (savedCap === undefined) delete process.env.KEY_CREATE_DAILY_CAP;
    else process.env.KEY_CREATE_DAILY_CAP = savedCap;
  });

  await addOrg(store, { id: 'org_a', plan: 'scale' });
  const primary = await addKey(store, { orgId: 'org_a', name: 'primary' });

  const first = await request(base, 'POST', '/v2/me/keys', primary.token, { name: 'k1' });
  const second = await request(base, 'POST', '/v2/me/keys', primary.token, { name: 'k2' });
  assert.equal(first.status, 201);
  assert.equal(second.status, 201);

  const third = await request(base, 'POST', '/v2/me/keys', primary.token, { name: 'k3' });
  assert.equal(third.status, 429);
  assert.equal(third.body.type, 'about:blank#KEY_CREATE_CAP');
  assert.equal(third.body.status, 429);
  assert.ok(third.body.detail.includes('2 keys'));
  assert.deepEqual(third.body.links, {
    dashboard: '/dashboard',
    pricing: '/docs/pricing.html',
    docs: '/docs/auth.html'
  });
  assert.ok(Number(third.headers.get('retry-after')) >= 1);

  const audit = await store.all(
    'SELECT * FROM audit_events WHERE org_id = \'org_a\' AND action = \'key.create_cap_refused\''
  );
  assert.equal(audit.length, 1);

  // Concurrency: a fresh org with a cap of 2 gets exactly two creations from
  // three parallel requests; the advisory lock keeps the count atomic.
  await addOrg(store, { id: 'org_b', plan: 'scale' });
  const other = await addKey(store, { orgId: 'org_b', name: 'primary', prefix: 'bbbbbbbbbb' });
  const results = await Promise.all([
    request(base, 'POST', '/v2/me/keys', other.token, { name: 'c1' }),
    request(base, 'POST', '/v2/me/keys', other.token, { name: 'c2' }),
    request(base, 'POST', '/v2/me/keys', other.token, { name: 'c3' })
  ]);
  const statuses = results.map((r) => r.status).sort();
  assert.deepEqual(statuses, [201, 201, 429]);
  const rows = await store.all(
    'SELECT COUNT(*) AS count FROM api_keys WHERE org_id = \'org_b\' AND status = \'active\''
  );
  assert.equal(Number(rows[0].count), 3, 'primary + two created today');
});
