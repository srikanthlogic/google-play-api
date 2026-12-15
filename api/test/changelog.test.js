'use strict';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildChangelogPage, changelogBody } from '../../scripts/generate-changelog.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

test('changelogBody renders headings, lists and inline markup', () => {
  const html = changelogBody([
    '# Changelog',
    '',
    '## [1.2.3] - 2026-01-01',
    '',
    '### Added',
    '- **Bold** `code` and a [link](https://example.com) here.',
    '  wrapped continuation.',
    '',
    'Plain <text> paragraph.'
  ].join('\n'));
  assert.match(html, /<h2>\[1\.2\.3\] - 2026-01-01<\/h2>/);
  assert.match(html, /<h3>Added<\/h3>/);
  assert.match(html, /<strong>Bold<\/strong> <code>code<\/code> and a <a href="https:\/\/example.com">link<\/a> here\. wrapped continuation\./);
  assert.match(html, /Plain &lt;text&gt; paragraph\./);
  assert.doesNotMatch(html, /# Changelog/);
});

test('changelogBody renders per-artifact release subsections', () => {
  const html = changelogBody([
    '## PlayPulse v0.0.5 — monorepo release',
    '',
    '### API',
    '- No API changes',
    '',
    '### CLI',
    '- Initial CLI',
    '',
    '### Skill',
    '- Initial skill'
  ].join('\n'));
  assert.match(html, /<h3 class="artifact artifact-api">API<\/h3>/);
  assert.match(html, /<h3 class="artifact artifact-cli">CLI<\/h3>/);
  assert.match(html, /<h3 class="artifact artifact-skill">Skill<\/h3>/);
  assert.match(html, /No API changes/);
});

test('docs/changelog.html is generated from CHANGELOG.md (no drift)', () => {
  const markdown = fs.readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8');
  const page = fs.readFileSync(path.join(ROOT, 'docs', 'changelog.html'), 'utf8');
  assert.equal(page, buildChangelogPage(markdown));
});

test('changelog page is linked from the docs index and footer chrome', () => {
  const index = fs.readFileSync(path.join(ROOT, 'docs', 'index.html'), 'utf8');
  assert.match(index, /href="\/docs\/changelog\.html"/);
  const page = fs.readFileSync(path.join(ROOT, 'docs', 'changelog.html'), 'utf8');
  assert.match(page, /Versioning &amp; deprecation policy/);
  assert.match(page, /16 Aug 2027/);
});
