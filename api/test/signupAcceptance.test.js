'use strict';

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  StepError,
  budgetVerdict,
  debitSummary,
  identityPlan,
  parseArgs,
  parseCharge,
  redact
} from '../scripts/signup-acceptance.mjs';

test('parseArgs: defaults and explicit flags', () => {
  const defaults = parseArgs([]);
  assert.equal(defaults.port, 3399);
  assert.equal(defaults.budget, 120);
  assert.equal(defaults.requireWorkos, false);

  const opts = parseArgs(['--base', 'https://example.test', '--budget=90', '--require-workos', '--app=com.example']);
  assert.equal(opts.base, 'https://example.test');
  assert.equal(opts.budget, 90);
  assert.equal(opts.requireWorkos, true);
  assert.equal(opts.app, 'com.example');
});

test('parseArgs: refuses unknown flags, bad budget and the shared E2E port', () => {
  assert.throws(() => parseArgs(['--nope']), StepError);
  assert.throws(() => parseArgs(['positional']), StepError);
  assert.throws(() => parseArgs(['--budget', '0']), StepError);
  assert.throws(() => parseArgs(['--port', '3000']), /shared E2E port/);
  assert.throws(() => parseArgs(['--port', '70000']), StepError);
  assert.throws(() => parseArgs(['--base']), /needs a value/);
});

test('identityPlan: configured WorkOS vs labelled local fallback vs --require-workos', () => {
  const configured = {
    WORKOS_API_KEY: 'sk_test_x',
    WORKOS_CLIENT_ID: 'client_123',
    WORKOS_COOKIE_PASSWORD: 'x'.repeat(40)
  };
  assert.equal(identityPlan(configured).identity, 'workos');
  assert.equal(identityPlan({}).identity, 'local-cli');
  assert.match(identityPlan({}, { requireWorkos: true }).error, /--require-workos/);
  assert.match(identityPlan({ WORKOS_COOKIE_PASSWORD: 'short' }).error, /32/);
  // A missing API key is not configured even if the other two are present.
  assert.equal(identityPlan({ WORKOS_CLIENT_ID: 'client_1', WORKOS_COOKIE_PASSWORD: 'x'.repeat(40) }).identity, 'local-cli');
});

test('redact masks key-shaped values and session cookies', () => {
  const secret = `gpa_abcdefghij_${'a'.repeat(32)}`;
  const out = redact(`Authorization: Bearer ${secret} wos-session=abc123 sk_abcdef987`);
  assert.ok(!out.includes(secret.slice(16)), 'the secret tail must not survive redaction');
  assert.doesNotMatch(out, /wos-session=abc123/);
  assert.doesNotMatch(out, /sk_abcdef987/);
});

test('budgetVerdict compares, parseCharge parses, debitSummary collapses debits', () => {
  assert.equal(budgetVerdict(42.3, 120).ok, true);
  assert.equal(budgetVerdict(120.1, 120).ok, false);
  assert.equal(budgetVerdict('nope', 120).ok, false);
  assert.equal(parseCharge('1'), 1);
  assert.equal(parseCharge('0'), 0);
  assert.equal(parseCharge('-1'), null);
  assert.equal(parseCharge(null), null);
  assert.deepEqual(debitSummary([{ delta: -1, cost: 1 }, { delta: 5000, cost: 0 }, { delta: -2, cost: 2 }]), { count: 2, credits: 3 });
});
