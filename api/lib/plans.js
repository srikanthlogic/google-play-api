'use strict';

/**
 * Plan catalogue. rpm is the per-minute request ceiling, weeklyCredits is
 * the credit grant per ISO week (accumulating — see lib/refill.js),
 * balanceCap bounds accumulation (a weekly grant is truncated at the cap;
 * operator adjustments via /v2/admin bypass it deliberately), maxKeys is
 * the number of active keys an org may hold.
 */
export const PLANS = Object.freeze({
  free: Object.freeze({ rpm: 10, weeklyCredits: 5000, balanceCap: 20000, maxKeys: 2 }),
  pro: Object.freeze({ rpm: 60, weeklyCredits: 50000, balanceCap: 200000, maxKeys: 10 }),
  scale: Object.freeze({ rpm: 300, weeklyCredits: 500000, balanceCap: 2000000, maxKeys: 50 })
});

export const DEFAULT_PLAN = 'free';

/** Look up a plan by name; unknown names fall back to free. */
export function getPlan(name) {
  const key = String(name || '').trim().toLowerCase();
  return PLANS[key] || PLANS[DEFAULT_PLAN];
}

export default PLANS;
