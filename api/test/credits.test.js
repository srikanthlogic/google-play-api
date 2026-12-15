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

test('logical endpoint names resolve directly from the cost table', () => {
  for (const [name, cost] of Object.entries(COST_TABLE)) {
    assert.equal(costFor(name), cost, name);
  }
  assert.equal(costFor('  categories  '), 0);
});

test('every documented REST path maps to its logical cost key', () => {
  const cases = [
    ['/v2/health', 0],
    ['/v2/healthz', 0],
    ['/v2/readyz', 0],
    ['/api/search?term=x', 1],
    ['/v2/suggest?q=x', 1],
    ['/v2/lists?category=GAME&collection=TOP_SELLING', 1],
    ['/v2/developers/Example%20Dev/', 1],
    ['/v2/graphql', 2],
    ['/v2/me/credits', 0],
    ['/v2/categories', 0],
    ['/v2/collections', 0],
    ['/v2/reviews/export', 5],
    ['/v2/reviews', 1],
    ['/v2/apps/batch', 1],
    ['/v2/apps/com.example', 1],
    ['/v2/apps/com.example/similar', 1],
    ['/v2/apps/com.example/permissions', 1],
    ['/v2/apps/com.example/datasafety', 1],
    ['/v2/apps/com.example/reviews', 1],
    ['/v2/apps/com.example/reviews/export', 5],
    ['/v2/apps/com.example/availability', 1],
    ['/v2/apps/com.example/history', 0],
    ['/v2/apps/com.example/changes', 0]
  ];
  for (const [path, cost] of cases) {
    assert.equal(costFor('GET', path), cost, path);
  }
});

test('path parsing ignores query/hash, version prefixes and case, and floors unknown routes', () => {
  assert.equal(costFor('get', 'V2/Apps/Com.Example/Reviews?score=5#x'), 1);
  assert.equal(costFor('GET', '/api/v1/v2/apps/com.example/reviews'), 1);
  assert.equal(costFor('GET', '/v2'), 1);
  assert.equal(costFor('GET', '/v2/apps'), 1);
  assert.equal(costFor('GET', '/v2/apps/com.example/unknown'), 1);
  assert.equal(costFor('GET', '/v2/reviews'), 1);
  assert.equal(costFor('GET', 'https://ignored.example/v2/categories'), 1);
  assert.equal(costFor('', ''), 1);
  assert.equal(costFor(), 1);
});

test('a path passed as the method argument is resolved when it is not a logical key', () => {
  assert.equal(costFor('/v2/apps/com.example'), 1);
  assert.equal(costFor('/v2/categories'), 0);
  assert.equal(costFor('/v2/apps/com.example/reviews/export'), 5);
});
