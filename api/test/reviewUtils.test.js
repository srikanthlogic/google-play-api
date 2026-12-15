'use strict';

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { processReviews } from '../lib/reviewUtils.js';

const review = (overrides = {}) => ({
  id: 'r1',
  userName: 'John Doe',
  userImage: 'https://img.example.com/john.png',
  date: '2026-01-02T03:04:05Z',
  _url: 'internal-url',
  _replyText: 'internal-reply',
  _replyDate: 'internal-date',
  replyText: 'Thanks John Doe, glad you liked Doe app',
  replyDate: '2026-01-03T00:00:00Z',
  score: 5,
  text: 'Great app',
  ...overrides
});

const wrap = (data, token = 'tok') => ({ data, nextPaginationToken: token });

test('userdata=false strips identity fields and trims date to YYYY-MM-DD', () => {
  const out = processReviews(wrap([review()]), false, false);
  const [r] = out.data;
  assert.equal(r.userName, undefined);
  assert.equal(r.userImage, undefined);
  assert.equal(r._url, undefined);
  assert.equal(r.date, '2026-01-02');
  assert.equal(r.score, 5);
});

test('userdata=false + replies=false strips developer replies entirely', () => {
  const out = processReviews(wrap([review()]), false, false);
  assert.equal(out.data[0].replyText, undefined);
  assert.equal(out.data[0].replyDate, undefined);
});

test('userdata=false + replies=true redacts the reviewer name in reply text', () => {
  const out = processReviews(wrap([review()]), false, true);
  const [r] = out.data;
  assert.equal(r.userName, undefined);
  assert.match(r.replyText, /\[REDACTED_USER\]/);
  assert.doesNotMatch(r.replyText, /John/);
  assert.equal(r.replyDate, '2026-01-03T00:00:00Z');
});

test('userdata=true + replies=false keeps identity and public reply text, drops internals', () => {
  // Contract codified by test/index.test.js ('reviews with userdata=true
  // keeps user fields, drops reply internals'): asking for userdata keeps
  // the public replyText/replyDate; only the scraper-internal _replyText /
  // _replyDate / _url fields are stripped on this path.
  const out = processReviews(wrap([review()]), true, false);
  const [r] = out.data;
  assert.equal(r.userName, 'John Doe');
  assert.equal(r.userImage, 'https://img.example.com/john.png');
  assert.equal(r._url, undefined);
  assert.equal(r._replyText, undefined);
  assert.equal(r._replyDate, undefined);
  assert.equal(r.replyText, 'Thanks John Doe, glad you liked Doe app');
  assert.equal(r.date, '2026-01-02');
});

test('userdata=true + replies=true keeps identity and reply text verbatim', () => {
  const out = processReviews(wrap([review()]), true, true);
  const [r] = out.data;
  assert.equal(r.userName, 'John Doe');
  assert.match(r.replyText, /John Doe/);
  assert.equal(r._url, undefined);
});

test('null nextPaginationToken normalizes to empty string; other values untouched', () => {
  assert.equal(processReviews(wrap([review()], null), true, true).nextPaginationToken, '');
  assert.equal(processReviews(wrap([review()], 'abc'), true, true).nextPaginationToken, 'abc');
});

test('redaction escapes regex metacharacters in names', () => {
  const out = processReviews(
    wrap([review({ userName: 'A.B (test)', replyText: 'hi A.B (test) and AxB' })]),
    false,
    true
  );
  const [r] = out.data;
  assert.match(r.replyText, /hi \[REDACTED_USER\]/);
  assert.match(r.replyText, /AxB/);
});
