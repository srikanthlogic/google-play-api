'use strict';

/**
 * C5: Upstream integrity events + health probe.
 *
 * Two halves:
 *  1. recordIntegrity() — modules (cache, breaker, retry, schemas) push
 *     degradation/drift events into a bounded ring buffer. Consumed by
 *     GET /v2/health and mirrored to the process log.
 *  2. probeUpstream() — a real gplay call used to distinguish
 *    "no traffic lately" from "upstream is actually healthy".
 *
 * Alerting: if TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID are set, critical
 * events (schema drift, breaker open) fire a Telegram message; if
 * ALERT_WEBHOOK_URL is set, the same event is POSTed as JSON
 * ({ text, kind, detail, endpoint, at }) to any incoming-webhook channel
 * a human actually reads (Slack/Discord/custom relay). Both channels may
 * be configured; delivery is throttled per event kind (one alert per
 * kind per 10 min across all channels) so a storm doesn't spam anyone.
 */

import os from 'node:os';
import logger from './logger.js';
import gplay from '@mradex77/google-play-scraper';
import { getStore, storeEnabled, storageDriver } from './store/index.js';
import { authMode } from './middleware/auth.js';
import { workosConfigured } from './workos.js';
import { adminConfigured } from './admin.js';
import { cacheStats, coalesceStats } from './cache.js';
import { breakerStats } from './breaker.js';
import { retryStats } from './retry.js';
import { egressStats } from './egress.js';

const MAX_EVENTS = 50;
const ALERT_THROTTLE_MS = 10 * 60_000; // one alert per kind per 10 min

const events = [];
const lastAlertAt = {}; // kind -> epoch ms

export const recordIntegrity = (event) => {
  const entry = Object.assign({ at: new Date().toISOString() }, event);
  events.push(entry);
  if (events.length > MAX_EVENTS) events.shift();
  logger.warn(entry, 'Integrity event');
  maybeAlert(entry);
};

const CRITICAL_KINDS = new Set(['schema_drift', 'breaker_open']);

const maybeAlert = (entry) => {
  if (!CRITICAL_KINDS.has(entry.kind)) return;

  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  const webhookUrl = process.env.ALERT_WEBHOOK_URL;
  if ((!token || !chatId) && !webhookUrl) return;

  const now = Date.now();
  if (now - (lastAlertAt[entry.kind] || 0) < ALERT_THROTTLE_MS) return;
  lastAlertAt[entry.kind] = now;

  const text = `🚨 GPlayAPI v2: ${entry.kind}\n${entry.detail || ''}\n${entry.at}`;

  if (token && chatId) {
    fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text })
    }).catch((err) => logger.error({ errMessage: err.message }, 'Telegram alert failed'));
  }

  // C5 (#266): generic webhook channel — the alert lands wherever the
  // operator points ALERT_WEBHOOK_URL (Slack/Discord incoming webhook or
  // any JSON-expecting relay a human reads).
  if (webhookUrl) {
    fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text,
        kind: entry.kind,
        detail: entry.detail || '',
        endpoint: entry.endpoint || null,
        at: entry.at
      })
    }).catch((err) => logger.error({ errMessage: err.message }, 'Webhook alert failed'));
  }
};

/** Real upstream liveness check — bypasses the circuit breaker on purpose. */
const probeUpstream = async () => {
  try {
    await gplay.app({ appId: 'com.google.android.gm', country: 'US', lang: 'en' });
    return true;
  } catch (err) {
    logger.warn({ errMessage: err.message }, 'Health probe upstream call failed');
    return false;
  }
};

/**
 * GET /v2/health — deep health snapshot for monitoring.
 * `?probe=true` performs a live upstream fetch (~1s); without it the
 * endpoint is instant and reflects only observed traffic stats.
 */
const PROCESS_STARTED_AT = new Date().toISOString();

export const buildHealthReport = async ({ probe } = {}) => {
  const breaker = breakerStats();
  // #229: the live probe deliberately bypasses the breaker, so a successful
  // probe must never mask an open circuit. The operator reading this report
  // sees `status` and `breaker.state` agree: an open breaker is degraded even
  // when one probe happens to succeed.
  const healthy = breaker.state !== 'open';
  const mode = authMode();
  const storage = storageDriver();
  const enabled = storeEnabled();
  const report = {
    status: healthy ? 'ok' : 'degraded',
    // Counters below are per-process/per-machine (they reset on restart and
    // differ across replicas); machineId + processStartedAt make that
    // explicit instead of silently misleading. usageToday (DB-backed) is
    // the cross-machine aggregate when storage is enabled.
    machineId: os.hostname(),
    processStartedAt: PROCESS_STARTED_AT,
    uptimeSec: Math.round(process.uptime()),
    // #294: auth-state visibility — modes/flags only, never secret values.
    auth: {
      mode,
      storage,
      workosConfigured: workosConfigured(),
      adminConfigured: adminConfigured(),
      enforced: enabled && mode !== 'off'
    },
    cache: { ...cacheStats },
    coalesce: { joined: coalesceStats.joined },
    breaker,
    retry: { ...retryStats },
    egress: egressStats(),
    recentEvents: events.slice(-10).reverse()
  };
  if (enabled) {
    try {
      const row = await getStore().one(
        'SELECT COALESCE(SUM(calls), 0) AS calls, COALESCE(SUM(credits), 0) AS credits FROM usage_daily WHERE day = CURRENT_DATE'
      );
      report.usageToday = { calls: Number(row?.calls ?? 0), credits: Number(row?.credits ?? 0) };
    } catch {
      report.usageToday = null;
    }
  }
  if (!probe) return report;

  const upstreamOk = await probeUpstream();
  report.probe = { ok: upstreamOk };
  report.status = upstreamOk && breaker.state !== 'open' ? 'ok' : 'degraded';
  return report;
};

/** Test helper: drop all recorded events and alert throttle state. */
export const resetIntegrity = () => {
  events.length = 0;
  for (const k of Object.keys(lastAlertAt)) delete lastAlertAt[k];
};
