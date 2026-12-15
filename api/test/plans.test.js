'use strict';

import { test } from 'node:test';
import assert from 'node:assert/strict';

import PLANS, { getPlan, DEFAULT_PLAN } from '../lib/plans.js';

test('catalogue has free/pro/scale with ascending ceilings', () => {
  for (const name of ['free', 'pro', 'scale']) {
    assert.ok(PLANS[name], name);
    for (const field of ['rpm', 'weeklyCredits', 'balanceCap', 'maxKeys']) {
      assert.ok(Number.isFinite(PLANS[name][field]) && PLANS[name][field] > 0, `${name}.${field}`);
    }
  }
  assert.ok(PLANS.free.rpm < PLANS.pro.rpm && PLANS.pro.rpm < PLANS.scale.rpm);
  assert.ok(PLANS.free.weeklyCredits < PLANS.pro.weeklyCredits);
  assert.ok(PLANS.free.maxKeys < PLANS.pro.maxKeys);
  for (const plan of Object.values(PLANS)) {
    assert.ok(plan.balanceCap >= plan.weeklyCredits);
  }
});

test('plans are frozen against mutation', () => {
  assert.ok(Object.isFrozen(PLANS));
  assert.ok(Object.isFrozen(PLANS.free));
});

test('getPlan resolves names case-insensitively and trims', () => {
  assert.equal(getPlan('pro'), PLANS.pro);
  assert.equal(getPlan('PRO'), PLANS.pro);
  assert.equal(getPlan('  Scale '), PLANS.scale);
});

test('getPlan falls back to the default plan for unknown/missing names', () => {
  assert.equal(DEFAULT_PLAN, 'free');
  assert.equal(getPlan('enterprise'), PLANS.free);
  assert.equal(getPlan(''), PLANS.free);
  assert.equal(getPlan(undefined), PLANS.free);
  assert.equal(getPlan(null), PLANS.free);
});
