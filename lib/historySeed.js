'use strict';

/**
 * #258: bulk history seeding core.
 *
 * Fetches each app through the injected `fetchApp` (the shared resilience
 * proxy in production, a fake in tests), schema-validates it, and persists a
 * snapshot only when a tracked field changed. Idempotent by construction:
 * snapshotApp() dedupes against the last stored observation, so re-running a
 * watchlist writes nothing new for unchanged apps.
 */

import { snapshotApp, getHistory, coverageOf } from './history.js';
import { validateApp } from './schemas.js';

/**
 * @param {object} opts
 * @param {string[]} opts.appIds
 * @param {string} [opts.country]
 * @param {string} [opts.lang]
 * @param {(opts: { appId: string, country: string, lang: string }) => Promise<object>} opts.fetchApp
 * @param {(result: { appId: string, wrote: boolean, coverage: object }) => void} [opts.onResult]
 * @param {(appId: string, err: Error) => void} [opts.onError]
 * @returns {Promise<{ seeded: number, unchanged: number, failed: number, total: number, results: object[] }>}
 */
export async function seedApps ({ appIds, country = 'US', lang = 'en', fetchApp, onResult, onError }) {
  const results = [];
  let seeded = 0;
  let unchanged = 0;
  let failed = 0;

  for (const appId of appIds) {
    try {
      const app = await fetchApp({ appId, country, lang });
      validateApp(app, '/apps/:appId');
      const wrote = await snapshotApp(app, country, lang);
      const coverage = coverageOf(await getHistory(appId, country, lang));
      if (wrote) seeded += 1; else unchanged += 1;
      const result = { appId, wrote, coverage };
      results.push(result);
      if (onResult) onResult(result);
    } catch (err) {
      failed += 1;
      if (onError) onError(appId, err);
      else throw err;
    }
  }

  return { seeded, unchanged, failed, total: appIds.length, results };
}

export default seedApps;
