'use strict';

import { getStore } from '../lib/store/index.js';

/**
 * Apply pending migrations and exit. Safe to run on every deploy: applied
 * versions are recorded in schema_migrations, and a session advisory lock stops
 * two machines from racing.
 *
 *   DATABASE_URL=postgres://... npm run db:migrate
 */
async function main() {
  const store = getStore();
  if (!store) {
    process.stderr.write('GPLAY_STORE=off — nothing to migrate\n');
    process.exit(0);
  }

  try {
    await store.migrate();
    const rows = await store.all('SELECT version FROM schema_migrations ORDER BY version');
    process.stdout.write(`migrated: ${rows.map((row) => row.version).join(', ') || 'none'}\n`);
  } finally {
    await store.close();
  }
}

main().catch((err) => {
  process.stderr.write(`migration failed: ${err.message}\n`);
  process.exit(1);
});
