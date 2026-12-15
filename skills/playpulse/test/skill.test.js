'use strict';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('SKILL.md carries Agent Skills frontmatter', () => {
  const raw = readFileSync(new URL('../SKILL.md', import.meta.url), 'utf8');
  assert.match(raw, /^---\nname: playpulse\ndescription: .+\n---/);
});
