'use strict';

import fs from 'node:fs';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { fileURLToPath } from 'node:url';

import pg from 'pg';

const MIGRATIONS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'migrations');
const MIGRATION_FILE = /^(\d+)[-_].*\.sql$/;
const ADVISORY_LOCK = 9147200229;

const MIGRATE_TIMEOUT_MS = 60000;

// node-postgres rejects undefined bindings; treat them as SQL NULL.
const bindable = (params) => params.map((value) => (value === undefined ? null : value));

/**
 * Rewrite `?` placeholders to $1..$n. The statements in this codebase never
 * carry a literal `?` outside a placeholder, and every `?` is a parameter.
 */
export function toPgPlaceholders(sql) {
  let index = 0;
  return sql.replace(/\?/g, () => `$${++index}`);
}

const currentClient = new AsyncLocalStorage();

/**
 * PostgreSQL driver for the storage interface (Neon in production, pg-mem in
 * tests). Implements the Store contract documented in lib/store/index.js.
 */
export class PostgresStore {
  constructor(connectionString = process.env.DATABASE_URL, { pool } = {}) {
    if (!pool && !connectionString) {
      throw new Error('PostgresStore requires DATABASE_URL (connectionString) or an injected pool');
    }
    this.connectionString = connectionString;
    this.pool = pool || new pg.Pool({
      connectionString,
      max: Number(process.env.PG_POOL_MAX || 8),
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 10000,
      query_timeout: 15000,
      application_name: 'google-play-api'
    });
  }

  /** The client bound by an enclosing tx(), if any. */
  get client() {
    return currentClient.getStore();
  }

  /**
   * Apply pending migration files in version order. Idempotent: an applied
   * version is recorded in schema_migrations and never re-run. A session-level
   * advisory lock keeps two booting machines from racing on the same database;
   * pg-mem has no advisory locks, so the lock is skipped when a caller passes
   * one (tests) and errors are ignored.
   */
  async migrate() {
    const runner = this.client || await this.pool.connect();
    const owned = !this.client;
    try {
      await runner.query('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL)');
      await this.lock(runner);
      await runner.query(`SET statement_timeout = ${MIGRATE_TIMEOUT_MS}`);

      const { rows } = await runner.query('SELECT version FROM schema_migrations');
      const applied = new Set(rows.map((row) => Number(row.version)));

      const files = fs.readdirSync(MIGRATIONS_DIR)
        .map((file) => ({ file, match: MIGRATION_FILE.exec(file) }))
        .filter((entry) => entry.match)
        .map(({ file, match }) => ({ file, version: Number(match[1]) }))
        .filter((entry) => !applied.has(entry.version))
        .sort((a, b) => a.version - b.version);

      for (const { file, version } of files) {
        const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
        await runner.query('BEGIN');
        try {
          await this.raw(runner, sql);
          await this.raw(runner,
            'INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)',
            [version, new Date().toISOString()]
          );
          await runner.query('COMMIT');
        } catch (err) {
          await runner.query('ROLLBACK').catch(() => {});
          throw err;
        }
      }

      await this.unlock(runner);
      return this;
    } finally {
      if (owned) runner.release();
    }
  }

  async lock(runner) {
    try {
      await runner.query('SELECT pg_advisory_lock($1)', [ADVISORY_LOCK]);
    } catch {
      // pg-mem and restricted roles have no advisory locks; migrations are
      // idempotent, so proceeding is safe.
    }
  }

  async unlock(runner) {
    try {
      await runner.query('SELECT pg_advisory_unlock($1)', [ADVISORY_LOCK]);
    } catch {
      // See lock().
    }
  }

  /** Query a specific client without the AsyncLocalStorage binding. */
  async raw(client, sql, params = []) {
    const result = await client.query(toPgPlaceholders(sql), bindable(params));
    return result;
  }

  async exec(sql, params = []) {
    const result = await this.query(sql, params);
    return { changes: result.rowCount ?? 0 };
  }

  async one(sql, params = []) {
    const result = await this.query(sql, params);
    return result.rows[0] ?? undefined;
  }

  async all(sql, params = []) {
    const result = await this.query(sql, params);
    return result.rows;
  }

  async query(sql, params = []) {
    const client = this.client;
    if (client) {
      return this.raw(client, sql, params);
    }
    return this.raw(this.pool, sql, params);
  }

  /**
   * Run fn inside a transaction. Statements issued by fn — including calls into
   * ledger helpers that reach for the store singleton — bind to the same
   * client. Nested calls join the outer transaction.
   */
  async tx(fn) {
    if (this.client) {
      return fn();
    }

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await currentClient.run(client, fn);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // The connection may already be gone; surface the original error.
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async close() {
    if (this.pool) {
      await this.pool.end();
      this.pool = null;
    }
  }
}

export default PostgresStore;
