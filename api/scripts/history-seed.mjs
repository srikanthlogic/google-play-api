#!/usr/bin/env node
'use strict';

/**
 * Bulk history seeder (#258).
 *
 * Seeds a baseline snapshot for each app so /v2/apps/:appId/history and
 * /changes answer from real data instead of a misleading empty timeline.
 *
 *   node scripts/history-seed.mjs --app-ids com.a,com.b
 *   node scripts/history-seed.mjs --file watchlist.txt --country IN --lang en
 *
 * Args:
 *   --app-ids <csv>   comma- or space-separated app ids
 *   --file <path>     one app id per line ('#' comments and blank lines ignored)
 *   --country <CC>    default COUNTRY_OF_QUERY (US when unset)
 *   --lang <tag>      default LANG_OF_QUERY (en when unset)
 *   --dry-run         list the apps that would be seeded, fetch nothing
 *
 * Storage follows the normal rules: DATABASE_URL → Postgres; unset/off →
 * HISTORY_DIR (or .data/history). Seeding is idempotent — a re-run only writes
 * when a tracked field actually changed (snapshotApp dedupes), so re-running
 * over a watchlist is safe.
 *
 * Each app goes through the shared resilience stack (cache → retry → timeout
 * → breaker) and is schema-validated before the snapshot is persisted.
 */

import { readFileSync } from 'node:fs';
import { getStore } from '../lib/store/index.js';
import gplay from '../lib/gplayClient.js';
import { seedApps } from '../lib/historySeed.js';
import { DEFAULT_COUNTRY, DEFAULT_LANG } from '../lib/constants.js';

function parseArgs(argv) {
  const flags = {};
  const rest = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) { rest.push(token); continue; }
    const name = token.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) {
      flags[name] = next;
      i += 1;
    } else {
      flags[name] = true;
    }
  }
  return { flags, rest };
}

function readIds(flags, rest) {
  const ids = new Set();
  const add = (raw) => {
    for (const part of String(raw || '').split(/[\s,]+/)) {
      const id = part.trim();
      if (id && !id.startsWith('#')) ids.add(id);
    }
  };
  add(flags['app-ids']);
  add(rest.join(' '));
  if (typeof flags.file === 'string') {
    const text = readFileSync(flags.file, 'utf8');
    for (const line of text.split(/\r?\n/)) add(line);
  }
  return [...ids];
}

async function main(argv) {
  const { flags, rest } = parseArgs(argv);
  if (flags.help) {
    process.stdout.write('usage: history-seed.mjs (--app-ids a,b | --file list.txt) [--country CC] [--lang tag] [--dry-run]\n');
    return;
  }

  const appIds = readIds(flags, rest);
  if (appIds.length === 0) {
    process.stderr.write('no app ids given; use --app-ids or --file\n');
    process.exitCode = 2;
    return;
  }

  const country = String(flags.country || DEFAULT_COUNTRY).toUpperCase();
  const lang = String(flags.lang || DEFAULT_LANG).toLowerCase();
  const dryRun = Boolean(flags['dry-run']);

  if (dryRun) {
    process.stdout.write(JSON.stringify({ dryRun: true, country, lang, appIds }, null, 2) + '\n');
    return;
  }

  const store = getStore();
  if (store) {
    try { await store.migrate(); } catch (err) {
      process.stderr.write(`migration failed: ${err.message}\n`);
      process.exitCode = 1;
      return;
    }
  }

  const summary = await seedApps({
    appIds,
    country,
    lang,
    fetchApp: (opts) => gplay.app(opts),
    onResult: ({ appId, wrote, coverage }) => {
      process.stdout.write(`${wrote ? 'seeded' : 'unchanged'} ${appId} (${coverage.snapshots} snapshot${coverage.snapshots === 1 ? '' : 's'})\n`);
    },
    onError: (appId, err) => {
      process.stderr.write(`failed ${appId}: ${err.message}\n`);
    }
  });

  process.stdout.write(`\n${JSON.stringify({ country, lang, seeded: summary.seeded, unchanged: summary.unchanged, failed: summary.failed, total: summary.total })}\n`);
  if (summary.failed > 0) process.exitCode = 1;
}

main(process.argv.slice(2)).catch((err) => {
  process.stderr.write(`${err.stack || err.message}\n`);
  process.exitCode = 1;
});
