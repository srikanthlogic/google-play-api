'use strict';

/**
 * In-process weekly-refill scheduler (E3 slice).
 *
 * The refill is idempotent, so scheduling is forgiving: run once at boot and
 * then daily (a Monday-morning miss self-heals within a day, and a
 * cap-truncated grant can top up as balance frees room). No external cron
 * or Fly scheduled machine needed. Disable with GPLAY_REFILL_SCHEDULER=off
 * (e.g. when an external scheduler owns the job).
 */

import { refillWeek } from './refill.js';
import logger from './logger.js';

const DAY_MS = 24 * 60 * 60 * 1000;

export function startRefillScheduler({ intervalMs = DAY_MS } = {}) {
  let running = false;

  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const summary = await refillWeek();
      if (summary.granted.length > 0 || summary.skipped.length > 0) {
        logger.info({ week: summary.week, granted: summary.granted.length, totalCredits: summary.totalCredits }, 'weekly refill tick');
      }
    } catch (err) {
      logger.error({ err: err.message }, 'weekly refill tick failed');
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

export default startRefillScheduler;
