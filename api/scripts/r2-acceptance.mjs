#!/usr/bin/env node
'use strict';

/**
 * R2 acceptance gate — the ladder's "a key you can manage without a human".
 *
 * Runs the real CLI, the real server and the real database (DATABASE_URL), then
 * asserts what the customer is promised: rotation keeps the old key alive until
 * the grace window closes, revocation is immediate, an IP allowlist holds, and
 * /v2/me reads your own org only. Exits non-zero on the first broken promise.
 *
 *   DATABASE_URL=... node scripts/r2-acceptance.mjs
 */

import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const PORT = process.env.PORT || 3399;
const BASE = `http://127.0.0.1:${PORT}`;
const org = `acc_${crypto.randomBytes(3).toString('hex')}`;
const failures = [];
const API_ROOT = fileURLToPath(new URL('..', import.meta.url));
const APIKEY = fileURLToPath(new URL('./apikey.mjs', import.meta.url));

function cli (args, { allowFailure = false } = {}) {
  try {
    return execFileSync(process.execPath, [APIKEY, ...args], { cwd: API_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (err) {
    if (allowFailure) return `${err.stdout || ''}${err.stderr || ''}`;
    throw err;
  }
}

function fields (out) {
  return Object.fromEntries(out.trim().split('\n').map((line) => line.split('=')).filter((kv) => kv.length === 2));
}

async function call (path, key) {
  const res = await fetch(`${BASE}${path}`, { headers: key ? { authorization: `Bearer ${key}` } : {}, redirect: 'manual' });
  let body;
  try { body = await res.clone().json(); } catch { body = await res.text(); }
  return { status: res.status, headers: res.headers, body };
}

function check (name, ok, detail) {
  if (ok) {
    console.log(`ok   ${name}`);
  } else {
    failures.push(name);
    console.log(`FAIL ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

async function main () {
  if (!process.env.DATABASE_URL) {
    console.error('DATABASE_URL is required: this gate runs against the real engine');
    process.exit(2);
  }

  const first = fields(cli(['create', '--org', org, '--name', 'primary', '--credits', '100']));
  const oldKey = first.key;
  check('create issues a key', /^gpa_/.test(oldKey || ''), JSON.stringify(first));

  const restricted = fields(cli(['create', '--org', org, '--name', 'pinned', '--allow-cidr', '10.0.0.0/8']));
  const meKeys = cli(['list', '--org', org]);

  const server = spawn(process.execPath, [fileURLToPath(new URL('../server.js', import.meta.url))], {
    cwd: API_ROOT,
    // Scheduler off: this gate asserts auth promises with an explicit
    // --credits 100 grant; a boot-time weekly refill would change the balance.
    env: { ...process.env, PORT: String(PORT), GPLAY_AUTH_MODE: 'required', GPLAY_REFILL_SCHEDULER: 'off', GPLAY_IP_SALT: `acc-${org}-0123456789abcdef` },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  const log = [];
  server.stdout.on('data', (d) => log.push(String(d)));
  server.stderr.on('data', (d) => log.push(String(d)));

  try {
    for (let i = 0; i < 60; i++) {
      try {
        const ready = await fetch(`${BASE}/v2/readyz`);
        if (ready.ok) break;
      } catch { /* not up yet */ }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }

    const credits = await call('/v2/me/credits', oldKey);
    check('/v2/me/credits answers 200', credits.status === 200, `${credits.status} ${JSON.stringify(credits.body)}`);
    check('/v2/me/credits reports 100 credits', credits.body?.balance === 100, JSON.stringify(credits.body?.balance));
    check('/v2/me/credits is free', credits.headers.get('x-credits-charged') === '0', credits.headers.get('x-credits-charged'));

    const keys = await call('/v2/me/keys', oldKey);
    check('/v2/me/keys lists both keys', keys.status === 200 && keys.body?.keys?.length === 2, JSON.stringify(keys.body));
    check('/v2/me/keys never leaks a secret', !JSON.stringify(keys.body || {}).includes(oldKey.slice(-32)));

    const rotated = fields(cli(['rotate', '--prefix', first.prefix, '--grace-hours', '1']));
    check('rotate issues a replacement', /^gpa_/.test(rotated.key || ''), JSON.stringify(rotated));

    const duringGrace = await call('/v2/me/credits', oldKey);
    check('old key still works inside the grace window', duringGrace.status === 200, String(duringGrace.status));
    check('grace window is announced', duringGrace.headers.get('deprecation') === 'true' && Boolean(duringGrace.headers.get('sunset')));

    const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await db.connect();
    await db.query('UPDATE api_keys SET grace_until = now() - interval \'1 second\' WHERE prefix = $1', [first.prefix]);
    await db.end();

    const afterGrace = await call('/v2/me/credits', oldKey);
    check('old key stops at grace expiry', afterGrace.status === 401 && afterGrace.body?.code === 'KEY_EXPIRED', JSON.stringify(afterGrace.body));

    const replacement = await call('/v2/me/credits', rotated.key);
    check('replacement key works', replacement.status === 200, String(replacement.status));

    const pinned = await call('/v2/me/credits', restricted.key);
    check('IP allowlist refuses the wrong network', pinned.status === 403 && pinned.body?.code === 'IP_NOT_ALLOWED', JSON.stringify(pinned.body));

    cli(['revoke', '--prefix', rotated.prefix]);
    const revoked = await call('/v2/me/credits', rotated.key);
    check('revocation is immediate', revoked.status === 403 || revoked.status === 401, String(revoked.status));

    const anon = await call('/v2/me/credits');
    check('anonymous callers cannot read an org', anon.status === 401, String(anon.status));

    check('list shows metadata only', meKeys.includes(first.prefix) && !meKeys.includes(oldKey), 'list leaked or omitted the key');
  } finally {
    server.kill('SIGTERM');
    await once(server, 'exit').catch(() => {});
  }

  if (failures.length) {
    console.error(`\n${failures.length} R2 promise(s) broken:\n${log.join('')}`);
    process.exit(1);
  }
  console.log('\nR2 gate green');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
