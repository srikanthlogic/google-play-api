#!/usr/bin/env node
'use strict';

/**
 * Operator CLI for orgs, API keys and credit grants.
 *
 *   node scripts/apikey.mjs create --org <name> --name <label> [--plan free|pro|scale] [--credits 1000]
 *   node scripts/apikey.mjs list --org <name>
 *   node scripts/apikey.mjs revoke --prefix <prefix>
 *   node scripts/apikey.mjs grant --org <name> --credits <n> [--note <text>]
 *
 * The full key is printed exactly once, on create; only its hash is stored.
 */

import crypto from 'node:crypto';
import { getStore } from '../lib/store/index.js';
import { PLANS, getPlan } from '../lib/plans.js';
import { grantCredits, getBalance } from '../lib/ledger.js';

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';
const KEY_PREFIX = 'gpa_';
const PREFIX_LENGTH = 10;
const SECRET_LENGTH = 32;
const SCRYPT_KEYLEN = 32;
const SALT_BYTES = 16;

function base32(length) {
  let out = '';
  for (let i = 0; i < length; i++) {
    out += BASE32[crypto.randomInt(0, BASE32.length)];
  }
  return out;
}

function hashSecret(secret) {
  const salt = crypto.randomBytes(SALT_BYTES);
  const hash = crypto.scryptSync(secret, salt, SCRYPT_KEYLEN);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

function newKey() {
  const prefix = base32(PREFIX_LENGTH);
  const secret = base32(SECRET_LENGTH);
  return {
    key: `${KEY_PREFIX}${prefix}_${secret}`,
    prefix,
    last4: secret.slice(-4),
    hash: hashSecret(secret)
  };
}

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) {
      positional.push(arg);
      continue;
    }
    const eq = arg.indexOf('=');
    if (eq !== -1) {
      flags[arg.slice(2, eq)] = arg.slice(eq + 1);
      continue;
    }
    const name = arg.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) {
      flags[name] = true;
    } else {
      flags[name] = next;
      i += 1;
    }
  }
  return { positional, flags };
}

function fail(message) {
  process.exitCode = 1;
  process.stderr.write(`${message}\n`);
}

function requireFlag(flags, name) {
  const value = flags[name];
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`--${name} is required`);
  }
  return value.trim();
}

function parseCredits(value) {
  if (value === undefined) return undefined;
  const amount = Number(value);
  if (!Number.isInteger(amount) || amount <= 0) {
    throw new Error('--credits must be a positive integer');
  }
  return amount;
}

async function findOrg(store, name) {
  return store.one('SELECT id, name, plan FROM orgs WHERE name = ?', [name]);
}

async function create(store, flags) {
  const orgName = requireFlag(flags, 'org');
  const keyName = requireFlag(flags, 'name');
  const planName = flags.plan === undefined ? 'free' : String(flags.plan);
  if (!Object.prototype.hasOwnProperty.call(PLANS, planName)) {
    throw new Error(`unknown plan: ${planName}`);
  }
  const credits = parseCredits(flags.credits);

  let org = await findOrg(store, orgName);
  const isNewOrg = !org;
  if (!org) {
    org = { id: crypto.randomUUID(), name: orgName, plan: planName };
    await store.exec(
      'INSERT INTO orgs (id, name, plan, created_at) VALUES (?, ?, ?, ?)',
      [org.id, org.name, org.plan, new Date().toISOString()]
    );
  } else if (flags.plan !== undefined) {
    await store.exec('UPDATE orgs SET plan = ? WHERE id = ?', [planName, org.id]);
    org.plan = planName;
  }

  const maxKeys = getPlan(org.plan).maxKeys;
  const { count } = await store.one(
    'SELECT COUNT(*) AS count FROM api_keys WHERE org_id = ? AND status = \'active\'',
    [org.id]
  );
  if (Number(count) >= maxKeys) {
    throw new Error(`org ${orgName} already holds ${count} active keys (plan ${org.plan} allows ${maxKeys}); revoke one first`);
  }

  const generated = newKey();
  await store.exec(
    `INSERT INTO api_keys (id, org_id, name, prefix, last4, hash, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'active', ?)`,
    [crypto.randomUUID(), org.id, keyName, generated.prefix, generated.last4, generated.hash, new Date().toISOString()]
  );

  // Grant on first key only, so re-keying an org never mints free credits.
  const grant = credits === undefined ? (isNewOrg ? getPlan(org.plan).monthlyCredits : 0) : credits;
  if (grant > 0) {
    await grantCredits({ orgId: org.id, credits: grant, note: isNewOrg ? 'initial grant' : 'key grant' });
  }

  process.stdout.write(`key=${generated.key}\n`);
  process.stdout.write(`prefix=${generated.prefix}\n`);
  process.stdout.write(`last4=${generated.last4}\n`);
  process.stdout.write(`org=${orgName}\n`);
}

async function list(store, flags) {
  const orgName = requireFlag(flags, 'org');
  const org = await findOrg(store, orgName);
  if (!org) {
    fail(`unknown org: ${orgName}`);
    return;
  }
  const rows = await store.all(
    'SELECT prefix, last4, status FROM api_keys WHERE org_id = ? ORDER BY created_at, prefix',
    [org.id]
  );
  for (const row of rows) {
    process.stdout.write(`${row.prefix}\t${row.last4}\t${row.status}\t${org.plan}\n`);
  }
}

async function revoke(store, flags) {
  const prefix = requireFlag(flags, 'prefix');
  const { changes } = await store.exec(
    'UPDATE api_keys SET status = \'revoked\', revoked_at = ? WHERE prefix = ? AND status = \'active\'',
    [new Date().toISOString(), prefix]
  );
  if (changes === 0) {
    fail(`unknown key prefix: ${prefix}`);
    return;
  }
  process.stdout.write(`prefix=${prefix}\nstatus=revoked\n`);
}

async function grant(store, flags) {
  const orgName = requireFlag(flags, 'org');
  const credits = parseCredits(flags.credits);
  if (credits === undefined) {
    throw new Error('--credits is required');
  }
  const org = await findOrg(store, orgName);
  if (!org) {
    fail(`unknown org: ${orgName}`);
    return;
  }
  const note = typeof flags.note === 'string' ? flags.note : 'manual grant';
  await grantCredits({ orgId: org.id, credits, note });

  process.stdout.write(`org=${orgName}\n`);
  process.stdout.write(`granted=${credits}\n`);
  process.stdout.write(`balance=${getBalance(org.id)}\n`);
}

function usage() {
  process.stderr.write(
    'usage: apikey.mjs <create|list|revoke|grant> [--org <name>] [--name <label>] ' +
    '[--plan free|pro|scale] [--credits <n>] [--note <text>] [--prefix <prefix>]\n'
  );
}

async function main(argv) {
  const [command, ...rest] = argv;
  const { flags } = parseArgs(rest);

  if (!command) {
    fail('missing command');
    usage();
    return;
  }

  const store = getStore();
  try {
    await store.migrate();
    switch (command) {
    case 'create':
      await create(store, flags);
      break;
    case 'list':
      await list(store, flags);
      break;
    case 'revoke':
      await revoke(store, flags);
      break;
    case 'grant':
      await grant(store, flags);
      break;
    default:
      fail(`unknown command: ${command}`);
      usage();
    }
  } catch (err) {
    fail(err.message);
  } finally {
    await store.close();
  }
}

main(process.argv.slice(2)).catch((err) => {
  fail(err.message);
  process.exitCode = 1;
});
