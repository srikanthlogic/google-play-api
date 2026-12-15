'use strict';

/**
 * In-process grace-expired key sweep scheduler (#404, E3 leftover).
 *
 * Auth already refuses a key past `grace_until`; the sweep exists so the stored
 * row matches that reality — it frees the plan key slot and lets
 * GET /v2/me/keys report `expired` instead of `active`. Because the sweep is
 * idempotent and batched, the cadence only bounds how long a stale row
 * survives: run once at boot and then hourly (grace windows are measured in
 * hours, not weeks). Disable with GPLAY_KEY_SWEEP=off when an external
 * scheduler owns the job.
 */

import { sweepExpiredKeys } from './keySweep.js';
import logger from './logger.js';

const HOUR_MS = 60 * 60 * 1000;

export function startKeySweepScheduler({ intervalMs = HOUR_MS } = {}) {
  let running = false;

  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const summary = await sweepExpiredKeys();
      if (summary.swept.length > 0) {
        logger.info(
          { swept: summary.swept.length, batches: summary.batches },
          'grace-expired key sweep tick'
        );
      }
    } catch (err) {
      logger.error({ err: err.message }, 'grace-expired key sweep tick failed');
    } finally {
      running = false;
    }
  };

  // Fire and forget at boot; the interval keeps the process honest after.
  tick();
  const timer = setInterval(tick, intervalMs);
  timer.unref?.();

  return {
    stop() { clearInterval(timer); }
  };
}

export default startKeySweepScheduler;
