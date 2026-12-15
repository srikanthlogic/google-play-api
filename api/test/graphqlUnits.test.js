'use strict';

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { countExpensiveRootFields, graphqlCost, maxGraphqlResources, EXPENSIVE_ROOT_FIELDS } from '../lib/graphql/cost.js';
import { documentDepth, maxDepth } from '../lib/graphql/depthLimit.js';
import { sendIde } from '../lib/graphql/ide.js';

// --- cost.js -----------------------------------------------------------------

test('cost: a single expensive root field counts once', () => {
  assert.equal(countExpensiveRootFields('{ app(appId: "x") { title } }'), 1);
});

test('cost: aliases each count (the amplification case)', () => {
  const src = '{ a: app(appId: "x") { title } b: app(appId: "y") { title } c: app(appId: "z") { title } }';
  assert.equal(countExpensiveRootFields(src), 3);
  assert.equal(graphqlCost(src), 3);
});

test('cost: local-only root fields are free; the floor of 2 always applies', () => {
  const src = '{ categories collections }';
  assert.equal(countExpensiveRootFields(src), 0);
  assert.equal(graphqlCost(src), 2);
});

test('cost: fragment spreads expand per spread site', () => {
  const src = `
    { app(appId: "x") { ...F } }
    fragment F on App { title }`;
  assert.equal(countExpensiveRootFields(src), 1);
});

test('cost: unparseable or empty documents fall back to the null count / floor', () => {
  assert.equal(countExpensiveRootFields('not graphql {{{'), null);
  assert.equal(countExpensiveRootFields(''), null);
  assert.equal(countExpensiveRootFields('   '), null);
  assert.equal(graphqlCost('not graphql {{{'), 2);
});

test('cost: every expensive root field name is counted', () => {
  for (const field of EXPENSIVE_ROOT_FIELDS) {
    const src = `{ ${field} }`;
    assert.ok(countExpensiveRootFields(src) >= 1, field);
  }
});

test('maxGraphqlResources defaults to 20 and honours a positive env override', () => {
  const saved = process.env.GRAPHQL_MAX_RESOURCES;
  try {
    delete process.env.GRAPHQL_MAX_RESOURCES;
    assert.equal(maxGraphqlResources(), 20);
    process.env.GRAPHQL_MAX_RESOURCES = '7';
    assert.equal(maxGraphqlResources(), 7);
    process.env.GRAPHQL_MAX_RESOURCES = '-3';
    assert.equal(maxGraphqlResources(), 20);
    process.env.GRAPHQL_MAX_RESOURCES = 'abc';
    assert.equal(maxGraphqlResources(), 20);
  } finally {
    if (saved === undefined) delete process.env.GRAPHQL_MAX_RESOURCES;
    else process.env.GRAPHQL_MAX_RESOURCES = saved;
  }
});

// --- depthLimit.js -----------------------------------------------------------

test('depth: top-level fields count as depth 1', () => {
  assert.equal(documentDepth('{ app { title } }'), 2);
  assert.equal(documentDepth('{ categories }'), 1);
});

test('depth: nesting accumulates one level per field', () => {
  assert.equal(documentDepth('{ a { b { c { d } } } }'), 4);
});

test('depth: fragments and inline fragments are transparent', () => {
  const src = '{ app { ... on App { title } ...F } } fragment F on App { developer }';
  assert.equal(documentDepth(src), 2);
});

test('depth: cyclic fragments terminate instead of recursing forever', () => {
  const src = '{ app { ...A } } fragment A on App { ...B } fragment B on App { ...A }';
  assert.equal(documentDepth(src), 1);
});

test('depth: unparseable documents throw for the caller to handle', () => {
  assert.throws(() => documentDepth('{{{'));
});

test('maxDepth defaults to 10 and honours a positive env override', () => {
  const saved = process.env.GRAPHQL_MAX_DEPTH;
  try {
    delete process.env.GRAPHQL_MAX_DEPTH;
    assert.equal(maxDepth(), 10);
    process.env.GRAPHQL_MAX_DEPTH = '3';
    assert.equal(maxDepth(), 3);
    process.env.GRAPHQL_MAX_DEPTH = '0';
    assert.equal(maxDepth(), 10);
  } finally {
    if (saved === undefined) delete process.env.GRAPHQL_MAX_DEPTH;
    else process.env.GRAPHQL_MAX_DEPTH = saved;
  }
});

// --- ide.js ------------------------------------------------------------------

test('ide: serves the GraphiQL page as cacheable HTML', () => {
  const headers = {};
  const res = {
    setHeader(name, value) { headers[name.toLowerCase()] = value; },
    send(body) { this.body = body; }
  };
  sendIde({}, res);
  assert.match(headers['content-type'], /^text\/html/);
  assert.match(headers['cache-control'], /max-age=3600/);
  assert.match(res.body, /GraphiQL/);
  assert.match(res.body, /\/v2\/graphql/);
});
