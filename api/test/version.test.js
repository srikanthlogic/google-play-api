'use strict';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  SEMVER,
  bumpVersions,
  checkVersions,
  parseSkillMetadata
} from '../../scripts/version.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function makeFixture (version = '0.0.5') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'playpulse-version-'));
  const write = (file, content) => {
    const full = path.join(root, file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  };
  const manifests = [
    ['package.json', 'playpulse'],
    ['api/package.json', '@playpulse/api'],
    ['cli/package.json', '@playpulse/cli'],
    ['skills/playpulse/package.json', '@playpulse/skill']
  ];
  for (const [file, name] of manifests) {
    write(file, JSON.stringify({ name, version }, null, 2) + '\n');
  }
  write(
    'skills/playpulse/SKILL.md',
    `---\nname: playpulse\ndescription: test skill\nversion: ${version}\ncompatibility: playpulse >= ${version}\n---\n\n# PlayPulse\n`
  );
  write(
    'package-lock.json',
    JSON.stringify({
      name: 'playpulse',
      version,
      lockfileVersion: 3,
      packages: {
        '': { name: 'playpulse', version },
        api: { name: '@playpulse/api', version },
        cli: { name: '@playpulse/cli', version },
        'skills/playpulse': { name: '@playpulse/skill', version }
      }
    }, null, 2) + '\n'
  );
  write(
    'Dockerfile',
    `FROM node:22-alpine\nLABEL maintainer="test" \\\n      version="${version}" \\\n      org.opencontainers.image.version="${version}"\nCMD ["node", "server.js"]\n`
  );
  return root;
}

function read (root, file) {
  return fs.readFileSync(path.join(root, file), 'utf8');
}

function write (root, file, content) {
  fs.writeFileSync(path.join(root, file), content);
}

test('checkVersions passes when every artifact agrees', (t) => {
  const root = makeFixture('0.0.5');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const result = checkVersions({ root });
  assert.equal(result.expected, '0.0.5');
  assert.deepEqual(result.mismatches, []);
  assert.deepEqual(parseSkillMetadata(read(root, 'skills/playpulse/SKILL.md')), {
    version: '0.0.5',
    compatibility: 'playpulse >= 0.0.5',
    compatibilityVersion: '0.0.5',
    parsed: true
  });
});

test('checkVersions lists every disagreeing manifest, skill, lock and Docker label', (t) => {
  const root = makeFixture('0.0.5');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  for (const file of ['api/package.json', 'cli/package.json', 'skills/playpulse/package.json']) {
    const pkg = JSON.parse(read(root, file));
    pkg.version = '0.0.4';
    write(root, file, JSON.stringify(pkg, null, 2) + '\n');
  }
  write(root, 'skills/playpulse/SKILL.md', read(root, 'skills/playpulse/SKILL.md')
    .replace('version: 0.0.5', 'version: 0.0.3')
    .replace('playpulse >= 0.0.5', 'playpulse >= 0.0.2'));

  const lock = JSON.parse(read(root, 'package-lock.json'));
  lock.version = '0.0.1';
  for (const key of ['', 'api', 'cli', 'skills/playpulse']) lock.packages[key].version = '0.0.1';
  write(root, 'package-lock.json', JSON.stringify(lock, null, 2) + '\n');

  write(root, 'Dockerfile', read(root, 'Dockerfile')
    .replace(/version="0\.0\.5"/, 'version="0.0.1"')
    .replace(/org\.opencontainers\.image\.version="0\.0\.5"/, 'org.opencontainers.image.version="0.0.1"'));

  const { mismatches } = checkVersions({ root });
  const locations = mismatches.map((m) => m.location);
  for (const expectedLocation of [
    'api/package.json version',
    'cli/package.json version',
    'skills/playpulse/package.json version',
    'skills/playpulse/SKILL.md version',
    'skills/playpulse/SKILL.md compatibility',
    'package-lock.json version',
    'package-lock.json packages["api"] version (api)',
    'package-lock.json packages["cli"] version (cli)',
    'package-lock.json packages["skills/playpulse"] version (skill)',
    'Dockerfile version label',
    'Dockerfile org.opencontainers.image.version label'
  ]) {
    assert.ok(locations.includes(expectedLocation), `missing mismatch for ${expectedLocation}`);
  }
  assert.ok(mismatches.every((m) => m.expected === '0.0.5'));
});

test('checkVersions rejects a malformed root version and malformed skill metadata', (t) => {
  const root = makeFixture('0.0.5');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  write(root, 'skills/playpulse/SKILL.md', '---\nname: playpulse\ndescription: test\n---\n');
  let result = checkVersions({ root });
  const skillLocations = result.mismatches.map((m) => m.location);
  assert.ok(skillLocations.includes('skills/playpulse/SKILL.md version'));
  assert.ok(skillLocations.includes('skills/playpulse/SKILL.md compatibility'));

  write(root, 'package.json', JSON.stringify({ name: 'playpulse', version: 'not-semver' }, null, 2) + '\n');
  result = checkVersions({ root });
  assert.equal(result.mismatches[0].location, 'package.json version');
});

test('bumpVersions updates every artifact in one operation and is idempotent', (t) => {
  const root = makeFixture('0.0.4');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const first = bumpVersions('0.0.5', { root });
  assert.deepEqual(first.changed.sort(), [
    'Dockerfile',
    'api/package.json',
    'cli/package.json',
    'package-lock.json',
    'package.json',
    'skills/playpulse/SKILL.md',
    'skills/playpulse/package.json'
  ]);
  assert.deepEqual(checkVersions({ root }).mismatches, []);
  assert.equal(parseSkillMetadata(read(root, 'skills/playpulse/SKILL.md')).compatibilityVersion, '0.0.5');
  assert.match(read(root, 'Dockerfile'), /version="0\.0\.5"/);
  assert.match(read(root, 'Dockerfile'), /org\.opencontainers\.image\.version="0\.0\.5"/);
  assert.equal(JSON.parse(read(root, 'package-lock.json')).packages.cli.version, '0.0.5');

  const before = Object.fromEntries(
    ['package.json', 'api/package.json', 'cli/package.json', 'skills/playpulse/package.json',
      'package-lock.json', 'skills/playpulse/SKILL.md', 'Dockerfile']
      .map((file) => [file, read(root, file)])
  );
  const second = bumpVersions('0.0.5', { root });
  assert.deepEqual(second.changed, []);
  assert.equal(second.unchanged.length, 7);
  for (const [file, content] of Object.entries(before)) {
    assert.equal(read(root, file), content, `${file} changed on idempotent bump`);
  }
});

test('bumpVersions --dry-run reports changes without writing', (t) => {
  const root = makeFixture('0.0.4');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const before = read(root, 'package.json');
  const beforeSkill = read(root, 'skills/playpulse/SKILL.md');
  const result = bumpVersions('0.0.5', { root, dryRun: true });
  assert.equal(result.changed.length, 7);
  assert.equal(read(root, 'package.json'), before);
  assert.equal(read(root, 'skills/playpulse/SKILL.md'), beforeSkill);
  const check = checkVersions({ root });
  assert.equal(check.expected, '0.0.4');
  assert.deepEqual(check.mismatches, []);
});

test('bumpVersions rejects invalid versions and missing metadata lines', (t) => {
  const root = makeFixture('0.0.4');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  assert.throws(() => bumpVersions('v0.0.5', { root }), /invalid version/);
  write(root, 'skills/playpulse/SKILL.md', '---\nname: playpulse\ndescription: test\nversion: 0.0.4\n---\n');
  assert.throws(() => bumpVersions('0.0.5', { root }), /compatibility: playpulse >= X\.Y\.Z/);
});

test('repository versions are locked at one semver', () => {
  const { expected, mismatches } = checkVersions({ root: ROOT });
  assert.deepEqual(mismatches, []);
  assert.match(expected, SEMVER);
});
