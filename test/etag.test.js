'use strict';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import { etagMiddleware } from '../lib/middleware/etag.js';

function harness(method = 'GET', statusCode = 200) {
  const headers = new Map();
  const res = {
    statusCode,
    sent: null,
    getHeader(name) { return headers.get(name.toLowerCase()); },
    setHeader(name, value) { headers.set(name.toLowerCase(), value); },
    send(body) { this.sent = body; return this; }
  };
  const req = { method };
  let nextCalled = false;
  etagMiddleware(req, res, () => { nextCalled = true; });
  return { req, res, headers, nextCalled: () => nextCalled };
}

const expectedTag = (body) => `"${createHash('sha256').update(Buffer.from(body, 'utf8')).digest('hex')}"`;

test('installs the wrapper and calls next', () => {
  const { res, nextCalled } = harness();
  assert.equal(nextCalled(), true);
  res.send('hello');
  assert.equal(res.sent, 'hello');
});

test('stamps a strong SHA-256 ETag on successful GET string bodies', () => {
  const { res, headers } = harness('GET', 200);
  res.send('{"a":1}');
  assert.equal(headers.get('etag'), expectedTag('{"a":1}'));
});

test('identical bodies get identical validators regardless of route', () => {
  const a = harness('GET', 200);
  a.res.send('same-bytes');
  const b = harness('GET', 200);
  b.res.send('same-bytes');
  assert.equal(a.headers.get('etag'), b.headers.get('etag'));
});

test('HEAD responses are tagged too', () => {
  const { res, headers } = harness('HEAD', 200);
  res.send('body');
  assert.equal(headers.get('etag'), expectedTag('body'));
});

test('POST responses are never tagged', () => {
  const { res, headers } = harness('POST', 201);
  res.send('created');
  assert.equal(headers.get('etag'), undefined);
});

test('error statuses are never tagged', () => {
  for (const status of [400, 404, 500]) {
    const { res, headers } = harness('GET', status);
    res.send('nope');
    assert.equal(headers.get('etag'), undefined, `status ${status}`);
  }
});

test('204/205 carry no ETag', () => {
  for (const status of [204, 205]) {
    const { res, headers } = harness('GET', status);
    res.send('');
    assert.equal(headers.get('etag'), undefined, `status ${status}`);
  }
});

test('an existing ETag is preserved, never overwritten', () => {
  const { res, headers } = harness('GET', 200);
  res.setHeader('ETag', '"upstream-tag"');
  res.send('hello');
  assert.equal(headers.get('etag'), '"upstream-tag"');
});

test('non-string/non-Buffer bodies pass through untagged', () => {
  const { res, headers } = harness('GET', 200);
  res.send({ a: 1 });
  assert.equal(headers.get('etag'), undefined);
  assert.deepEqual(res.sent, { a: 1 });
});

test('Buffer bodies are hashed over their raw bytes', () => {
  const { res, headers } = harness('GET', 200);
  const buf = Buffer.from([0x00, 0xff, 0x10]);
  res.send(buf);
  assert.equal(headers.get('etag'), `"${createHash('sha256').update(buf).digest('hex')}"`);
});
