'use strict';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import Express from 'express';

import { getStore, resetStore } from '../lib/store/index.js';
import { createSchema, skipWithoutDb } from './helpers/db.js';
import { authenticate } from '../lib/middleware/auth.js';
import { chargeCredits } from '../lib/middleware/credits.js';
import { getBalance, grantCredits } from '../lib/ledger.js';
import { sweepExpiredKeys } from '../lib/keySweep.js';
import { MeKeysSchema } from '../lib/schemas.js';
import router, { errorHandler } from '../lib/index.js';

const SCRYPT_KEYLEN = 32;
const MINUTE_MS = 60 * 1000;

function hashSecret(secret) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(secret, salt, SCRYPT_KEYLEN);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

function past(minutes = 5) {
  return new Date(Date.now() - minutes * MINUTE_MS).toISOString();
}

function future(minutes = 60) {
  return new Date(Date.now() + minutes * MINUTE_MS).toISOString();
}

async function addOrg(store, { id, plan = 'free' }) {
  await store.exec('INSERT INTO orgs (id, name, plan) VALUES (?, ?, ?)', [id, id, plan]);
}

/** Mint a key the way the operator CLI does: only the scrypt hash is stored. */
async function addKey(store, {
  orgId,
  name = 'key',
  prefix = 'aaaaaaaaaa',
  secret = 'abcdefghijklmnopqrstuvwxyz234567',
  status = 'active',
  graceUntil = null,
  revokedReason = null
}) {
  const id = crypto.randomUUID();
  await store.exec(
    `INSERT INTO api_keys
       (id, org_id, name, prefix, last4, hash, status, created_at, grace_until, revoked_reason)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      orgId,
      name,
      prefix,
      secret.slice(-4),
      hashSecret(secret),
      status,
      new Date().toISOString(),
      graceUntil,
      revokedReason
    ]
  );
  return { id, prefix, secret, token: `gpa_${prefix}_${secret}` };
}

/**
 * Fresh schema plus a real Express app wired like server.js: authenticate()
 * globally, then metering, then the shared router.
 */
async function setup(t) {
  if (skipWithoutDb(t)) return undefined;

  const schema = await createSchema('sweep');
  const savedDb = process.env.DATABASE_URL;
  const savedMode = process.env.GPLAY_AUTH_MODE;

  process.env.DATABASE_URL = schema.url;
  process.env.GPLAY_AUTH_MODE = 'required';
  delete process.env.GPLAY_STORE;
  resetStore();

  const store = getStore();
  await store.migrate();

  const app = Express();
  app.use(Express.json());
  app.use(authenticate());
  app.use(chargeCredits());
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
    if (savedMode === undefined) delete process.env.GPLAY_AUTH_MODE;
    else process.env.GPLAY_AUTH_MODE = savedMode;
    await schema.drop();
  });

  return { store, base };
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

test('the sweep revokes lapsed grace keys, audits one event each and is idempotent', async (t) => {
  const ctx = await setup(t);
  if (!ctx) return;
  const { store } = ctx;

  await addOrg(store, { id: 'org_a' });
  const lapsed = await addKey(store, { orgId: 'org_a', name: 'old-1', prefix: 'aaaaaaaaaa', graceUntil: past(30) });
  const lapsed2 = await addKey(store, { orgId: 'org_a', name: 'old-2', prefix: 'bbbbbbbbbb', graceUntil: past(5) });
  const inGrace = await addKey(store, { orgId: 'org_a', name: 'still-grace', prefix: 'cccccccccc', graceUntil: future(60) });
  const fresh = await addKey(store, { orgId: 'org_a', name: 'fresh', prefix: 'dddddddddd' });
  const revoked = await addKey(store, { orgId: 'org_a', name: 'gone', prefix: 'eeeeeeeeee', status: 'revoked' });

  const first = await sweepExpiredKeys();

  assert.deepEqual(first.swept.map((row) => row.id).sort(), [lapsed.id, lapsed2.id].sort());
  assert.equal(first.batches, 1);
  assert.equal(first.skipped, null);

  for (const key of [lapsed, lapsed2]) {
    const row = await store.one(
      'SELECT status, revoked_reason, revoked_at FROM api_keys WHERE id = ?',
      [key.id]
    );
    assert.equal(row.status, 'revoked');
    assert.equal(row.revoked_reason, 'expired');
    assert.ok(Number.isFinite(new Date(row.revoked_at).getTime()));
  }

  // Keys still inside their grace window, never rotated, or already revoked
  // are untouched — the clock decides, not the sweep.
  for (const key of [inGrace, fresh, revoked]) {
    const row = await store.one('SELECT status, revoked_reason FROM api_keys WHERE id = ?', [key.id]);
    assert.equal(row.status, key === revoked ? 'revoked' : 'active');
    assert.equal(row.revoked_reason, null);
  }

  const audit = await store.all(
    'SELECT org_id, key_id, actor, action, target, meta FROM audit_events ORDER BY id'
  );
  assert.equal(audit.length, 2);
  assert.deepEqual(audit.map((row) => row.target).sort(), [lapsed.id, lapsed2.id].sort());
  for (const row of audit) {
    assert.equal(row.org_id, 'org_a');
    assert.equal(row.key_id, row.target);
    assert.equal(row.actor, 'system');
    assert.equal(row.action, 'revoke');
    // Same meta shape as a manual revoke (lib/me.js) with a sweep marker.
    assert.deepEqual(Object.keys(row.meta).sort(), ['name', 'prefix', 'via']);
    assert.equal(row.meta.via, 'sweep');
    assert.equal(row.meta.name, row.target === lapsed.id ? 'old-1' : 'old-2');
  }

  // Idempotent: a second run sweeps nothing and appends no duplicate audit.
  const second = await sweepExpiredKeys();
  assert.deepEqual(second.swept, []);
  assert.equal(second.batches, 1);
  const auditAfter = await store.one('SELECT COUNT(*) AS count FROM audit_events');
  assert.equal(Number(auditAfter.count), 2);
});

test('the sweep is batched and completes a backlog across batches', async (t) => {
  const ctx = await setup(t);
  if (!ctx) return;
  const { store } = ctx;

  await addOrg(store, { id: 'org_a' });
  const keys = [];
  for (let i = 0; i < 5; i += 1) {
    keys.push(await addKey(store, {
      orgId: 'org_a',
      name: `old-${i}`,
      prefix: `${'abcdefghij'[i]}${'abcdefghij'[i]}`.repeat(5),
      graceUntil: past(60 - i)
    }));
  }

  const summary = await sweepExpiredKeys({ batchSize: 2 });

  assert.equal(summary.swept.length, 5);
  assert.equal(summary.batches, 3); // 2 + 2 + 1
  const rows = await store.all('SELECT status, revoked_reason FROM api_keys WHERE prefix = ANY(?::text[])', [
    keys.map((key) => key.prefix)
  ]);
  assert.equal(rows.length, 5);
  assert.ok(rows.every((row) => row.status === 'revoked' && row.revoked_reason === 'expired'));
});

test('the sweep is a no-op without storage instead of failing boot', async () => {
  const saved = process.env.GPLAY_STORE;
  process.env.GPLAY_STORE = 'off';
  resetStore();
  try {
    const summary = await sweepExpiredKeys();
    assert.deepEqual(summary, { swept: [], batches: 0, skipped: 'storage off' });
  } finally {
    resetStore();
    if (saved === undefined) delete process.env.GPLAY_STORE;
    else process.env.GPLAY_STORE = saved;
  }
});

test('GET /v2/me/keys reports a swept key as expired, not revoked', async (t) => {
  const ctx = await setup(t);
  if (!ctx) return;
  const { store, base } = ctx;

  await addOrg(store, { id: 'org_a', plan: 'pro' });
  const live = await addKey(store, { orgId: 'org_a', name: 'live', prefix: 'aaaaaaaaaa' });
  const lapsed = await addKey(store, { orgId: 'org_a', name: 'old', prefix: 'bbbbbbbbbb', graceUntil: past(30) });
  const manual = await addKey(store, {
    orgId: 'org_a',
    name: 'customer-revoked',
    prefix: 'cccccccccc',
    status: 'revoked'
  });

  await sweepExpiredKeys();
  const { status, body } = await request(base, 'GET', '/v2/me/keys', live.token);

  assert.equal(status, 200);
  assert.equal(MeKeysSchema.safeParse(body).success, true);
  const byId = new Map(body.keys.map((key) => [key.id, key]));
  assert.equal(byId.get(live.id).status, 'active');
  assert.equal(byId.get(lapsed.id).status, 'expired');
  assert.equal(byId.get(manual.id).status, 'revoked');

  // An expired key is inert: rotating or revoking it reports the effective
  // status rather than pretending it is merely "not active".
  const rotate = await request(base, 'POST', `/v2/me/keys/${lapsed.prefix}/rotate`, live.token, {});
  assert.equal(rotate.status, 409);
  assert.equal(rotate.body.code, 'KEY_NOT_ACTIVE');
  assert.match(rotate.body.detail, /expired/);
});

test('the plan ceiling counts only live keys, so an expired key frees a slot', async (t) => {
  const ctx = await setup(t);
  if (!ctx) return;
  const { store, base } = ctx;

  await addOrg(store, { id: 'org_a', plan: 'free' }); // maxKeys: 2
  const primary = await addKey(store, { orgId: 'org_a', name: 'primary', prefix: 'aaaaaaaaaa' });
  const second = await addKey(store, { orgId: 'org_a', name: 'second', prefix: 'bbbbbbbbbb' });

  const blockedBefore = await request(base, 'POST', '/v2/me/keys', primary.token, { name: 'blocked' });
  assert.equal(blockedBefore.status, 409, 'two live keys fill the free plan');
  assert.equal(blockedBefore.body.code, 'KEY_CEILING');

  // Let a rotation grace window lapse without sweeping it: the clock, not the
  // sweep, decides liveness, so the slot frees immediately.
  await store.exec('UPDATE api_keys SET grace_until = ? WHERE id = ?', [past(30), second.id]);
  const stillActive = await store.one('SELECT status, grace_until FROM api_keys WHERE id = ?', [second.id]);
  assert.equal(stillActive.status, 'active');

  const created = await request(base, 'POST', '/v2/me/keys', primary.token, { name: 'replacement' });
  assert.equal(created.status, 201);
  assert.equal(created.body.name, 'replacement');

  await sweepExpiredKeys();
  const swept = await store.one(
    'SELECT status, revoked_reason FROM api_keys WHERE id = ?',
    [second.id]
  );
  assert.equal(swept.status, 'revoked');
  assert.equal(swept.revoked_reason, 'expired');

  // Two live keys again (primary + replacement): the ceiling bites once more.
  const blockedAfter = await request(base, 'POST', '/v2/me/keys', primary.token, { name: 'third' });
  assert.equal(blockedAfter.status, 409);
  assert.equal(blockedAfter.body.code, 'KEY_CEILING');
});

test('a grace-expired key is 401 KEY_EXPIRED with no ledger debit, before and after the sweep', async (t) => {
  const ctx = await setup(t);
  if (!ctx) return;
  const { store, base } = ctx;

  await addOrg(store, { id: 'org_a' });
  await grantCredits({ orgId: 'org_a', credits: 50, requestId: 'seed-sweep-debit' });
  const expired = await addKey(store, {
    orgId: 'org_a',
    name: 'old',
    prefix: 'aaaaaaaaaa',
    graceUntil: past(30)
  });
  const live = await addKey(store, { orgId: 'org_a', name: 'live', prefix: 'bbbbbbbbbb' });

  // 1. Past grace but not yet swept: auth enforces the clock directly.
  const beforeSweep = await request(base, 'GET', '/v2/apps/com.example', expired.token);
  assert.equal(beforeSweep.status, 401);
  assert.equal(beforeSweep.body.code, 'KEY_EXPIRED');

  // 2. After the sweep the row is revoked-for-expiry and keeps the same 401
  //    contract (a user revoke is the 403 KEY_REVOKED path).
  await sweepExpiredKeys();
  const afterSweep = await request(base, 'GET', '/v2/apps/com.example', expired.token);
  assert.equal(afterSweep.status, 401);
  assert.equal(afterSweep.body.code, 'KEY_EXPIRED');
  assert.match(afterSweep.headers.get('content-type'), /application\/json/);

  // Nothing was charged: no debit row, no usage row, balance untouched.
  const debits = await store.one('SELECT COUNT(*) AS count FROM ledger WHERE kind = \'debit\'');
  assert.equal(Number(debits.count), 0);
  const usage = await store.one('SELECT COUNT(*) AS count FROM usage_daily');
  assert.equal(Number(usage.count), 0);
  assert.equal(await getBalance('org_a'), 50);

  // The live key still authenticates; the 401 above is about this key expiring,
  // not about the app failing closed.
  const ok = await request(base, 'GET', '/v2/me/credits', live.token);
  assert.equal(ok.status, 200);
});
