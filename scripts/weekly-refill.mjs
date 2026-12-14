#!/usr/bin/env node
'use strict';

/**
 * Weekly allowance refill CLI (the scheduler in lib/refillScheduler.js runs
 * this same core in-process; this entry point is for manual/operator runs).
 *
 *   DATABASE_URL=... node scripts/weekly-refill.mjs [--week 2027-W03] [--dry-run]
 */

import { getStore, resetStore } from '../lib/store/index.js';
import { refillWeek, isoWeekLabel } from '../lib/refill.js';

function parseArgs(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const name = token.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) {
      flags[name] = next;
      i += 1;
    } else {
      flags[name] = true;
    }
  }
  return flags;
}

async function main(argv) {
  const flags = parseArgs(argv);
  if (flags.help) {
    process.stdout.write('usage: weekly-refill.mjs [--week YYYY-Www] [--dry-run]\n');
    return;
  }

  const store = getStore();
  if (!store) {
    process.stderr.write('DATABASE_URL (or GPLAY_STORE=off) controls storage; refill needs a database\n');
    process.exitCode = 2;
    return;
  }

  try {
    await store.migrate();
    const summary = await refillWeek({
      week: typeof flags.week === 'string' ? flags.week : isoWeekLabel(),
      dryRun: Boolean(flags['dry-run'])
    });
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  } finally {
    await store.close();
    resetStore();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main(process.argv.slice(2)).catch((err) => {
    process.stderr.write(`${err.message}\n`);
    process.exitCode = 1;
  });
}

export default refillWeek;
