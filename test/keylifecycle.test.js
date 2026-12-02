'use strict';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { EventEmitter } from 'node:events';

import { getStore, resetStore } from '../lib/store/index.js';
import { createSchema, skipWithoutDb } from './helpers/db.js';
import { authenticate } from '../lib/middleware/auth.js';

const run = promisify(execFile);
const CLI = fileURLToPath(new URL('../scripts/apikey.mjs', import.meta.url));

function cli(url, args) {
  return run(process.execPath, [CLI, ...args], {
    env: { ...process.env, DATABASE_URL: url, GPLAY_STORE: 'postgres' }
  });
}

/** Turn the CLI's `key=value` line output into an object. */
function envelope(stdout) {
  const entries = stdout.trim().split('\n').filter(Boolean).map((line) => {
    const eq = line.indexOf('=');
    return [line.slice(0, eq), line.slice(eq + 1)];
  });
  return Object.fromEntries(entries);
}

async function freshStore(t) {
  if (skipWithoutDb(t)) return undefined;
  const schema = await createSchema('keylife');
  const saved = process.env.DATABASE_URL;
  process.env.DATABASE_URL = schema.url;
  delete process.env.GPLAY_STORE;
  resetStore();

  const store = getStore();
  await store.migrate();

  t.after(async () => {
    await store.close();
    resetStore();
    delete process.env.GPLAY_AUTH_MODE;
    if (saved === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = saved;
    await schema.drop();
  });
  return { store, url: schema.url };
}

async function createKey(url, name, extra = []) {
  const { stdout } = await cli(url, [
    'create', '--org', 'acme', '--name', name, ...extra
  ]);
  return envelope(stdout);
}

function fakeRes() {
  return Object.assign(new EventEmitter(), {
    statusCode: 200,
    headers: {},
    body: undefined,
    set(name, value) {
      this.headers[name] = value;
      return this;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    }
  });
}

function fakeReq({ path = '/v2/apps/com.example', headers = {}, ip = '203.0.113.7' } = {}) {
  const lowered = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    path,
    ip,
    body: {},
    get(name) {
      return lowered[String(name).toLowerCase()];
    }
  };
}

async function runMiddleware(middleware, req) {
  const res = fakeRes();
  let nextError;
  let nextCalled = false;
  await middleware(req, res, (err) => {
    nextCalled = true;
    nextError = err;
  });
  return { res, nextCalled, nextError };
}

function bearer(key) {
  return { headers: { authorization: `Bearer ${key}` } };
}

test('rotate issues a replacement and leaves the old key active in a grace window', async (t) => {
  const ctx = await freshStore(t);
  if (!ctx) return;
  const { store, url } = ctx;

  const created = await createKey(url, 'ci-1');
  const oldRow = await store.one(
    'SELECT id, org_id, name, status, rotated_from, grace_until FROM api_keys WHERE prefix = ?',
    [created.prefix]
  );
  assert.equal(oldRow.status, 'active');
  assert.equal(oldRow.rotated_from, null);
  assert.equal(oldRow.grace_until, null);

  const before = Date.now();
  const rotated = envelope((await cli(url, [
    'rotate', '--prefix', created.prefix, '--grace-hours', '1'
  ])).stdout);
  const after = Date.now();

  assert.ok(rotated.key.startsWith('gpa_'));
  assert.equal(rotated.org, 'acme');
  assert.ok(rotated.prefix);
  assert.ok(rotated.last4);
  assert.ok(rotated.graceUntil);

  const graceAt = Date.parse(rotated.graceUntil);
  assert.ok(Number.isFinite(graceAt));
  assert.ok(graceAt >= before + 60 * 60 * 1000 - 1000);
  assert.ok(graceAt <= after + 60 * 60 * 1000 + 1000);

  const oldAfter = await store.one(
    'SELECT id, status, grace_until FROM api_keys WHERE id = ?',
    [oldRow.id]
  );
  assert.equal(oldAfter.status, 'active');
  assert.equal(new Date(oldAfter.grace_until).getTime(), graceAt);

  const newRow = await store.one(
    `SELECT id, org_id, name, status, rotated_from, grace_until
     FROM api_keys WHERE prefix = ?`,
    [rotated.prefix]
  );
  assert.equal(newRow.rotated_from, oldRow.id);
  assert.equal(newRow.org_id, oldRow.org_id);
  assert.equal(newRow.name, `${oldRow.name} (rotated)`);
  assert.equal(newRow.status, 'active');
  assert.equal(newRow.grace_until, null);

  process.env.GPLAY_AUTH_MODE = 'required';
  const oldRequest = fakeReq(bearer(created.key));
  const oldAuth = await runMiddleware(authenticate(), oldRequest);
  assert.equal(oldAuth.nextCalled, true);
  assert.equal(oldRequest.auth.keyId, oldRow.id);
  assert.equal(oldRequest.auth.graceUntil, rotated.graceUntil);

  const newRequest = fakeReq(bearer(rotated.key));
  const newAuth = await runMiddleware(authenticate(), newRequest);
  assert.equal(newAuth.nextCalled, true);
  assert.equal(newRequest.auth.keyId, newRow.id);
  assert.equal(newRequest.auth.graceUntil, undefined);
});

test('revoke takes effect on the next request, well inside five seconds', async (t) => {
  const ctx = await freshStore(t);
  if (!ctx) return;
  const { url } = ctx;

  const created = await createKey(url, 'ci-revoke');
  process.env.GPLAY_AUTH_MODE = 'required';

  const first = await runMiddleware(authenticate(), fakeReq(bearer(created.key)));
  assert.equal(first.nextCalled, true);

  const started = Date.now();
  await cli(url, ['revoke', '--prefix', created.prefix]);
  const second = await runMiddleware(authenticate(), fakeReq(bearer(created.key)));
  const elapsed = Date.now() - started;

  assert.equal(second.nextCalled, false);
  assert.equal(second.res.statusCode, 403);
  assert.equal(second.res.body.code, 'KEY_REVOKED');
  assert.ok(elapsed < 5000, `revocation took ${elapsed}ms`);
});

test('a key past grace_until is rejected with KEY_EXPIRED', async (t) => {
  const ctx = await freshStore(t);
  if (!ctx) return;
  const { store, url } = ctx;

  const created = await createKey(url, 'ci-expired');
  const row = await store.one('SELECT id FROM api_keys WHERE prefix = ?', [created.prefix]);
  await store.exec(
    'UPDATE api_keys SET grace_until = ? WHERE id = ?',
    [new Date(Date.now() - 60 * 1000).toISOString(), row.id]
  );

  process.env.GPLAY_AUTH_MODE = 'required';
  const expired = await runMiddleware(authenticate(), fakeReq(bearer(created.key)));

  assert.equal(expired.nextCalled, false);
  assert.equal(expired.res.statusCode, 401);
  assert.equal(expired.res.body.code, 'KEY_EXPIRED');

  // The grace window does not change the row's status; auth enforces the clock.
  const stillActive = await store.one('SELECT status FROM api_keys WHERE id = ?', [row.id]);
  assert.equal(stillActive.status, 'active');
});

test('a per-key allowlist is stored and enforced for IPv4 and IPv6', async (t) => {
  const ctx = await freshStore(t);
  if (!ctx) return;
  const { store, url } = ctx;

  const pinned = await createKey(url, 'ci-pinned', [
    '--allow-cidr', '10.0.0.0/8',
    '--allow-cidr', '2001:db8::/32'
  ]);
  const stored = await store.one(
    'SELECT ip_allowlist FROM api_keys WHERE prefix = ?',
    [pinned.prefix]
  );
  assert.deepEqual(stored.ip_allowlist, ['10.0.0.0/8', '2001:db8::/32']);

  process.env.GPLAY_AUTH_MODE = 'required';

  const v4 = await runMiddleware(authenticate(), fakeReq({ ...bearer(pinned.key), ip: '10.2.3.4' }));
  assert.equal(v4.nextCalled, true);

  const v6 = await runMiddleware(authenticate(), fakeReq({ ...bearer(pinned.key), ip: '2001:db8::1' }));
  assert.equal(v6.nextCalled, true);

  const blocked = await runMiddleware(authenticate(), fakeReq({ ...bearer(pinned.key), ip: '192.0.2.10' }));
  assert.equal(blocked.nextCalled, false);
  assert.equal(blocked.res.statusCode, 403);
  assert.equal(blocked.res.body.code, 'IP_NOT_ALLOWED');

  const open = await createKey(url, 'ci-open');
  const openRow = await store.one(
    'SELECT ip_allowlist FROM api_keys WHERE prefix = ?',
    [open.prefix]
  );
  assert.equal(openRow.ip_allowlist, null);
});

test('create, grant, rotate and revoke each append one audit event', async (t) => {
  const ctx = await freshStore(t);
  if (!ctx) return;
  const { store, url } = ctx;

  const created = await createKey(url, 'ci-audit');
  const createdKey = await store.one(
    'SELECT id, org_id FROM api_keys WHERE prefix = ?',
    [created.prefix]
  );
  await cli(url, ['grant', '--org', 'acme', '--credits', '5']);
  const rotated = envelope((await cli(url, [
    'rotate', '--prefix', created.prefix
  ])).stdout);
  const rotatedKey = await store.one(
    'SELECT id FROM api_keys WHERE prefix = ?',
    [rotated.prefix]
  );
  await cli(url, ['revoke', '--prefix', rotated.prefix]);

  const rows = await store.all(
    'SELECT actor, action, target, meta FROM audit_events ORDER BY id'
  );
  assert.deepEqual(rows.map((row) => row.action), ['create', 'grant', 'rotate', 'revoke']);
  assert.ok(rows.every((row) => row.actor === 'cli'));

  assert.equal(rows[0].target, createdKey.id);
  assert.deepEqual(rows[0].meta, {
    name: 'ci-audit',
    prefix: created.prefix,
    allowlist: null
  });

  assert.equal(rows[1].target, createdKey.org_id);
  assert.deepEqual(rows[1].meta, { name: null, prefix: null, allowlist: null });

  assert.equal(rows[2].target, rotatedKey.id);
  assert.deepEqual(rows[2].meta, {
    name: 'ci-audit (rotated)',
    prefix: rotated.prefix,
    allowlist: null
  });

  assert.equal(rows[3].target, rotatedKey.id);
  assert.deepEqual(rows[3].meta, {
    name: 'ci-audit (rotated)',
    prefix: rotated.prefix,
    allowlist: null
  });
});

test('rotate refuses revoked keys and grace windows outside 0..168 hours', async (t) => {
  const ctx = await freshStore(t);
  if (!ctx) return;
  const { url } = ctx;

  const created = await createKey(url, 'ci-refuse');
  await cli(url, ['revoke', '--prefix', created.prefix]);

  await assert.rejects(
    () => cli(url, ['rotate', '--prefix', created.prefix]),
    (err) => /cannot rotate a revoked key/.test(err.stderr || err.message)
  );
  await assert.rejects(
    () => cli(url, ['rotate', '--prefix', created.prefix, '--grace-hours', '169']),
    (err) => /between 0 and 168/.test(err.stderr || err.message)
  );
  await assert.rejects(
    () => cli(url, ['rotate', '--prefix', created.prefix, '--grace-hours', '-1']),
    (err) => /between 0 and 168/.test(err.stderr || err.message)
  );
});

test('create and rotate reject malformed allowlist entries', async (t) => {
  const ctx = await freshStore(t);
  if (!ctx) return;
  const { url } = ctx;

  await assert.rejects(
    () => createKey(url, 'ci-bad-cidr', ['--allow-cidr', '10.0.0.0/33']),
    (err) => /invalid CIDR/.test(err.stderr || err.message)
  );

  const created = await createKey(url, 'ci-good-cidr');
  await assert.rejects(
    () => cli(url, ['rotate', '--prefix', created.prefix, '--allow-cidr', 'not-a-cidr']),
    (err) => /invalid CIDR/.test(err.stderr || err.message)
  );
});
