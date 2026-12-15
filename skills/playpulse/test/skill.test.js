'use strict';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { COMMANDS } from '../../../cli/src/registry.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const SKILL_DIR = resolve(HERE, '..');
const SKILL_PATH = resolve(SKILL_DIR, 'SKILL.md');
const REFERENCES_DIR = resolve(SKILL_DIR, 'references');
const ROOT_PACKAGE = JSON.parse(readFileSync(resolve(SKILL_DIR, '../../package.json'), 'utf8'));
const CLI_PACKAGE = JSON.parse(readFileSync(resolve(SKILL_DIR, '../../cli/package.json'), 'utf8'));

function read(path) {
  return readFileSync(path, 'utf8');
}

function skillFiles() {
  const references = existsSync(REFERENCES_DIR)
    ? readdirSync(REFERENCES_DIR)
      .filter((name) => name.endsWith('.md'))
      .map((name) => resolve(REFERENCES_DIR, name))
    : [];
  return [SKILL_PATH, ...references];
}

function parseFrontmatter(raw) {
  const match = raw.match(/^---\n([\s\S]*?)\n---\n/);
  assert.ok(match, 'SKILL.md must start with YAML frontmatter');
  const fields = {};
  for (const line of match[1].split('\n')) {
    const separator = line.indexOf(':');
    if (separator === -1) continue;
    fields[line.slice(0, separator).trim()] = line.slice(separator + 1).trim();
  }
  return fields;
}

const GLOBAL_FLAGS = new Set([
  'base-url', 'api-key', 'timeout', 'header', 'json', 'quiet', 'no-color', 'help', 'version'
]);

const COMMAND_PATHS = COMMANDS.map((command) => command.path);

function resolveCommand(tokens) {
  let match = null;
  for (const path of COMMAND_PATHS) {
    if (path.length > tokens.length) continue;
    if (!path.every((part, index) => part === tokens[index])) continue;
    if (!match || path.length > match.length) match = path;
  }
  return match;
}

function mentions(text) {
  const snippets = [];
  for (const match of text.matchAll(/`(playpulse\b[^`\n]*)`/g)) snippets.push(match[1]);
  for (const block of text.matchAll(/```[^\n]*\n([\s\S]*?)```/g)) {
    for (const line of block[1].split('\n')) {
      const trimmed = line.trim().replace(/\\$/, '');
      if (/^playpulse\b/.test(trimmed)) snippets.push(trimmed);
    }
  }
  return snippets;
}

function tokenize(snippet) {
  const words = snippet.match(/"[^"]*"|'[^']*'|\S+/g) ?? [];
  assert.equal(words[0], 'playpulse');
  return words.slice(1).map((word) => word.replace(/;$/, ''));
}

function checkMention(snippet) {
  const words = tokenize(snippet);
  const base = [];
  const flags = [];
  for (const word of words) {
    if (word.startsWith('--')) {
      flags.push(word.split('=')[0].slice(2));
      continue;
    }
    if (word.startsWith('-') && word !== '-') continue;
    if (flags.length) {
      // Tokens after the first flag are either flag values or positionals;
      // only the command path before the first flag is checked.
      continue;
    }
    base.push(word);
  }
  if (!base.length) {
    return flags.every((flag) => GLOBAL_FLAGS.has(flag))
      ? null
      : `global-only invocation uses unknown flag(s): ${flags.join(', ')}`;
  }
  const path = resolveCommand(base);
  if (!path) return `unknown command: ${base.join(' ')}`;
  const command = COMMANDS.find((entry) => entry.path.join(' ') === path.join(' '));
  if (command.group && base.length > path.length) {
    const next = base[path.length];
    const child = COMMANDS.find((entry) => entry.path.length === path.length + 1
      && path.every((part, index) => entry.path[index] === part)
      && entry.path[entry.path.length - 1] === next);
    if (!child) return `unknown subcommand: ${base.slice(0, path.length + 1).join(' ')}`;
  }
  const allowed = new Set([...GLOBAL_FLAGS, ...Object.keys(command.options ?? {})]);
  const unknown = flags.filter((flag) => !allowed.has(flag));
  if (unknown.length) {
    return `${path.join(' ')} uses unknown flag(s): ${unknown.join(', ')}`;
  }
  return null;
}

test('SKILL.md frontmatter has the Agent Skills fields and trigger-rich description', () => {
  const fields = parseFrontmatter(read(SKILL_PATH));
  assert.equal(fields.name, 'playpulse');
  assert.ok(fields.description, 'description is required');
  assert.ok(fields.description.length <= 1024, 'description must stay under 1024 characters');
  for (const keyword of ['Google Play', 'reviews', 'ratings', 'history', 'CLI']) {
    assert.match(fields.description, new RegExp(keyword, 'i'), `description should mention ${keyword}`);
  }
});

test('skill, CLI, and root versions stay in lockstep', () => {
  const fields = parseFrontmatter(read(SKILL_PATH));
  assert.equal(fields.version, ROOT_PACKAGE.version);
  assert.equal(fields.compatibility, `playpulse >= ${ROOT_PACKAGE.version}`);
  assert.equal(CLI_PACKAGE.version, ROOT_PACKAGE.version);
});

test('SKILL.md stays under 500 lines', () => {
  const lines = read(SKILL_PATH).split('\n').length;
  assert.ok(lines < 500, `SKILL.md has ${lines} lines; keep it under 500`);
});

test('relative markdown links resolve to real files', () => {
  const failures = [];
  for (const file of skillFiles()) {
    const text = read(file);
    for (const match of text.matchAll(/\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
      const target = match[1];
      if (/^(https?:|mailto:|#)/.test(target)) continue;
      const path = resolve(dirname(file), target.split('#')[0]);
      if (!existsSync(path)) failures.push(`${file}: missing ${target}`);
    }
  }
  assert.deepEqual(failures, [], failures.join('\n'));
});

test('every playpulse command and flag mentioned exists in the CLI registry', () => {
  const failures = [];
  for (const file of skillFiles()) {
    for (const snippet of mentions(read(file))) {
      const problem = checkMention(snippet);
      if (problem) failures.push(`${file}: ${problem}\n  in: ${snippet}`);
    }
  }
  assert.deepEqual(failures, [], failures.join('\n'));
});

test('every command is documented in the CLI reference', () => {
  const reference = read(resolve(REFERENCES_DIR, 'cli.md'));
  const missing = [];
  for (const command of COMMANDS) {
    if (command.group) continue;
    const phrase = `playpulse ${command.path.join(' ')}`;
    if (!reference.includes(phrase)) missing.push(phrase);
  }
  assert.deepEqual(missing, [], missing.join('\n'));
});

test('no new work points at the deprecated /api/ mount', () => {
  const failures = [];
  const deprecated = /\/api\/(?:apps|reviews|developers|suggest|me|health|categories|collections|lists|graphql)\b/;
  for (const file of skillFiles()) {
    if (deprecated.test(read(file))) failures.push(file);
  }
  assert.deepEqual(failures, [], `deprecated /api/ call path in: ${failures.join(', ')}`);
});

test('examples never contain a real-looking API key', () => {
  const leaked = /gpa_[a-z2-7]{10}_[A-Za-z0-9]{16,}/;
  for (const file of skillFiles()) {
    assert.doesNotMatch(read(file), leaked, `possible API key in ${file}`);
  }
});

test('SKILL.md links both reference files', () => {
  const skill = read(SKILL_PATH);
  assert.match(skill, /\]\(references\/endpoints\.md\)/);
  assert.match(skill, /\]\(references\/cli\.md\)/);
});
