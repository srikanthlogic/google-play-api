#!/usr/bin/env node
'use strict';

/**
 * Monthly allowance refill (E3).
 *
 * Every org receives its plan's monthlyCredits on the first run of each UTC
 * calendar month. Idempotent by construction: the ledger row carries the
 * request_id `monthly:<org>:<YYYY-MM>` behind a partial unique index, so running
 * this twice — or from two machines at once — grants exactly once.
 *
 * Run it from a schedule (Fly scheduled machine, cron, or a Zo automation):
 *   DATABASE_URL=... node scripts/monthly-refill.mjs [--month 2026-12] [--dry-run]
 */

import { getStore, resetStore } from '../lib/store/index.js';
import { grantCredits } from '../lib/ledger.js';
import { getPlan } from '../lib/plans.js';

function currentMonth(now = new Date()) {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
}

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

export function requestIdFor(orgId, month) {
  return `monthly:${orgId}:${month}`;
}

export async function refillMonth({ month, dryRun = false } = {}) {
  const period = month || currentMonth();
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) {
    throw new Error(`month must look like YYYY-MM with a real month, got: ${period}`);
  }

  const store = getStore();
  const orgs = await store.all('SELECT id, name, plan FROM orgs ORDER BY id');

  const summary = { month: period, dryRun, granted: [], skipped: [], totalCredits: 0 };

  for (const org of orgs) {
    const plan = getPlan(org.plan);
    const requestId = requestIdFor(org.id, period);

    if (dryRun) {
      const existing = await store.one(
        'SELECT id FROM ledger WHERE request_id = ? LIMIT 1',
        [requestId]
      );
      if (existing) summary.skipped.push({ org: org.name, reason: 'already granted' });
      else {
        summary.granted.push({ org: org.name, credits: plan.monthlyCredits });
        summary.totalCredits += plan.monthlyCredits;
      }
      continue;
    }

    const result = await grantCredits({
      orgId: org.id,
      credits: plan.monthlyCredits,
      note: `${plan.name || org.plan} plan allowance for ${period}`,
      requestId
    });

    if (result.granted) {
      summary.granted.push({ org: org.name, credits: plan.monthlyCredits });
      summary.totalCredits += plan.monthlyCredits;
    } else {
      summary.skipped.push({ org: org.name, reason: 'already granted' });
    }
  }

  return summary;
}

async function main(argv) {
  const flags = parseArgs(argv);
  if (flags.help) {
    process.stdout.write('usage: monthly-refill.mjs [--month YYYY-MM] [--dry-run]\n');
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
    const summary = await refillMonth({
      month: typeof flags.month === 'string' ? flags.month : undefined,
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

export default refillMonth;
