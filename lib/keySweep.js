'use strict';

/**
 * E3 leftover (#404): the grace-expired API key sweep.
 *
 * Rotation leaves the old key usable for a grace window (`api_keys.grace_until`).
 * Auth already refuses it with 401 KEY_EXPIRED the moment the clock passes, but
 * nothing ever flipped the row, so a lapsed key kept counting against the plan
 * key ceiling and still read as `active` on GET /v2/me/keys. This sweep closes
 * that gap: past-grace rows become status='revoked' with
 * revoked_reason='expired', one audit event each (same shape as a manual
 * revoke), in bounded batches.
 *
 * Idempotent by construction: the UPDATE only matches rows that are still
 * 'active' and still past their grace window, so a second run — or a second
 * machine racing this one — sweeps nothing twice and never appends a duplicate
 * audit event. Batched so a large backlog never holds one long transaction.
 */

import { getStore, storeEnabled } from './store/index.js';

export const DEFAULT_SWEEP_BATCH = 200;
// 200 rows * 100 batches = 20k keys per run; the next tick continues the rest.
export const MAX_SWEEP_BATCHES = 100;

const EXPIRED_SQL = 'status = \'active\' AND grace_until IS NOT NULL AND grace_until <= ?';

function isoNow(now) {
  const date = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(date.getTime())) throw new Error(`invalid sweep clock: ${now}`);
  return date.toISOString();
}

/**
 * Revoke every key whose rotation grace window has lapsed.
 *
 * @param {{ now?: Date|string, batchSize?: number, maxBatches?: number }} [options]
 * @returns {Promise<{ swept: Array<{ id: string, orgId: string, prefix: string }>,
 *   batches: number, skipped: string|null }>}
 */
export async function sweepExpiredKeys({
  now = new Date(),
  batchSize = DEFAULT_SWEEP_BATCH,
  maxBatches = MAX_SWEEP_BATCHES
} = {}) {
  const summary = { swept: [], batches: 0, skipped: null };

  // GPLAY_STORE=off has no api_keys table to sweep, and that is a supported
  // deployment (local scraping), not an error.
  if (!storeEnabled()) {
    summary.skipped = 'storage off';
    return summary;
  }

  const store = getStore();
  const at = isoNow(now);
  const limit = Math.max(1, Math.trunc(batchSize) || DEFAULT_SWEEP_BATCH);

  for (let batch = 0; batch < maxBatches; batch += 1) {
    const swept = await store.tx(async () => {
      const rows = await store.all(
        `SELECT id, org_id, name, prefix FROM api_keys
         WHERE ${EXPIRED_SQL}
         ORDER BY grace_until, id
         LIMIT ? FOR UPDATE SKIP LOCKED`,
        [at, limit]
      );

      const done = [];
      for (const row of rows) {
        // The guarded UPDATE is the idempotency point: a concurrent sweep that
        // won the row changes it to 'revoked', so changes === 0 here and no
        // second audit event is written.
        const { changes } = await store.exec(
          `UPDATE api_keys SET status = 'revoked', revoked_at = ?, revoked_reason = 'expired'
           WHERE id = ? AND ${EXPIRED_SQL}`,
          [at, row.id, at]
        );
        if (changes === 0) continue;

        // Same shape as a manual revoke (lib/me.js): one event per key, target
        // is the key, meta carries the name/prefix and how it happened.
        await store.exec(
          `INSERT INTO audit_events (org_id, key_id, actor, action, target, meta)
           VALUES (?, ?, 'system', 'revoke', ?, ?::jsonb)`,
          [row.org_id, row.id, row.id, JSON.stringify({ name: row.name, prefix: row.prefix, via: 'sweep' })]
        );
        done.push({ id: row.id, orgId: row.org_id, prefix: row.prefix });
      }
      return done;
    });

    summary.batches += 1;
    summary.swept.push(...swept);
    if (swept.length < limit) break;
  }

  return summary;
}

export default sweepExpiredKeys;
