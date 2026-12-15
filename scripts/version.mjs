#!/usr/bin/env node
'use strict';

/**
 * Lockstep release versioning for the PlayPulse monorepo (#325).
 *
 * The source of truth is the root `package.json` `version`. Every release
 * artifact — the root manifest, api/cli/skill manifests, the skill metadata in
 * `skills/playpulse/SKILL.md`, `package-lock.json`, and the Dockerfile OCI
 * version labels — must agree with it.
 *
 *   node scripts/version.mjs check
 *   node scripts/version.mjs bump X.Y.Z [--dry-run]
 *
 * `version:bump` updates every target in one offline operation and is
 * idempotent. `version:check` exits non-zero and lists every mismatch.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const SEMVER = /^\d+\.\d+\.\d+$/;

const MANIFESTS = [
  'package.json',
  'api/package.json',
  'cli/package.json',
  'skills/playpulse/package.json'
];

const LOCK_ENTRIES = [
  ['root', ''],
  ['api', 'api'],
  ['cli', 'cli'],
  ['skill', 'skills/playpulse']
];

const SKILL_FILE = 'skills/playpulse/SKILL.md';
const DOCKERFILE = 'Dockerfile';

function readText (root, file) {
  const full = path.join(root, file);
  return fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : null;
}

function parseJson (root, file) {
  const text = readText(root, file);
  if (text === null) return { value: null, error: 'missing' };
  try {
    return { value: JSON.parse(text), error: null };
  } catch {
    return { value: null, error: 'invalid JSON' };
  }
}

/** Parse the version and compatibility lines from SKILL.md frontmatter. */
export function parseSkillMetadata (markdown) {
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(markdown || '');
  if (!frontmatter) {
    return { version: null, compatibility: null, compatibilityVersion: null, parsed: false };
  }
  const block = frontmatter[1];
  const version = /^version:\s*(\S+)\s*$/m.exec(block)?.[1] ?? null;
  const compatibilityLine = /^compatibility:\s*(.*?)\s*$/m.exec(block)?.[1] ?? null;
  const compatibilityVersion = /^playpulse\s*>=\s*(\S+)$/.exec(compatibilityLine || '')?.[1] ?? null;
  return { version, compatibility: compatibilityLine, compatibilityVersion, parsed: true };
}

function dockerLabels (text) {
  if (text === null) return { version: null, ociVersion: null };
  return {
    version: /^\s*version="([^"]+)"/m.exec(text)?.[1] ?? null,
    ociVersion: /org\.opencontainers\.image\.version="([^"]+)"/.exec(text)?.[1] ?? null
  };
}

/**
 * Compare every artifact version against the root package.json version.
 * Returns every mismatch rather than stopping at the first one.
 */
export function checkVersions ({ root = REPO_ROOT } = {}) {
  const mismatches = [];
  const rootPkg = parseJson(root, 'package.json');
  const expected = rootPkg.value?.version ?? null;

  if (!expected || !SEMVER.test(expected)) {
    mismatches.push({
      location: 'package.json version',
      expected: 'valid X.Y.Z version',
      actual: rootPkg.error ?? expected ?? 'missing'
    });
    return { expected, mismatches };
  }

  const check = (location, actual) => {
    if (actual !== expected) {
      mismatches.push({ location, expected, actual: actual ?? '(missing)' });
    }
  };

  for (const file of MANIFESTS) {
    const parsed = parseJson(root, file);
    check(`${file} version`, parsed.value?.version ?? parsed.error);
  }

  const skillText = readText(root, SKILL_FILE);
  const skill = parseSkillMetadata(skillText);
  check(`${SKILL_FILE} version`, skillText === null ? 'missing' : skill.version);
  check(
    `${SKILL_FILE} compatibility`,
    skillText === null
      ? 'missing'
      : (skill.compatibilityVersion ?? (skill.compatibility ? `malformed: ${skill.compatibility}` : null))
  );

  const lock = parseJson(root, 'package-lock.json');
  if (lock.value === null) {
    check('package-lock.json version', lock.error);
  } else {
    check('package-lock.json version', lock.value.version);
    for (const [label, key] of LOCK_ENTRIES) {
      check(
        `package-lock.json packages["${key}"] version (${label})`,
        lock.value.packages?.[key]?.version
      );
    }
  }

  const labels = dockerLabels(readText(root, DOCKERFILE));
  check(`${DOCKERFILE} version label`, labels.version);
  check(`${DOCKERFILE} org.opencontainers.image.version label`, labels.ociVersion);

  return { expected, mismatches };
}

function writeIfChanged (root, file, before, after, { dryRun }) {
  if (before === after) return false;
  if (!dryRun) fs.writeFileSync(path.join(root, file), after);
  return true;
}

function bumpSkillMetadata (markdown, version) {
  if (markdown === null) throw new Error(`${SKILL_FILE} is missing`);
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(markdown);
  if (!match) throw new Error(`${SKILL_FILE} has no frontmatter`);
  let block = match[1];
  if (!/^version:\s*(\S+)\s*$/m.test(block)) {
    throw new Error(`${SKILL_FILE} has no frontmatter version line`);
  }
  if (!/^compatibility:\s*playpulse\s*>=\s*(\S+)\s*$/m.test(block)) {
    throw new Error(`${SKILL_FILE} has no "compatibility: playpulse >= X.Y.Z" line`);
  }
  block = block
    .replace(/^version:\s*(\S+)\s*$/m, `version: ${version}`)
    .replace(/^compatibility:\s*playpulse\s*>=\s*(\S+)\s*$/m, `compatibility: playpulse >= ${version}`);
  return markdown.replace(match[0], `---\n${block}\n---`);
}

function bumpDockerfile (text, version) {
  if (text === null) throw new Error(`${DOCKERFILE} is missing`);
  const versionLine = /^\s*version="([^"]+)"/m;
  const ociLine = /org\.opencontainers\.image\.version="([^"]+)"/;
  if (!versionLine.test(text)) throw new Error(`${DOCKERFILE} has no version label`);
  if (!ociLine.test(text)) throw new Error(`${DOCKERFILE} has no org.opencontainers.image.version label`);
  return text
    .replace(versionLine, `      version="${version}"`)
    .replace(ociLine, `org.opencontainers.image.version="${version}"`);
}

/**
 * Set every artifact version to `version`. Supports --dry-run via options and
 * is a no-op when every target already equals `version`.
 */
export function bumpVersions (version, { root = REPO_ROOT, dryRun = false } = {}) {
  if (!SEMVER.test(version || '')) {
    throw new Error(`invalid version "${version}" — expected X.Y.Z`);
  }

  const changed = [];
  const unchanged = [];

  for (const file of MANIFESTS) {
    const before = readText(root, file);
    if (before === null) {
      throw new Error(`${file} is missing`);
    }
    let pkg;
    try {
      pkg = JSON.parse(before);
    } catch {
      throw new Error(`${file} is invalid JSON`);
    }
    pkg.version = version;
    const after = JSON.stringify(pkg, null, 2) + '\n';
    if (writeIfChanged(root, file, before, after, { dryRun })) changed.push(file);
    else unchanged.push(file);
  }

  const lockBefore = readText(root, 'package-lock.json');
  if (lockBefore === null) throw new Error('package-lock.json is missing');
  let lock;
  try {
    lock = JSON.parse(lockBefore);
  } catch {
    throw new Error('package-lock.json is invalid JSON');
  }
  lock.version = version;
  lock.packages ??= {};
  for (const [, key] of LOCK_ENTRIES) {
    lock.packages[key] ??= {};
    lock.packages[key].version = version;
  }
  const lockAfter = JSON.stringify(lock, null, 2) + '\n';
  if (writeIfChanged(root, 'package-lock.json', lockBefore, lockAfter, { dryRun })) changed.push('package-lock.json');
  else unchanged.push('package-lock.json');

  const skillBefore = readText(root, SKILL_FILE);
  const skillAfter = bumpSkillMetadata(skillBefore, version);
  if (writeIfChanged(root, SKILL_FILE, skillBefore, skillAfter, { dryRun })) changed.push(SKILL_FILE);
  else unchanged.push(SKILL_FILE);

  const dockerBefore = readText(root, DOCKERFILE);
  const dockerAfter = bumpDockerfile(dockerBefore, version);
  if (writeIfChanged(root, DOCKERFILE, dockerBefore, dockerAfter, { dryRun })) changed.push(DOCKERFILE);
  else unchanged.push(DOCKERFILE);

  return { version, dryRun, changed, unchanged };
}

function usage (stream = process.stderr) {
  stream.write(
    'usage: version.mjs check\n' +
    '       version.mjs bump X.Y.Z [--dry-run]\n'
  );
}

export function main (argv = process.argv.slice(2)) {
  const [command, ...args] = argv;

  if (command === 'check') {
    const { expected, mismatches } = checkVersions();
    if (mismatches.length > 0) {
      console.error(`version mismatch — expected root package.json version ${expected ?? '(invalid)'}:`);
      for (const mismatch of mismatches) {
        console.error(`  ${mismatch.location}: expected ${mismatch.expected}, got ${mismatch.actual}`);
      }
      return 1;
    }
    console.log(`versions locked at ${expected}`);
    return 0;
  }

  if (command === 'bump') {
    const dryRun = args.includes('--dry-run');
    const target = args.find((arg) => !arg.startsWith('--'));
    if (!target || !SEMVER.test(target)) {
      usage();
      return 1;
    }
    try {
      const result = bumpVersions(target, { dryRun });
      const verb = dryRun ? 'would update' : 'updated';
      for (const file of result.changed) console.log(`${verb} ${file}`);
      for (const file of result.unchanged) console.log(`unchanged ${file}`);
      console.log(`${dryRun ? 'would set' : 'set'} every artifact version to ${target}`);
      return 0;
    } catch (err) {
      console.error(`version bump failed: ${err.message}`);
      return 1;
    }
  }

  if (command === '--help' || command === '-h') {
    usage(process.stdout);
    return 0;
  }

  usage();
  return 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
