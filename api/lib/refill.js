'use strict';

/**
 * Weekly allowance refill (SaaS milestone §3, replaces the monthly refill).
 *
 * Every org receives its plan's weeklyCredits once per ISO week (UTC),
 * accumulating onto the balance but truncated at the plan's balanceCap.
 * Idempotent by construction: the ledger row carries the request_id
 * `weekly:<org>:<YYYY-Www>` behind a partial unique index, so running this
 * twice — or from two machines at once — grants exactly once. The same
 * request_id is used for the first-week grant at signup provisioning, so a
 * new org can never be granted twice for its first week.
 */

import { getStore } from './store/index.js';
import { getBalance, grantCredits } from './ledger.js';
import { getPlan } from './plans.js';

/** ISO-8601 week label (`YYYY-Www`, UTC) for a date. */
export function isoWeekLabel(now = new Date()) {
  const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const dayNum = date.getUTCDay() || 7; // Monday=1 … Sunday=7
  date.setUTCDate(date.getUTCDate() + 4 - dayNum); // Thursday of this week
  const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((date - yearStart) / 86400000 + 1) / 7);
  return `${date.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

export function requestIdForWeek(orgId, week) {
  return `weekly:${orgId}:${week}`;
}

/** How much of a weekly grant fits under the balance cap right now. */
export function grantableFor(plan, balance) {
  const requested = plan.weeklyCredits;
  return {
    requested,
    grantable: Math.min(requested, Math.max(0, plan.balanceCap - balance))
  };
}

export async function refillWeek({ week, dryRun = false } = {}) {
  const period = week || isoWeekLabel();
  if (!/^\d{4}-W(0[1-9]|[1-4][0-9]|5[0-3])$/.test(period)) {
    throw new Error(`week must look like YYYY-Www ISO week, got: ${period}`);
  }

  const store = getStore();
  const orgs = await store.all('SELECT id, name, plan FROM orgs ORDER BY id');

  const summary = { week: period, dryRun, granted: [], skipped: [], totalCredits: 0 };

  for (const org of orgs) {
    const plan = getPlan(org.plan);
    const requestId = requestIdForWeek(org.id, period);

    if (dryRun) {
      const existing = await store.one(
        'SELECT id FROM ledger WHERE request_id = ? LIMIT 1',
        [requestId]
      );
      if (existing) {
        summary.skipped.push({ org: org.name, reason: 'already granted' });
        continue;
      }
      const { requested, grantable } = grantableFor(plan, await getBalance(org.id));
      if (grantable === 0) {
        summary.skipped.push({ org: org.name, reason: 'at balance cap', requested });
        continue;
      }
      summary.granted.push({ org: org.name, credits: grantable, requested });
      summary.totalCredits += grantable;
      continue;
    }

    const balance = await getBalance(org.id);
    const { requested, grantable } = grantableFor(plan, balance);
    if (grantable === 0) {
      // Still record nothing: when the balance drops below the cap later in
      // the same week (spend-down), a re-run may grant the remaining room —
      // the unique request_id keeps that exactly-once.
      summary.skipped.push({ org: org.name, reason: 'at balance cap', requested });
      continue;
    }

    const note = grantable < requested
      ? `weekly allowance for ${period} (requested ${requested}, granted ${grantable} at balance cap)`
      : `weekly allowance for ${period}`;
    const result = await grantCredits({
      orgId: org.id,
      credits: grantable,
      note,
      requestId
    });

    if (result.granted) {
      summary.granted.push({ org: org.name, credits: grantable, requested });
      summary.totalCredits += grantable;
    } else {
      summary.skipped.push({ org: org.name, reason: 'already granted' });
    }
  }

  return summary;
}

export default refillWeek;
