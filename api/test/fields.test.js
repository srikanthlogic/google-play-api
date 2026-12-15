'use strict';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appSchema } from '@mradex77/google-play-scraper';
import { APP_FIELDS, parseFields, projectFields } from '../lib/fields.js';

// Sync contract (see lib/fields.js): the ?fields= whitelist must mirror the
// installed scraper's App schema exactly. This file deliberately does NOT
// mock the scraper module — it reads the real package's exported schema, so
// a scraper upgrade that adds/renames an App field fails here until
// APP_FIELDS is updated in the same PR.
test('APP_FIELDS mirrors the scraper appSchema keys exactly', () => {
  const scraperKeys = Object.keys(appSchema.shape).sort();
  assert.deepEqual([...APP_FIELDS].sort(), scraperKeys);
});

test('parseFields trims, drops empties and dedupes', () => {
  assert.deepEqual(parseFields(' title , score ,,title '), { fields: ['title', 'score'] });
});

test('parseFields rejects empty and non-string input', () => {
  assert.match(parseFields('').error, /comma-separated/);
  assert.match(parseFields('   ').error, /comma-separated/);
  assert.match(parseFields(undefined).error, /comma-separated/);
  assert.match(parseFields(42).error, /comma-separated/);
});

test('parseFields rejects unknown fields and lists the whitelist', () => {
  const { error } = parseFields('title,nope');
  assert.match(error, /unknown field\(s\): nope/);
  assert.match(error, /Valid fields: appId, title/);
});

test('projectFields is presence-based (nulls and falsy values survive)', () => {
  const source = { title: 'App', score: 0, free: false, summary: null, extra: 'x' };
  assert.deepEqual(
    projectFields(source, ['title', 'score', 'free', 'summary', 'missing']),
    { title: 'App', score: 0, free: false, summary: null }
  );
});
