'use strict';

/**
 * Storage facade for the SaaS substrate.
 *
 * E1 decision (2026-12-02): PostgreSQL is the system of record — Neon in
 * production, a local PostgreSQL 15 in tests, both through lib/store/postgres.js.
 * One dialect, one driver: a statement that passes a test cannot then fail on
 * the real database because of emulation drift. DuckDB was rejected (OLAP,
 * single writer); SQLite would have meant maintaining a second dialect.
 *
 * GPLAY_STORE=off disables the substrate for local scraping work (no auth, no
 * metering); the server then serves unauthenticated traffic exactly as v1 did.
 * Every method is async because every PostgreSQL client is.
 */

import { PostgresStore } from './postgres.js';

export class Store {
  /* eslint-disable no-unused-vars */
  async migrate() {
    throw new Error('migrate() not implemented');
  }

  async exec(sql, params = []) {
    throw new Error('exec() not implemented');
  }

  async one(sql, params = []) {
    throw new Error('one() not implemented');
  }

  async all(sql, params = []) {
    throw new Error('all() not implemented');
  }

  async tx(fn) {
    throw new Error('tx() not implemented');
  }

  async close() {
    throw new Error('close() not implemented');
  }
  /* eslint-enable no-unused-vars */
}

let store;
let initialized = false;

/**
 * Return the process-wide store singleton.
 *
 * GPLAY_STORE=postgres (the default when DATABASE_URL is set) connects to
 * PostgreSQL; GPLAY_STORE=off disables the substrate entirely (no auth, no
 * metering) so a developer can scrape locally without a database.
 */
/**
 * Effective storage driver name for diagnostics/health: `off` when
 * GPLAY_STORE is off/none or unset without DATABASE_URL, `postgres` when
 * configured (explicitly or via DATABASE_URL). Unknown values are returned
 * lowercased/trimmed so health can report the misconfiguration without
 * crashing the report.
 */
export function storageDriver(env = process.env) {
  const configured = env.GPLAY_STORE;
  const driver = String(configured || (env.DATABASE_URL ? 'postgres' : 'off')).trim().toLowerCase();
  if (driver === 'off' || driver === 'none') return 'off';
  if (driver === 'postgres' || driver === 'pg') return 'postgres';
  return driver;
}

export function getStore() {
  if (!initialized) {
    initialized = true;
    const configured = process.env.GPLAY_STORE;
    const driver = storageDriver(process.env);

    if (driver === 'off') {
      store = null;
    } else if (driver === 'postgres') {
      store = new PostgresStore(process.env.DATABASE_URL);
    } else {
      throw new Error(`Unknown GPLAY_STORE driver: ${configured}`);
    }
  }
  return store;
}

/** Test helper: drop the singleton so the next getStore() builds a fresh one. */
export function resetStore() {
  store = undefined;
  initialized = false;
}

/** True when a storage driver is configured; false for GPLAY_STORE=off. */
export function storeEnabled() {
  return getStore() !== null;
}
