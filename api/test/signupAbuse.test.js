'use strict';

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createSchema, skipWithoutDb } from './helpers/db.js';
import { getStore, resetStore } from '../lib/store/index.js';
import {
  ProvisionCapError,
  domainHashForEmail,
  keyCreateDailyCap,
  provisionOrgForWorkosUser,
  signupDomainDailyCap,
  signupIpDailyCap
} from '../lib/provision.js';
import { secondsUntilUtcMidnight } from '../lib/workosRoutes.js';

process.env.XLM_ADDRESS = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB4VL';

async function schema(t) {
  if (skipWithoutDb(t)) return null;
  const ctx = await createSchema('abuse');
  const savedDb = process.env.DATABASE_URL;
  process.env.DATABASE_URL = ctx.url;
  resetStore();
  const store = getStore();
  await store.migrate();
  t.after(async () => {
    await store.close();
    resetStore();
    if (savedDb === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = savedDb;
    await ctx.drop();
  });
  return { store, drop: ctx.drop };
}

function withEnv(vars) {
  const saved = {};
  for (const [k, v] of Object.entries(vars)) {
    saved[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  return () => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
}

test('cap defaults are documented numbers and env-tunable', () => {
  assert.equal(signupIpDailyCap({}), 5);
  assert.equal(signupDomainDailyCap({}), 10);
  assert.equal(keyCreateDailyCap({}), 10);
  assert.equal(signupIpDailyCap({ SIGNUP_IP_DAILY_CAP: '2' }), 2);
  assert.equal(signupDomainDailyCap({ SIGNUP_DOMAIN_DAILY_CAP: '3' }), 3);
  assert.equal(keyCreateDailyCap({ KEY_CREATE_DAILY_CAP: '4' }), 4);
  assert.equal(signupIpDailyCap({ SIGNUP_IP_DAILY_CAP: '0' }), 5);
});

test('email domains are hashed with the IP salt, never stored raw', () => {
  const saved = process.env.GPLAY_IP_SALT;
  process.env.GPLAY_IP_SALT = 'test-salt';
  try {
    const a = domainHashForEmail('Someone@Example.COM');
    const b = domainHashForEmail('other@example.com');
    assert.ok(a.startsWith('domain:'));
    assert.equal(a, b);
    assert.ok(!a.includes('example'));
    assert.notEqual(a, domainHashForEmail('x@other.com'));
    assert.equal(domainHashForEmail('no-at-sign'), null);
    assert.equal(domainHashForEmail(''), null);
  } finally {
    if (saved === undefined) delete process.env.GPLAY_IP_SALT;
    else process.env.GPLAY_IP_SALT = saved;
  }
});

test('the per-network cap refuses a second org and writes an audit row with the hashed network', async (t) => {
  const ctx = await schema(t);
  if (!ctx) return;
  const restore = withEnv({ SIGNUP_IP_DAILY_CAP: '1', SIGNUP_DOMAIN_DAILY_CAP: '10' });
  t.after(restore);

  await provisionOrgForWorkosUser({ workosUserId: 'user_1', ipHash: 'iphash_aaa', email: 'a@one.test' });
  await assert.rejects(
    provisionOrgForWorkosUser({ workosUserId: 'user_2', ipHash: 'iphash_aaa', email: 'b@two.test' }),
    (err) => err instanceof ProvisionCapError && err.kind === 'network' && err.status === 429
  );

  const audit = await ctx.store.all('SELECT * FROM audit_events WHERE action = \'signup.cap_refused\'');
  assert.equal(audit.length, 1);
  assert.equal(audit[0].org_id, null);
  assert.equal(audit[0].target, 'network');
  const meta = typeof audit[0].meta === 'string' ? JSON.parse(audit[0].meta) : audit[0].meta;
  assert.equal(meta.ipHash, 'iphash_aaa');
  assert.match(meta.domainHash, /^domain:/);
});

test('the per-domain burst cap refuses a second org from a different network on the same domain', async (t) => {
  const ctx = await schema(t);
  if (!ctx) return;
  const restore = withEnv({ SIGNUP_IP_DAILY_CAP: '10', SIGNUP_DOMAIN_DAILY_CAP: '1', GPLAY_IP_SALT: 's' });
  t.after(restore);

  await provisionOrgForWorkosUser({ workosUserId: 'user_1', ipHash: 'ip_1', email: 'a@farm.example' });
  await assert.rejects(
    provisionOrgForWorkosUser({ workosUserId: 'user_2', ipHash: 'ip_2', email: 'b@farm.example' }),
    (err) => err instanceof ProvisionCapError && err.kind === 'domain'
  );
  // A different domain on a fresh network is still allowed.
  await provisionOrgForWorkosUser({ workosUserId: 'user_3', ipHash: 'ip_3', email: 'c@other.example' });

  const audit = await ctx.store.all('SELECT * FROM audit_events WHERE action = \'signup.cap_refused\'');
  assert.equal(audit.length, 1);
  assert.equal(audit[0].target, 'domain');
});

test('concurrent first logins from one network cannot exceed the cap', async (t) => {
  const ctx = await schema(t);
  if (!ctx) return;
  const restore = withEnv({ SIGNUP_IP_DAILY_CAP: '1', SIGNUP_DOMAIN_DAILY_CAP: '10' });
  t.after(restore);

  const results = await Promise.allSettled([
    provisionOrgForWorkosUser({ workosUserId: 'user_c1', ipHash: 'ip_race', email: 'c1@x.test' }),
    provisionOrgForWorkosUser({ workosUserId: 'user_c2', ipHash: 'ip_race', email: 'c2@x.test' })
  ]);
  const fulfilled = results.filter((r) => r.status === 'fulfilled');
  const rejected = results.filter((r) => r.status === 'rejected');
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.ok(rejected[0].reason instanceof ProvisionCapError);
  const row = await ctx.store.one(
    'SELECT count FROM provision_daily WHERE ip_hash = \'ip_race\''
  );
  assert.equal(Number(row.count), 1);
});

test('Retry-After is a positive whole-second count to UTC midnight (<= 86400)', () => {
  const noon = new Date('2026-12-15T12:00:00Z');
  assert.equal(secondsUntilUtcMidnight(noon), 12 * 3600);
  assert.ok(secondsUntilUtcMidnight(new Date('2026-12-15T23:59:59Z')) >= 1);
  assert.ok(secondsUntilUtcMidnight(new Date('2026-12-15T00:00:00Z')) <= 86400);
});
