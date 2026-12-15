'use strict';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import Express from 'express';
import gplay from '@mradex77/google-play-scraper';

import { getStore, resetStore } from '../lib/store/index.js';
import { createSchema, skipWithoutDb } from './helpers/db.js';
import { authenticate } from '../lib/middleware/auth.js';
import { grantCredits } from '../lib/ledger.js';
import {
  AdminAdjustResultSchema,
  AdminHealthSchema,
  AdminKeyStatusResultSchema,
  AdminOrgDetailSchema,
  AdminOrgListSchema,
  MeUsageSchema
} from '../lib/schemas.js';
import router, { errorHandler } from '../lib/index.js';
import adminRouter, { adminPageHandler, adminTokenIssue, adminConfigured } from '../lib/admin.js';
import { breakerConfig, recordFailure, resetBreaker } from '../lib/breaker.js';

const ADMIN_TOKEN = 'test-admin-token-0123456789';

test('#294 adminTokenIssue rejects a short configured token only', () => {
  assert.equal(adminTokenIssue({}), null);
  assert.equal(adminTokenIssue({ GPLAY_ADMIN_TOKEN: '' }), null);
  assert.match(adminTokenIssue({ GPLAY_ADMIN_TOKEN: 'too-short' }), /GPLAY_ADMIN_TOKEN/);
  assert.equal(adminTokenIssue({ GPLAY_ADMIN_TOKEN: 'x'.repeat(16) }), null);
  assert.equal(adminTokenIssue({ GPLAY_ADMIN_TOKEN: ADMIN_TOKEN }), null);
  assert.equal(adminConfigured({}), false);
  assert.equal(adminConfigured({ GPLAY_ADMIN_TOKEN: ADMIN_TOKEN }), true);
});
const SCRYPT_KEYLEN = 32;
const DAY_MS = 24 * 60 * 60 * 1000;
const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));

function day(offset = 0) {
  return new Date(Date.now() + offset * DAY_MS).toISOString().slice(0, 10);
}

function hashSecret(secret) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(secret, salt, SCRYPT_KEYLEN);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

async function addOrg(store, { id, name = id, plan = 'free', createdAt = null }) {
  if (createdAt === null) {
    await store.exec('INSERT INTO orgs (id, name, plan) VALUES (?, ?, ?)', [id, name, plan]);
    return;
  }
  await store.exec(
    'INSERT INTO orgs (id, name, plan, created_at) VALUES (?, ?, ?, ?)',
    [id, name, plan, createdAt]
  );
}

async function addKey(store, {
  orgId,
  name = 'key',
  prefix = 'aaaaaaaaaa',
  secret = 'abcdefghijklmnopqrstuvwxyz234567',
  status = 'active',
  createdAt = new Date().toISOString()
}) {
  const id = crypto.randomUUID();
  await store.exec(
    `INSERT INTO api_keys
       (id, org_id, name, prefix, last4, hash, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, orgId, name, prefix, secret.slice(-4), hashSecret(secret), status, createdAt]
  );
  return { id, prefix, secret, token: `gpa_${prefix}_${secret}` };
}

async function addLedger(store, { orgId, kind = 'grant', delta = 1, note = null, createdAt = new Date().toISOString() }) {
  await store.exec(
    `INSERT INTO ledger (org_id, key_id, kind, delta, endpoint, cost, request_id, note, created_at)
     VALUES (?, NULL, ?, ?, NULL, NULL, NULL, ?, ?)`,
    [orgId, kind, delta, note, createdAt]
  );
}

async function addAudit(store, { orgId, actor = 'cli', action = 'create', target = null, meta = null, createdAt = new Date().toISOString() }) {
  await store.exec(
    `INSERT INTO audit_events (org_id, key_id, actor, action, target, meta, created_at)
     VALUES (?, NULL, ?, ?, ?, ?::jsonb, ?)`,
    [orgId, actor, action, target, meta === null ? null : JSON.stringify(meta), createdAt]
  );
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

async function setup(t) {
  if (skipWithoutDb(t)) return undefined;

  const schema = await createSchema('admin');
  const saved = {
    DATABASE_URL: process.env.DATABASE_URL,
    GPLAY_STORE: process.env.GPLAY_STORE,
    GPLAY_AUTH_MODE: process.env.GPLAY_AUTH_MODE,
    GPLAY_ADMIN_TOKEN: process.env.GPLAY_ADMIN_TOKEN
  };

  process.env.DATABASE_URL = schema.url;
  process.env.GPLAY_AUTH_MODE = 'required';
  process.env.GPLAY_ADMIN_TOKEN = ADMIN_TOKEN;
  delete process.env.GPLAY_STORE;
  resetStore();

  const store = getStore();
  await store.migrate();

  // Same ordering as server.js: operator surface first, then customer auth and
  // the shared /v2 router.
  const app = Express();
  app.get('/admin', adminPageHandler);
  app.use('/v2/admin', adminRouter);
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
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await schema.drop();
  });

  return { store, base };
}

async function request(base, path, { method = 'GET', adminToken, headers = {}, body } = {}) {
  const outgoing = { ...headers };
  if (adminToken !== undefined) outgoing.authorization = `Bearer ${adminToken}`;
  if (body !== undefined) outgoing['content-type'] = outgoing['content-type'] || 'application/json';
  const res = await fetch(base + path, {
    method,
    headers: outgoing,
    body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body))
  });
  const text = await res.text();
  let parsed;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  return { status: res.status, headers: res.headers, body: parsed, text };
}

function withoutToken(base, path, options = {}) {
  return request(base, path, options);
}

test('admin auth: 503 when disabled, 401 for non-operator credentials, 200 for the exact bearer token', async (t) => {
  const ctx = await setup(t);
  if (!ctx) return;
  const { store, base } = ctx;

  delete process.env.GPLAY_ADMIN_TOKEN;
  const disabled = await withoutToken(base, '/v2/admin/orgs');
  assert.equal(disabled.status, 503);
  assert.match(disabled.headers.get('content-type'), /application\/problem\+json/);
  assert.equal(disabled.body.status, 503);
  assert.equal(disabled.body.code, 'admin_disabled');
  process.env.GPLAY_ADMIN_TOKEN = ADMIN_TOKEN;

  const missing = await withoutToken(base, '/v2/admin/orgs');
  assert.equal(missing.status, 401);
  assert.match(missing.headers.get('content-type'), /application\/problem\+json/);
  assert.equal(missing.body.code, 'admin_unauthorized');
  assert.match(missing.headers.get('www-authenticate'), /Bearer/);

  const blank = await withoutToken(base, '/v2/admin/orgs', { headers: { authorization: 'Bearer   ' } });
  assert.equal(blank.status, 401);

  const wrong = await withoutToken(base, '/v2/admin/orgs', { adminToken: 'not-the-token' });
  assert.equal(wrong.status, 401);

  const wrongLength = await withoutToken(base, '/v2/admin/orgs', { adminToken: 'short' });
  assert.equal(wrongLength.status, 401);

  const sameLength = await withoutToken(base, '/v2/admin/orgs', { adminToken: 'x'.repeat(ADMIN_TOKEN.length) });
  assert.equal(sameLength.status, 401);

  const lowercaseScheme = await withoutToken(base, '/v2/admin/orgs', {
    headers: { authorization: `bearer ${ADMIN_TOKEN}` }
  });
  assert.equal(lowercaseScheme.status, 200);

  const ok = await withoutToken(base, '/v2/admin/orgs', { adminToken: ADMIN_TOKEN });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body, { results: [] });

  // A valid customer key is still not an operator token.
  await addOrg(store, { id: 'org_a' });
  const key = await addKey(store, { orgId: 'org_a' });
  const customerBearer = await withoutToken(base, '/v2/admin/orgs', { adminToken: key.token });
  assert.equal(customerBearer.status, 401);
  assert.equal(customerBearer.body.code, 'admin_unauthorized');

  const customerHeader = await withoutToken(base, '/v2/admin/orgs', {
    headers: { 'x-api-key': key.token }
  });
  assert.equal(customerHeader.status, 401);

  // Missing token on an unknown admin method/path is still an auth failure.
  const unknown = await withoutToken(base, '/v2/admin/does-not-exist', { method: 'POST' });
  assert.equal(unknown.status, 401);

  // ...while the same customer key still authenticates on /v2.
  const customer = await withoutToken(base, '/v2/me/credits', { adminToken: key.token });
  assert.equal(customer.status, 200);
});

test('org search is a case-insensitive literal contains and applies the limit', async (t) => {
  const ctx = await setup(t);
  if (!ctx) return;
  const { store, base } = ctx;

  await addOrg(store, { id: 'org_alpha', name: 'Alpha Corp', plan: 'pro', createdAt: '2026-02-01T00:00:00.000Z' });
  await addOrg(store, { id: 'ORG_BETA', name: 'Beta LLC', plan: 'free', createdAt: '2026-03-01T00:00:00.000Z' });
  await addOrg(store, { id: 'org_pct', name: '100% Real', plan: 'free', createdAt: '2026-01-01T00:00:00.000Z' });
  await grantCredits({ orgId: 'org_alpha', credits: 120 });
  await addKey(store, { orgId: 'org_alpha', name: 'active', prefix: 'aaaaaaaaaa' });
  await addKey(store, { orgId: 'org_alpha', name: 'suspended', prefix: 'bbbbbbbbbb', status: 'suspended' });
  await addKey(store, { orgId: 'org_alpha', name: 'revoked', prefix: 'cccccccccc', status: 'revoked' });

  const byId = await request(base, '/v2/admin/orgs?q=ALPHA', { adminToken: ADMIN_TOKEN });
  assert.equal(byId.status, 200);
  assert.equal(AdminOrgListSchema.safeParse(byId.body).success, true);
  assert.deepEqual(byId.body.results.map((org) => org.id), ['org_alpha']);
  assert.equal(byId.body.results[0].credits, 120);
  assert.deepEqual(byId.body.results[0].keys, { active: 1, suspended: 1, revoked: 1 });

  const byName = await request(base, '/v2/admin/orgs?q=corp', { adminToken: ADMIN_TOKEN });
  assert.equal(byName.status, 200);
  assert.deepEqual(byName.body.results.map((org) => org.id), ['org_alpha']);

  // POSITION() makes '%' a literal character, not a wildcard.
  const literal = await request(base, `/v2/admin/orgs?q=${encodeURIComponent('%')}`, { adminToken: ADMIN_TOKEN });
  assert.equal(literal.status, 200);
  assert.deepEqual(literal.body.results.map((org) => org.id), ['org_pct']);

  const recent = await request(base, '/v2/admin/orgs', { adminToken: ADMIN_TOKEN });
  assert.equal(recent.status, 200);
  assert.deepEqual(recent.body.results.map((org) => org.id), ['ORG_BETA', 'org_alpha', 'org_pct']);
  assert.equal(recent.body.results.length, 3);

  const limited = await request(base, '/v2/admin/orgs?limit=1', { adminToken: ADMIN_TOKEN });
  assert.equal(limited.status, 200);
  assert.equal(limited.body.results.length, 1);
  assert.equal(limited.body.results[0].id, 'ORG_BETA');

  for (const query of ['limit=0', 'limit=51', 'limit=1.5', 'limit=abc', 'foo=bar']) {
    const bad = await request(base, `/v2/admin/orgs?${query}`, { adminToken: ADMIN_TOKEN });
    assert.equal(bad.status, 400, query);
    assert.match(bad.headers.get('content-type'), /application\/problem\+json/, query);
    assert.equal(bad.body.code, 'VALIDATION_ERROR', query);
  }
});

test('org detail returns safe keys plus capped ledger and audit timelines', async (t) => {
  const ctx = await setup(t);
  if (!ctx) return;
  const { store, base } = ctx;

  await addOrg(store, { id: 'org_detail', name: 'Detail Co', plan: 'scale', createdAt: '2026-01-10T00:00:00.000Z' });
  const active = await addKey(store, { orgId: 'org_detail', name: 'primary', prefix: 'aaaaaaaaaa' });
  await addKey(store, { orgId: 'org_detail', name: 'old', prefix: 'bbbbbbbbbb', status: 'revoked' });

  for (let i = 0; i < 22; i++) {
    const at = new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString();
    await addLedger(store, { orgId: 'org_detail', delta: 2, note: `row ${i}`, createdAt: at });
    await addAudit(store, {
      orgId: 'org_detail',
      action: 'create',
      target: active.id,
      meta: { index: i },
      createdAt: at
    });
  }

  const detail = await request(base, '/v2/admin/orgs/org_detail', { adminToken: ADMIN_TOKEN });
  assert.equal(detail.status, 200);
  assert.equal(AdminOrgDetailSchema.safeParse(detail.body).success, true);

  assert.deepEqual(detail.body.org, {
    id: 'org_detail',
    name: 'Detail Co',
    plan: 'scale',
    createdAt: '2026-01-10T00:00:00.000Z',
    credits: 44
  });

  assert.equal(detail.body.keys.length, 2);
  const listed = detail.body.keys.find((key) => key.id === active.id);
  assert.equal(listed.status, 'active');
  assert.equal(listed.prefix, 'aaaaaaaaaa');
  assert.equal(listed.last4, active.secret.slice(-4));
  assert.equal(Object.hasOwn(listed, 'hash'), false);
  assert.equal(detail.text.includes('scrypt$'), false);
  assert.equal(detail.text.includes(active.secret), false);

  assert.equal(detail.body.ledger.length, 20);
  assert.equal(detail.body.ledger[0].note, 'row 21');
  assert.equal(detail.body.ledger[19].note, 'row 2');
  assert.equal(detail.body.audit.length, 20);
  assert.deepEqual(detail.body.audit[0].meta, { index: 21 });
  assert.equal(detail.body.audit[0].actor, 'cli');

  const missing = await request(base, '/v2/admin/orgs/nope', { adminToken: ADMIN_TOKEN });
  assert.equal(missing.status, 404);
  assert.match(missing.headers.get('content-type'), /application\/problem\+json/);
  assert.equal(missing.body.status, 404);
  assert.equal(missing.body.title, 'Not Found');
});

test('credit adjustment moves the balance, writes an adjust ledger row and exactly one audit event', async (t) => {
  const ctx = await setup(t);
  if (!ctx) return;
  const { store, base } = ctx;

  await addOrg(store, { id: 'org_credit', name: 'Credit Co' });
  await grantCredits({ orgId: 'org_credit', credits: 10 });

  const added = await request(base, '/v2/admin/orgs/org_credit/credits', {
    method: 'POST',
    adminToken: ADMIN_TOKEN,
    body: { delta: 5, reason: 'goodwill credit' }
  });
  assert.equal(added.status, 200);
  assert.equal(AdminAdjustResultSchema.safeParse(added.body).success, true);
  assert.equal(added.body.orgId, 'org_credit');
  assert.equal(added.body.balance, 15);
  assert.equal(typeof added.body.ledgerId, 'number');

  const adjustRow = await store.one('SELECT kind, delta, note FROM ledger WHERE id = ?', [added.body.ledgerId]);
  assert.deepEqual(adjustRow, { kind: 'adjust', delta: 5, note: 'goodwill credit' });

  const firstAudit = await store.all(
    `SELECT actor, action, target, meta FROM audit_events
     WHERE action = 'credits.adjust' ORDER BY id`
  );
  assert.equal(firstAudit.length, 1);
  assert.deepEqual(firstAudit[0], {
    actor: 'operator',
    action: 'credits.adjust',
    target: 'org_credit',
    meta: { delta: 5, reason: 'goodwill credit' }
  });

  const removed = await request(base, '/v2/admin/orgs/org_credit/credits', {
    method: 'POST',
    adminToken: ADMIN_TOKEN,
    body: { delta: -3, reason: 'refund correction' }
  });
  assert.equal(removed.status, 200);
  assert.equal(removed.body.balance, 12);

  const balances = await store.one('SELECT SUM(delta) AS balance FROM ledger WHERE org_id = ?', ['org_credit']);
  assert.equal(Number(balances.balance), 12);

  const adjustAudits = await store.all(
    'SELECT meta FROM audit_events WHERE action = \'credits.adjust\' ORDER BY id'
  );
  assert.deepEqual(adjustAudits.map((row) => row.meta), [
    { delta: 5, reason: 'goodwill credit' },
    { delta: -3, reason: 'refund correction' }
  ]);

  const before = {
    ledger: Number((await store.one('SELECT COUNT(*) AS count FROM ledger WHERE org_id = ?', ['org_credit'])).count),
    audit: Number((await store.one('SELECT COUNT(*) AS count FROM audit_events WHERE org_id = ?', ['org_credit'])).count)
  };

  const invalidBodies = [
    { delta: 0, reason: 'zero change' },
    { delta: 1.5, reason: 'fractional' },
    { delta: '5', reason: 'string delta' },
    { delta: 5, reason: 'ab' },
    { delta: 5, reason: '   x   ' },
    { delta: 5, reason: 'valid reason', extra: true }
  ];
  for (const body of invalidBodies) {
    const bad = await request(base, '/v2/admin/orgs/org_credit/credits', {
      method: 'POST',
      adminToken: ADMIN_TOKEN,
      body
    });
    assert.equal(bad.status, 422, JSON.stringify(body));
    assert.match(bad.headers.get('content-type'), /application\/problem\+json/);
    assert.equal(bad.body.code, 'VALIDATION_ERROR');
    assert.equal(bad.body.status, 422);
    assert.equal(bad.body.title, 'Unprocessable Entity');
  }

  const empty = await request(base, '/v2/admin/orgs/org_credit/credits', {
    method: 'POST',
    adminToken: ADMIN_TOKEN,
    body: {}
  });
  assert.equal(empty.status, 422);

  const malformed = await request(base, '/v2/admin/orgs/org_credit/credits', {
    method: 'POST',
    adminToken: ADMIN_TOKEN,
    headers: { 'content-type': 'application/json' },
    body: '{not json'
  });
  assert.equal(malformed.status, 400);
  assert.match(malformed.headers.get('content-type'), /application\/problem\+json/);

  const unknownOrg = await request(base, '/v2/admin/orgs/nope/credits', {
    method: 'POST',
    adminToken: ADMIN_TOKEN,
    body: { delta: 1, reason: 'valid reason' }
  });
  assert.equal(unknownOrg.status, 404);

  const after = {
    ledger: Number((await store.one('SELECT COUNT(*) AS count FROM ledger WHERE org_id = ?', ['org_credit'])).count),
    audit: Number((await store.one('SELECT COUNT(*) AS count FROM audit_events WHERE org_id = ?', ['org_credit'])).count)
  };
  assert.deepEqual(after, before);
});

test('key suspension and reinstatement drive the existing customer auth check', async (t) => {
  const ctx = await setup(t);
  if (!ctx) return;
  const { store, base } = ctx;

  await addOrg(store, { id: 'org_key', name: 'Key Co' });
  const key = await addKey(store, { orgId: 'org_key', name: 'primary', prefix: 'aaaaaaaaaa' });

  const suspended = await request(base, `/v2/admin/keys/${key.id}/status`, {
    method: 'POST',
    adminToken: ADMIN_TOKEN,
    body: { status: 'suspended', reason: 'abuse report' }
  });
  assert.equal(suspended.status, 200);
  assert.equal(AdminKeyStatusResultSchema.safeParse(suspended.body).success, true);
  assert.deepEqual(suspended.body, { id: key.id, status: 'suspended' });

  const row = await store.one('SELECT status, revoked_at FROM api_keys WHERE id = ?', [key.id]);
  assert.equal(row.status, 'suspended');
  assert.ok(row.revoked_at instanceof Date);

  const suspendAudit = await store.one(
    `SELECT actor, action, target, meta FROM audit_events
     WHERE action = 'key.suspend' ORDER BY id DESC LIMIT 1`
  );
  assert.deepEqual(suspendAudit, {
    actor: 'operator',
    action: 'key.suspend',
    target: key.id,
    meta: { status: 'suspended', reason: 'abuse report' }
  });

  // The real auth middleware rejects a non-active key on the customer surface.
  const blocked = await request(base, '/v2/me/credits', { adminToken: key.token });
  assert.equal(blocked.status, 403);
  assert.equal(blocked.body.code, 'KEY_REVOKED');

  const reinstated = await request(base, `/v2/admin/keys/${key.id}/status`, {
    method: 'POST',
    adminToken: ADMIN_TOKEN,
    body: { status: 'active', reason: 'appeal upheld' }
  });
  assert.equal(reinstated.status, 200);
  assert.deepEqual(reinstated.body, { id: key.id, status: 'active' });

  const restored = await store.one('SELECT status, revoked_at FROM api_keys WHERE id = ?', [key.id]);
  assert.equal(restored.status, 'active');
  assert.equal(restored.revoked_at, null);

  const reinstateAudit = await store.one(
    `SELECT actor, action, target, meta FROM audit_events
     WHERE action = 'key.reinstate' ORDER BY id DESC LIMIT 1`
  );
  assert.deepEqual(reinstateAudit, {
    actor: 'operator',
    action: 'key.reinstate',
    target: key.id,
    meta: { status: 'active', reason: 'appeal upheld' }
  });

  const allowed = await request(base, '/v2/me/credits', { adminToken: key.token });
  assert.equal(allowed.status, 200);

  const lifecycleAudits = await store.all(
    `SELECT action FROM audit_events
     WHERE action IN ('key.suspend', 'key.reinstate') ORDER BY id`
  );
  assert.deepEqual(lifecycleAudits.map((row) => row.action), ['key.suspend', 'key.reinstate']);

  const before = Number((await store.one('SELECT COUNT(*) AS count FROM audit_events')).count);

  const badStatus = await request(base, `/v2/admin/keys/${key.id}/status`, {
    method: 'POST',
    adminToken: ADMIN_TOKEN,
    body: { status: 'revoked', reason: 'not a valid status' }
  });
  assert.equal(badStatus.status, 422);

  const badReason = await request(base, `/v2/admin/keys/${key.id}/status`, {
    method: 'POST',
    adminToken: ADMIN_TOKEN,
    body: { status: 'active', reason: 'ab' }
  });
  assert.equal(badReason.status, 422);

  const unknown = await request(base, '/v2/admin/keys/does-not-exist/status', {
    method: 'POST',
    adminToken: ADMIN_TOKEN,
    body: { status: 'suspended', reason: 'valid reason' }
  });
  assert.equal(unknown.status, 404);

  const after = Number((await store.one('SELECT COUNT(*) AS count FROM audit_events')).count);
  assert.equal(after, before);
});

test('admin usage scopes one org or aggregates all orgs, with day as the default bucket', async (t) => {
  const ctx = await setup(t);
  if (!ctx) return;
  const { store, base } = ctx;

  await addOrg(store, { id: 'org_a', name: 'A' });
  await addOrg(store, { id: 'org_b', name: 'B' });
  const keyA = await addKey(store, { orgId: 'org_a', name: 'key-a', prefix: 'aaaaaaaaaa' });
  const keyB = await addKey(store, { orgId: 'org_b', name: 'key-b', prefix: 'bbbbbbbbbb' });

  await addUsage(store, { orgId: 'org_a', keyId: keyA.id, day: day(), endpoint: 'search', calls: 2, credits: 2 });
  await addUsage(store, { orgId: 'org_a', keyId: keyA.id, day: day(-1), endpoint: 'apps.details', calls: 1, credits: 1 });
  await addUsage(store, { orgId: 'org_b', keyId: keyB.id, day: day(), endpoint: 'search', calls: 5, credits: 5 });

  const all = await request(base, '/v2/admin/usage', { adminToken: ADMIN_TOKEN });
  assert.equal(all.status, 200);
  assert.equal(MeUsageSchema.safeParse(all.body).success, true);
  assert.equal(all.body.groupBy, 'day');
  assert.equal(all.body.from, day(-29));
  assert.equal(all.body.to, day());
  assert.deepEqual(all.body.rows, [
    { bucket: day(-1), calls: 1, credits: 1 },
    { bucket: day(), calls: 7, credits: 7 }
  ]);

  const byEndpoint = await request(base, '/v2/admin/usage?org=org_a&groupBy=endpoint', { adminToken: ADMIN_TOKEN });
  assert.equal(byEndpoint.status, 200);
  assert.deepEqual(byEndpoint.body.rows, [
    { bucket: 'apps.details', calls: 1, credits: 1 },
    { bucket: 'search', calls: 2, credits: 2 }
  ]);

  const scopedDays = await request(base, '/v2/admin/usage?org=org_a', { adminToken: ADMIN_TOKEN });
  assert.equal(scopedDays.status, 200);
  assert.deepEqual(scopedDays.body.rows, [
    { bucket: day(-1), calls: 1, credits: 1 },
    { bucket: day(), calls: 2, credits: 2 }
  ]);

  const byKey = await request(base, '/v2/admin/usage?org=org_a&groupBy=key', { adminToken: ADMIN_TOKEN });
  assert.equal(byKey.status, 200);
  assert.deepEqual(byKey.body.rows, [{ bucket: 'key-a', calls: 3, credits: 3 }]);

  const explicitRange = await request(base, `/v2/admin/usage?from=${day(-1)}&to=${day(-1)}`, { adminToken: ADMIN_TOKEN });
  assert.equal(explicitRange.status, 200);
  assert.deepEqual(explicitRange.body.rows, [{ bucket: day(-1), calls: 1, credits: 1 }]);

  const unknownOrg = await request(base, '/v2/admin/usage?org=nope', { adminToken: ADMIN_TOKEN });
  assert.equal(unknownOrg.status, 200);
  assert.deepEqual(unknownOrg.body.rows, []);
  assert.equal(unknownOrg.body.groupBy, 'day');

  for (const query of ['groupBy=minute', 'from=2026-13-01', 'foo=bar', 'org=']) {
    const bad = await request(base, `/v2/admin/usage?${query}`, { adminToken: ADMIN_TOKEN });
    assert.equal(bad.status, 400, query);
    assert.equal(bad.body.code, 'VALIDATION_ERROR', query);
  }

  const inverted = await request(base, '/v2/admin/usage?from=2026-02-01&to=2026-01-01', { adminToken: ADMIN_TOKEN });
  assert.equal(inverted.status, 400);
  assert.equal(inverted.body.code, 'INVALID_RANGE');
});

test('admin health probes upstream live and reports database reachability', async (t) => {
  const ctx = await setup(t);
  if (!ctx) return;
  const { base } = ctx;

  const appProbe = t.mock.method(gplay, 'app', async (opts) => ({ appId: opts.appId }));

  const health = await request(base, '/v2/admin/health', { adminToken: ADMIN_TOKEN });
  assert.equal(health.status, 200);
  assert.equal(AdminHealthSchema.safeParse(health.body).success, true);
  assert.equal(health.body.db, true);
  assert.equal(typeof health.body.uptimeSec, 'number');
  assert.deepEqual(health.body.probe, { ok: true });
  assert.equal(health.body.status, 'ok');
  assert.equal(appProbe.mock.callCount(), 1);
  assert.deepEqual(appProbe.mock.calls[0].arguments, [
    { appId: 'com.google.android.gm', country: 'US', lang: 'en' }
  ]);
});

test('admin health with GPLAY_STORE=off reports db:false and degrades when the live probe fails', async (t) => {
  const ctx = await setup(t);
  if (!ctx) return;
  const { base } = ctx;

  const appProbe = t.mock.method(gplay, 'app', async () => {
    throw new Error('upstream unavailable');
  });
  process.env.GPLAY_STORE = 'off';
  resetStore();

  const health = await request(base, '/v2/admin/health', { adminToken: ADMIN_TOKEN });
  assert.equal(health.status, 200);
  assert.equal(AdminHealthSchema.safeParse(health.body).success, true);
  assert.equal(health.body.db, false);
  assert.deepEqual(health.body.probe, { ok: false });
  assert.equal(health.body.status, 'degraded');
  assert.equal(appProbe.mock.callCount(), 1);
});

test('#229: admin health degrades when the upstream breaker is open, even if the probe succeeds', async (t) => {
  const ctx = await setup(t);
  if (!ctx) return;
  const { base } = ctx;

  resetBreaker();
  const upstreamError = Object.assign(new Error('upstream 503'), { statusCode: 503 });
  for (let i = 0; i < breakerConfig.failureThreshold; i += 1) recordFailure(upstreamError);
  try {
    // The probe bypasses the breaker on purpose; it must not mask the trip.
    t.mock.method(gplay, 'app', async (opts) => ({ appId: opts.appId }));

    const health = await request(base, '/v2/admin/health', { adminToken: ADMIN_TOKEN });
    assert.equal(health.status, 200);
    assert.equal(AdminHealthSchema.safeParse(health.body).success, true);
    assert.equal(health.body.breaker.state, 'open');
    assert.deepEqual(health.body.probe, { ok: true });
    assert.equal(health.body.status, 'degraded',
      'status must not read ok while the upstream breaker is open');
  } finally {
    resetBreaker();
  }
});

test('generated OpenAPI restricts every admin operation to the v2 server', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gplay-oas-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  execFileSync(process.execPath, [path.join(REPO_ROOT, 'scripts/generate-oas.mjs')], {
    cwd: tmp,
    stdio: 'pipe'
  });

  const spec = JSON.parse(fs.readFileSync(path.join(tmp, 'openapi/swagger.json'), 'utf8'));
  const adminPaths = Object.keys(spec.paths).filter((p) => p.startsWith('/admin/')).sort();
  assert.deepEqual(adminPaths, [
    '/admin/health',
    '/admin/keys/:id/status',
    '/admin/orgs',
    '/admin/orgs/:id',
    '/admin/orgs/:id/credits',
    '/admin/orgs/bulk-credits',
    '/admin/overview',
    '/admin/usage',
    '/admin/usage.csv'
  ]);

  for (const adminPath of adminPaths) {
    for (const [method, operation] of Object.entries(spec.paths[adminPath])) {
      assert.deepEqual(
        (operation.servers || []).map((server) => server.url),
        ['/v2'],
        `${method.toUpperCase()} ${adminPath} must resolve only under /v2`
      );
    }
  }

  // The global list still documents both mounts for non-admin operations.
  assert.deepEqual(spec.servers.map((server) => server.url), ['/v2', '/api']);
  assert.equal(Object.hasOwn(spec.paths['/apps/:appId'].get, 'servers'), false);
});

test('deployment docs cover the admin token, console routes and rotation', () => {
  const html = fs.readFileSync(path.join(REPO_ROOT, '..', 'docs/deployment.html'), 'utf8');

  assert.match(html, /GPLAY_ADMIN_TOKEN/);
  assert.match(html, /href="\/docs\/deployment\.html#operator-console"|id="operator-console"/);
  assert.match(html, /<code>\/admin<\/code>/);
  for (const route of [
    '/v2/admin/orgs',
    '/v2/admin/orgs/:id',
    '/v2/admin/orgs/:id/credits',
    '/v2/admin/keys/:id/status',
    '/v2/admin/health',
    '/v2/admin/usage'
  ]) {
    assert.ok(html.includes(route), route);
  }
  assert.match(html, /live upstream probe/i);
  assert.match(html, /Refresh/);
  assert.match(html, /rotat/i);
});

test('/admin serves a token-entry console without embedding the token', async (t) => {
  const ctx = await setup(t);
  if (!ctx) return;
  const { base } = ctx;

  const page = await withoutToken(base, '/admin');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type'), /text\/html/);
  assert.match(page.text, /type="password"/);
  assert.match(page.text, /Admin token/);
  assert.match(page.text, /sessionStorage/);
  assert.equal(page.text.includes(ADMIN_TOKEN), false);
});

test('#229: console org detail renders a per-day usage drilldown from the admin usage endpoint', async (t) => {
  const ctx = await setup(t);
  if (!ctx) return;
  const { base } = ctx;

  const page = await withoutToken(base, '/admin');
  assert.equal(page.status, 200);
  // The panel and its data source, wired into the org detail view.
  assert.match(page.text, /id="usageRows"/);
  assert.match(page.text, /id="usageSummary"/);
  assert.match(page.text, /renderOrgUsage/);
  assert.match(page.text, /\/v2\/admin\/usage\?org=/);
  assert.match(page.text, /groupBy=day/);
});

test('#229: admin usage rejects a repeated (array) org selector instead of aggregating every org', async (t) => {
  const ctx = await setup(t);
  if (!ctx) return;
  const { base } = ctx;

  for (const query of ['org=org_a&org=org_b', 'org[]=org_a&org[]=org_b']) {
    const res = await request(base, `/v2/admin/usage?${query}`, { adminToken: ADMIN_TOKEN });
    assert.equal(res.status, 400, query);
    assert.equal(res.body.code, 'VALIDATION_ERROR', query);
  }
});

// --- SaaS governance: overview, bulk grant, CSV, balance clamp -------------

test('overview aggregates signups, flows, top orgs and low balances', async (t) => {
  const ctx = await setup(t);
  if (!ctx) return;
  const { store, base } = ctx;

  await addOrg(store, { id: 'org_big' });
  await addOrg(store, { id: 'org_small' });
  await addLedger(store, { orgId: 'org_big', kind: 'grant', delta: 5000 });
  await addLedger(store, { orgId: 'org_big', kind: 'debit', delta: -120 });
  await addLedger(store, { orgId: 'org_small', kind: 'grant', delta: 50 });
  await addUsage(store, { orgId: 'org_big', endpoint: 'apps.details', calls: 120, credits: 120 });
  await addUsage(store, { orgId: 'org_small', endpoint: 'search', calls: 50, credits: 50 });
  await store.exec(
    'INSERT INTO anon_daily (ip_hash, day, credits) VALUES (?, ?, ?)',
    ['anonhash', day(), 7]
  );

  const res = await request(base, '/v2/admin/overview', { adminToken: ADMIN_TOKEN });
  assert.equal(res.status, 200);
  assert.equal(res.body.orgsTotal, 2);
  assert.equal(res.body.orgsNew7d, 2);
  assert.equal(res.body.activeOrgs7d, 2);
  assert.equal(res.body.creditsGranted7d, 5050);
  assert.equal(res.body.creditsBurned7d, 120);
  assert.equal(res.body.anonCredits7d, 7);
  assert.equal(res.body.topOrgs7d[0].orgId, 'org_big');
  assert.equal(res.body.topOrgs7d[0].credits, 120);
  assert.equal(res.body.lowBalanceOrgs.length, 1);
  assert.equal(res.body.lowBalanceOrgs[0].orgId, 'org_small');
  assert.equal(res.body.lowBalanceOrgs[0].balance, 50);
});

test('bulk campaign grant is idempotent per campaign and audited', async (t) => {
  const ctx = await setup(t);
  if (!ctx) return;
  const { store, base } = ctx;
  await addOrg(store, { id: 'org_a' });
  await addOrg(store, { id: 'org_b' });

  const body = { delta: 250, reason: 'spring beta bonus', campaign: 'spring-2027' };
  const first = await request(base, '/v2/admin/orgs/bulk-credits', { method: 'POST', adminToken: ADMIN_TOKEN, body });
  assert.equal(first.status, 200);
  assert.deepEqual(first.body, { campaign: 'spring-2027', grantedOrgs: 2, skippedOrgs: 0, totalCredits: 500 });

  const second = await request(base, '/v2/admin/orgs/bulk-credits', { method: 'POST', adminToken: ADMIN_TOKEN, body });
  assert.equal(second.status, 200);
  assert.deepEqual(second.body, { campaign: 'spring-2027', grantedOrgs: 0, skippedOrgs: 2, totalCredits: 0 });

  const balance = await store.one('SELECT COALESCE(SUM(delta),0) AS b FROM ledger WHERE org_id = \'org_a\'');
  assert.equal(Number(balance.b), 250);
  const audits = await store.all('SELECT COUNT(*) AS n FROM audit_events WHERE action = \'credits.bulk_adjust\'');
  assert.equal(Number(audits[0].n), 2);
});

test('usage.csv returns the same report as text/csv', async (t) => {
  const ctx = await setup(t);
  if (!ctx) return;
  const { store, base } = ctx;
  await addOrg(store, { id: 'org_csv' });
  await addUsage(store, { orgId: 'org_csv', endpoint: 'apps.details', calls: 3, credits: 3 });

  const res = await request(base, '/v2/admin/usage.csv?groupBy=endpoint', { adminToken: ADMIN_TOKEN });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/csv/);
  assert.equal(res.text.split('\n')[0], 'bucket,calls,credits');
  assert.match(res.text, /apps\.details,3,3/);
});

test('credit adjustment is clamped at zero balance', async (t) => {
  const ctx = await setup(t);
  if (!ctx) return;
  const { store, base } = ctx;
  await addOrg(store, { id: 'org_clamp' });
  await grantCredits({ orgId: 'org_clamp', credits: 10, requestId: 'seed-clamp' });

  const res = await request(base, '/v2/admin/orgs/org_clamp/credits', {
    method: 'POST',
    adminToken: ADMIN_TOKEN,
    body: { delta: -50, reason: 'clawback too far' }
  });
  assert.equal(res.status, 422);
  assert.equal(res.body.code, 'insufficient_balance');

  const ok = await request(base, '/v2/admin/orgs/org_clamp/credits', {
    method: 'POST',
    adminToken: ADMIN_TOKEN,
    body: { delta: -10, reason: 'exact clawback' }
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.balance, 0);
});
