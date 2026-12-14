'use strict';

/**
 * B9: App history / change detection.
 * Captures lightweight snapshots of tracked fields every time an app detail
 * response is validated, and exposes the timeline + field-level diffs.
 *
 * Storage: Postgres `app_history_snapshots` when the store is enabled
 * (shared across machines — the old per-machine .data/*.jsonl files
 * fragmented history between Fly machines and reset on every restart;
 * migration 005). Falls back to append-only JSONL files when storage is
 * off, or whenever HISTORY_DIR is set (explicit file override for dev/tests). Never on the
 * request critical path: callers invoke snapshotApp without awaiting.
 */

import { promises as fsp } from 'node:fs';
import path from 'node:path';
import logger from './logger.js';
import { getStore, storeEnabled } from './store/index.js';

const TRACKED_FIELDS = ['version', 'score', 'ratings', 'price', 'priceText', 'currency', 'contentRating', 'updated'];

// In-memory last-known snapshot per app|locale so we skip unchanged writes
// without re-reading storage on every request. Seeded lazily from storage.
const lastSnapshot = new Map();

function snapshotDir () {
  return process.env.HISTORY_DIR || '.data/history';
}

/** DB storage unless explicitly overridden to files (dev/tests via HISTORY_DIR). */
function storageIsDb () {
  return storeEnabled() && !process.env.HISTORY_DIR;
}

function snapshotFile (appId) {
  return path.join(snapshotDir(), `${encodeURIComponent(appId)}.jsonl`);
}

function memKey (appId, country, lang) {
  return `${appId}|${country || ''}|${lang || ''}`;
}

function extractSnapshot (appId, app) {
  const snap = { at: new Date().toISOString(), appId };
  for (const field of TRACKED_FIELDS) {
    if (app[field] !== undefined && app[field] !== null && typeof app[field] !== 'object') {
      snap[field] = app[field];
    }
  }
  return snap;
}

async function loadLastSnapshot (appId, country, lang) {
  const key = memKey(appId, country, lang);
  if (lastSnapshot.has(key)) return lastSnapshot.get(key);
  let last = null;
  try {
    if (storageIsDb()) {
      const row = await getStore().one(
        'SELECT snapshot FROM app_history_snapshots WHERE app_id = ? AND country = ? AND lang = ? ORDER BY id DESC LIMIT 1',
        [appId, country, lang]
      );
      last = row?.snapshot || null;
    } else {
      const raw = await fsp.readFile(snapshotFile(appId), 'utf8');
      const lines = raw.split('\n').filter(Boolean);
      last = lines.length ? JSON.parse(lines[lines.length - 1]) : null;
    }
  } catch {
    last = null; // no history yet
  }
  lastSnapshot.set(key, last);
  return last;
}

async function persistSnapshot (snap, country, lang) {
  if (storageIsDb()) {
    await getStore().exec(
      'INSERT INTO app_history_snapshots (app_id, country, lang, snapshot) VALUES (?, ?, ?, ?::jsonb)',
      [snap.appId, country, lang, JSON.stringify(snap)]
    );
    return;
  }
  await fsp.mkdir(snapshotDir(), { recursive: true });
  await fsp.appendFile(snapshotFile(snap.appId), `${JSON.stringify(snap)}\n`);
}

/**
 * Record a snapshot for an app. Fire-and-forget by design: callers invoke
 * this without await so a slow write can never block a response.
 */
export function snapshotApp (app, country = 'US', lang = 'en') {
  if (!app || !app.appId) return Promise.resolve(false);
  const appId = app.appId;
  const key = memKey(appId, country, lang);
  return loadLastSnapshot(appId, country, lang).then((prev) => {
    if (prev) {
      const changed = TRACKED_FIELDS.some((f) =>
        prev[f] !== undefined && prev[f] !== app[f]);
      if (!changed) return false;
    }
    const snap = extractSnapshot(appId, app);
    lastSnapshot.set(key, snap);
    return persistSnapshot(snap, country, lang)
      .then(() => true)
      .catch((err) => {
        logger.warn({ errMessage: err.message }, 'History write failed');
        return false;
      });
  }).catch((err) => {
    logger.warn({ errMessage: err.message }, 'History snapshot failed');
    return false;
  });
}

/** Test helper: forget in-memory last-known snapshots (per HISTORY_DIR). */
export function resetHistoryCache () {
  lastSnapshot.clear();
}

/**
 * Coverage summary for a timeline (#258). Lets a caller tell "no changes since
 * the baseline" from "PlayPulse has never observed this app" — a cold read
 * previously returned `[]` either way. `baselineAt`/`firstObservation` are the
 * oldest snapshot's timestamp (null when the timeline is empty); `snapshots` is
 * how many observations back the answer.
 */
export function coverageOf (snapshots) {
  const first = snapshots.length ? snapshots[0].at ?? null : null;
  const last = snapshots.length ? snapshots[snapshots.length - 1].at ?? null : null;
  return {
    baselineAt: first,
    snapshots: snapshots.length,
    firstObservation: first,
    lastObservation: last
  };
}

/** Full snapshot timeline for one app (oldest first). Locale filters optional. */
export async function getHistory (appId, country, lang) {
  try {
    if (storageIsDb()) {
      const clauses = ['app_id = ?'];
      const params = [appId];
      if (country) { clauses.push('country = ?'); params.push(country); }
      if (lang) { clauses.push('lang = ?'); params.push(lang); }
      const rows = await getStore().all(
        `SELECT snapshot FROM app_history_snapshots WHERE ${clauses.join(' AND ')} ORDER BY id ASC`,
        params
      );
      return rows.map((row) => row.snapshot).filter(Boolean);
    }
    const raw = await fsp.readFile(snapshotFile(appId), 'utf8');
    return raw.split('\n').filter(Boolean).map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    }).filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * Field-level diffs between consecutive snapshots after `since` (ISO date).
 * Pure over an already-loaded timeline so the route can read it once and
 * report coverage + changes from the same list (#258).
 */
export function diffSnapshots (snaps, since) {
  const sinceMs = since ? Date.parse(since) : NaN;
  const changes = [];
  for (let i = 1; i < snaps.length; i++) {
    const prev = snaps[i - 1];
    const cur = snaps[i];
    if (!Number.isNaN(sinceMs) && Date.parse(cur.at) < sinceMs) continue;
    for (const field of TRACKED_FIELDS) {
      if (field in prev && field in cur && prev[field] !== cur[field]) {
        changes.push({ field, from: prev[field], to: cur[field], at: cur.at });
      }
    }
  }
  return changes;
}

/** Field-level diffs between consecutive snapshots after `since` (ISO date). */
export async function getChanges (appId, since, country, lang) {
  return diffSnapshots(await getHistory(appId, country, lang), since);
}
