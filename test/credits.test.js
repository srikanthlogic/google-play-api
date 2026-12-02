'use strict';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { costFor, COST_TABLE } from '../lib/credits.js';

test('self-service reads are free so a broke customer can still see the balance', () => {
  assert.equal(costFor('GET', '/v2/me/credits'), 0);
  assert.equal(costFor('GET', '/v2/me/usage'), 0);
  assert.equal(costFor('GET', '/v2/me/keys'), 0);
  assert.equal(COST_TABLE.me, 0);
});

test('a reviews page costs a credit and the bulk export costs five', () => {
  assert.equal(costFor('GET', '/v2/apps/com.example/reviews'), 1);
  assert.equal(costFor('GET', '/v2/apps/com.example/reviews/export'), 5);
});

test('unknown paths fall back to the one-credit floor, not zero', () => {
  assert.equal(costFor('GET', '/v2/nothing/here'), COST_TABLE.search);
});
