'use strict';

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { ProvisionCapError, signupIpDailyCap } from '../lib/provision.js';
import { createSchema, skipWithoutDb } from './helpers/db.js';

test('signupIpDailyCap defaults to 5 and honours a positive env override', () => {
  assert.equal(signupIpDailyCap({}), 5);
  assert.equal(signupIpDailyCap({ SIGNUP_IP_DAILY_CAP: '12' }), 12);
  assert.equal(signupIpDailyCap({ SIGNUP_IP_DAILY_CAP: '0' }), 5);
  assert.equal(signupIpDailyCap({ SIGNUP_IP_DAILY_CAP: '-1' }), 5);
  assert.equal(signupIpDailyCap({ SIGNUP_IP_DAILY_CAP: 'nope' }), 5);
});

test('ProvisionCapError carries the stable code, status and message', () => {
  const err = new ProvisionCapError('hash123');
  assert.ok(err instanceof Error);
  assert.equal(err.code, 'SIGNUP_CAP_EXCEEDED');
  assert.equal(err.status, 429);
  assert.equal(err.ipHash, 'hash123');
  assert.match(err.message, /cap exceeded/);
});

test('provisioning is idempotent, grants once and enforces the IP daily cap', async (t) => {
  if (skipWithoutDb(t)) return;
  const schema = await createSchema('provision');
  const savedUrl = process.env.DATABASE_URL;
  const savedCap = process.env.SIGNUP_IP_DAILY_CAP;
  process.env.DATABASE_URL = schema.url;
  process.env.SIGNUP_IP_DAILY_CAP = '2';
  delete process.env.GPLAY_STORE;

  const { getStore, resetStore } = await import('../lib/store/index.js');
  const { provisionOrgForWorkosUser, suspendOrgKeysForWorkosUser, removeWorkosMembership } =
    await import('../lib/provision.js');

  t.after(async () => {
    const store = getStore();
    await store.close();
    resetStore();
    if (savedUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = savedUrl;
    if (savedCap === undefined) delete process.env.SIGNUP_IP_DAILY_CAP;
    else process.env.SIGNUP_IP_DAILY_CAP = savedCap;
    await schema.drop();
  });

  const store = getStore();
  await store.migrate();

  const first = await provisionOrgForWorkosUser({ workosUserId: 'user_a', ipHash: 'iphash1' });
  assert.equal(first.created, true);
  assert.equal(first.plan, 'free');
  assert.ok(first.orgId.startsWith('org_'));

  const again = await provisionOrgForWorkosUser({ workosUserId: 'user_a', ipHash: 'iphash1' });
  assert.equal(again.created, false);
  assert.equal(again.orgId, first.orgId);

  // exactly one org + one first-week grant despite the second call
  const orgs = await store.all('SELECT id FROM orgs');
  assert.equal(orgs.length, 1);
  const ledger = await store.all('SELECT delta FROM ledger WHERE org_id = ?', [first.orgId]);
  assert.equal(ledger.length, 1);
  assert.equal(Number(ledger[0].delta), 5000);

  // two more provisions from the same IP fit the cap of 2 already used by
  // user_a (count=1) + one more; the next must be rejected
  await provisionOrgForWorkosUser({ workosUserId: 'user_b', ipHash: 'iphash1' });
  await assert.rejects(
    provisionOrgForWorkosUser({ workosUserId: 'user_c', ipHash: 'iphash1' }),
    (err) => err instanceof ProvisionCapError
  );

  // suspend is a no-op for unknown users and returns the org otherwise
  assert.equal(await suspendOrgKeysForWorkosUser('user_unknown'), null);
  assert.equal(await suspendOrgKeysForWorkosUser('user_a'), first.orgId);

  // removing the last member suspends the org's keys (already suspended -> ok)
  assert.equal(await removeWorkosMembership('user_a'), first.orgId);
  assert.equal(await removeWorkosMembership('user_a'), null);
});
