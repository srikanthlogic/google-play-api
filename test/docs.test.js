'use strict';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const readDoc = (name) => readFileSync(new URL('../docs/' + name, import.meta.url), 'utf8');

const normalize = (value) => value.replace(/\s+/g, ' ').trim();

// Strip tags and decode the few entities used in docs prose so assertions stay
// whitespace/HTML tolerant without pulling in an HTML-parser dependency.
const asText = (html) => normalize(html
  .replace(/<[^>]*>/g, ' ')
  .replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>')
  .replace(/&amp;/g, '&'));

test('#225 roadmap marks ETag conditional requests shipped on the implementation date', () => {
  const roadmap = readDoc('roadmap.html');
  const items = [...roadmap.matchAll(/<li\b[^>]*>[\s\S]*?<\/li>/gi)].map((m) => m[0]);
  const etagItems = items.filter((item) => /ETag/i.test(item));
  assert.equal(etagItems.length, 1, 'roadmap must have exactly one ETag item (no stale duplicate)');

  const item = etagItems[0];
  assert.match(asText(item), /shipped/i, 'ETag item must carry a shipped marker');
  assert.match(item, /<time\b[^>]*\bdatetime=["']2026-12-10["'][^>]*>\s*2026-12-10\s*<\/time>/i,
    'ETag item must be dated 2026-12-10 (the #218 implementation date)');
});

const etagSection = (html) => {
  const match = html.match(/<h2[^>]*>\s*Conditional requests \(ETag\)\s*<\/h2>([\s\S]*?)(?=<h2\b|$)/i);
  assert.ok(match, 'endpoints.html must have a "Conditional requests (ETag)" section');
  return match[1];
};

test('#225 API docs specify the strong body-hash ETag and conditional 304 contract', () => {
  const text = asText(etagSection(readDoc('endpoints.html')));

  assert.match(text, /strong\s+body-hash\s+ETag/i);
  assert.match(text, /quoted\s+64-character\s+lowercase\s+SHA-256\s+hex\s+digest/i);
  assert.match(text, /exact\s+serialized\s+response-body\s+bytes/i);
  assert.match(text, /If-None-Match/);
  assert.match(text, /304\s+Not\s+Modified/i);
  assert.match(text, /empty\s+body/i);
  assert.match(text, /stale\s+or\s+non-matching/i);
  assert.match(text, /normal\s+200\s+response/i);
});

test('#225 API docs scope validators and exempt streaming export', () => {
  const text = asText(etagSection(readDoc('endpoints.html')));

  // Only buffered GET/HEAD reads are conditional; POST and errors keep their semantics.
  assert.match(text, /\bGET\b/);
  assert.match(text, /\bHEAD\b/);
  assert.match(text, /POST\s+responses\s+are\s+unaffected/i);
  assert.match(text, /Error\s+responses\s+keep\s+their\s+status/i);

  // Freshness rules: weak/list/wildcard matching, case-sensitive digest, no-cache.
  assert.match(text, /comma-separated/i);
  assert.match(text, /\bweak\b/i);
  assert.match(text, /\bwildcard\b/i);
  assert.match(text, /\*/);
  assert.match(text, /case-sensitive/i);
  assert.match(text, /Cache-Control:\s*no-cache/i);

  // A 304 retains cache metadata.
  assert.match(text, /ETag\s+and\s+any\s+existing\s+cache\s+metadata\s+are\s+retained/i);

  // The streaming export bypasses the buffered-body wrapper.
  assert.match(text, /\/v2\/apps\/:appId\/reviews\/export/);
  assert.match(text, /streams\s+NDJSON\/CSV/i);
  assert.match(text, /\bexempt\b/i);
});
// ─── #260: TECHNICAL_DEBT.md is a live index, not prose archaeology ──────────

test('#260 TECHNICAL_DEBT.md indexes open debt by live issue and stays grep-clean', () => {
  const debt = readFileSync(new URL('../TECHNICAL_DEBT.md', import.meta.url), 'utf8');

  // Open rows must point at live issues (the four created for this rewrite).
  for (const n of [263, 264, 265, 266]) {
    assert.ok(debt.includes(`/issues/${n}`), `open debt table must link issue #${n}`);
  }
  // Closed rows keep their evidence instead of becoming stale claims.
  assert.match(debt, /## Closed/);
  assert.match(debt, /Last reconciled:\*\* 2026-12-14/);
  // Removed stack names must not creep back as live references.
  assert.doesNotMatch(debt, /newman/i);
  assert.doesNotMatch(debt, /prometheus/i);
  // The runtime console.* claim is checked against the tree, not asserted.
  assert.match(debt, /console\.\*/);
});
