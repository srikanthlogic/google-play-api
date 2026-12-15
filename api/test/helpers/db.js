'use strict';

import crypto from 'node:crypto';
import pg from 'pg';

/**
 * Test database helper.
 *
 * Storage tests run against a real PostgreSQL server — the same engine as
 * production (Neon). Point TEST_DATABASE_URL at a throwaway database; each test
 * gets its own schema so suites can run in parallel and leave nothing behind.
 * Without TEST_DATABASE_URL the storage tests skip loudly instead of passing
 * against an emulator with different transaction semantics.
 */
export function testDatabaseUrl() {
  return process.env.TEST_DATABASE_URL || '';
}

export function skipWithoutDb(t) {
  if (testDatabaseUrl()) return false;
  t.skip('TEST_DATABASE_URL not set — storage tests need a real PostgreSQL server');
  return true;
}

function withSearchPath(url, schema) {
  const options = `-c search_path=${schema}`;
  const separator = url.includes('?') ? '&' : '?';
  return `${url}${separator}options=${encodeURIComponent(options)}`;
}

/**
 * Create an empty schema and return a DSN bound to it plus a drop() callback.
 * @param {string} label short name used in the schema identifier (ASCII only)
 */
export async function createSchema(label) {
  const admin = new pg.Pool({ connectionString: testDatabaseUrl(), max: 1 });
  const schema = `t_${label}_${process.pid}_${crypto.randomBytes(3).toString('hex')}`.toLowerCase();

  try {
    await admin.query(`CREATE SCHEMA ${schema}`);
  } finally {
    await admin.end();
  }

  return {
    schema,
    url: withSearchPath(testDatabaseUrl(), schema),
    async drop() {
      const closer = new pg.Pool({ connectionString: testDatabaseUrl(), max: 1 });
      try {
        await closer.query(`DROP SCHEMA ${schema} CASCADE`);
      } finally {
        await closer.end();
      }
    }
  };
}
