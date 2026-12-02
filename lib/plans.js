'use strict';

/**
 * Plan catalogue. rpm is the per-minute request ceiling, monthlyCredits is the
 * credit grant per billing period, maxKeys is the number of active keys an org
 * may hold.
 */
export const PLANS = Object.freeze({
  free: Object.freeze({ rpm: 10, monthlyCredits: 1000, maxKeys: 2 }),
  pro: Object.freeze({ rpm: 60, monthlyCredits: 50000, maxKeys: 10 }),
  scale: Object.freeze({ rpm: 300, monthlyCredits: 500000, maxKeys: 50 })
});

export const DEFAULT_PLAN = 'free';

/** Look up a plan by name; unknown names fall back to free. */
export function getPlan(name) {
  const key = String(name || '').trim().toLowerCase();
  return PLANS[key] || PLANS[DEFAULT_PLAN];
}

export default PLANS;
