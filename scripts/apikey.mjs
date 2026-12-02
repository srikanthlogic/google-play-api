#!/usr/bin/env node
'use strict';

/**
 * Operator CLI for orgs, API keys and credit grants.
 *
 *   node scripts/apikey.mjs create --org <name> --name <label> [--plan free|pro|scale] [--credits 1000] [--allow-cidr <cidr>]...
 *   node scripts/apikey.mjs list --org <name>
 *   node scripts/apikey.mjs revoke --prefix <prefix>
 *   node scripts/apikey.mjs rotate --prefix <prefix> [--grace-hours 24] [--allow-cidr <cidr>]...
 *   node scripts/apikey.mjs grant --org <name> --credits <n> [--note <text>]
 *
 * The full key is printed exactly once, on create or rotate; only its hash is
 * stored. Every lifecycle action appends an audit_events row; an audit failure
 * is logged but never aborts the key operation.
 */

import crypto from 'node:crypto';
import { getStore } from '../lib/store/index.js';
import { PLANS, getPlan } from '../lib/plans.js';
import { grantCredits, getBalance } from '../lib/ledger.js';
import { parseCidr } from '../lib/net/cidr.js';
import logger from '../lib/logger.js';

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

/** `--allow-cidr` is repeatable; every other flag keeps last-one-wins. */
function setFlag(flags, name, value) {
  if (name !== 'allow-cidr') {
    flags[name] = value;
    return;
  }
  if (flags[name] === undefined) {
    flags[name] = value;
  } else {
    flags[name] = Array.isArray(flags[name]) ? [...flags[name], value] : [flags[name], value];
  }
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
      setFlag(flags, arg.slice(2, eq), arg.slice(eq + 1));
      continue;
    }
    const name = arg.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) {
      setFlag(flags, name, true);
    } else {
      setFlag(flags, name, next);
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

function parseGraceHours(value) {
  if (value === undefined) return 24;
  const hours = Number(value);
  if (!Number.isInteger(hours) || hours < 0 || hours > 168) {
    throw new Error('--grace-hours must be an integer between 0 and 168');
  }
  return hours;
}

/** Null means unrestricted; repeated flags become a JSONB array. */
function parseAllowlist(flags) {
  const value = flags['allow-cidr'];
  if (value === undefined) return null;
  const entries = Array.isArray(value) ? value : [value];
  const cidrs = entries.map((entry) => {
    if (typeof entry !== 'string' || !entry.trim()) {
      throw new Error('--allow-cidr requires a CIDR value');
    }
    const cidr = entry.trim();
    if (!parseCidr(cidr)) {
      throw new Error(`invalid CIDR for --allow-cidr: ${cidr}`);
    }
    return cidr;
  });
  return [...new Set(cidrs)];
}

function allowlistParam(allowlist) {
  return allowlist === null ? null : JSON.stringify(allowlist);
}

/**
 * Append one audit row. The audit trail is valuable but secondary: a failed
 * insert must never undo or abort the key operation that already happened.
 */
async function writeAudit(store, { orgId, keyId = null, action, target, name = null, prefix = null, allowlist = null }) {
  try {
    await store.exec(
      `INSERT INTO audit_events (org_id, key_id, actor, action, target, meta)
       VALUES (?, ?, 'cli', ?, ?, ?::jsonb)`,
      [orgId, keyId, action, target, JSON.stringify({ name, prefix, allowlist })]
    );
  } catch (err) {
    logger.error({ err: err.message, action, target }, 'audit event write failed');
  }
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
  const allowlist = parseAllowlist(flags);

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
  const keyId = crypto.randomUUID();
  await store.exec(
    `INSERT INTO api_keys (id, org_id, name, prefix, last4, hash, status, created_at, ip_allowlist)
     VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?::jsonb)`,
    [
      keyId,
      org.id,
      keyName,
      generated.prefix,
      generated.last4,
      generated.hash,
      new Date().toISOString(),
      allowlistParam(allowlist)
    ]
  );
  await writeAudit(store, {
    orgId: org.id,
    keyId,
    action: 'create',
    target: keyId,
    name: keyName,
    prefix: generated.prefix,
    allowlist
  });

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
  const row = await store.one(
    'SELECT id, org_id, name, prefix, status, ip_allowlist FROM api_keys WHERE prefix = ?',
    [prefix]
  );
  if (!row) {
    fail(`unknown key prefix: ${prefix}`);
    return;
  }
  if (row.status !== 'active') {
    fail(`key prefix ${prefix} is already ${row.status}`);
    return;
  }

  const { changes } = await store.exec(
    'UPDATE api_keys SET status = \'revoked\', revoked_at = ? WHERE id = ? AND status = \'active\'',
    [new Date().toISOString(), row.id]
  );
  if (changes === 0) {
    fail(`key prefix ${prefix} could not be revoked`);
    return;
  }

  await writeAudit(store, {
    orgId: row.org_id,
    keyId: row.id,
    action: 'revoke',
    target: row.id,
    name: row.name,
    prefix: row.prefix,
    allowlist: row.ip_allowlist
  });
  process.stdout.write(`prefix=${prefix}\nstatus=revoked\n`);
}

async function rotate(store, flags) {
  const prefix = requireFlag(flags, 'prefix');
  const graceHours = parseGraceHours(flags['grace-hours']);
  const allowlist = parseAllowlist(flags);

  const old = await store.one(
    `SELECT k.id, k.org_id, k.name, k.prefix, k.status, o.name AS org_name
     FROM api_keys k JOIN orgs o ON o.id = k.org_id WHERE k.prefix = ?`,
    [prefix]
  );
  if (!old) {
    fail(`unknown key prefix: ${prefix}`);
    return;
  }
  if (old.status !== 'active') {
    fail(`cannot rotate a ${old.status} key: ${prefix}`);
    return;
  }

  const generated = newKey();
  const newId = crypto.randomUUID();
  const now = new Date();
  const graceUntil = new Date(now.getTime() + graceHours * 60 * 60 * 1000);
  const newName = `${old.name} (rotated)`;

  await store.tx(async () => {
    // The old key stays active; grace_until is what ends it after the window.
    await store.exec('UPDATE api_keys SET grace_until = ? WHERE id = ?', [graceUntil.toISOString(), old.id]);
    await store.exec(
      `INSERT INTO api_keys
         (id, org_id, name, prefix, last4, hash, status, created_at, rotated_from, ip_allowlist)
       VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?, ?::jsonb)`,
      [
        newId,
        old.org_id,
        newName,
        generated.prefix,
        generated.last4,
        generated.hash,
        now.toISOString(),
        old.id,
        allowlistParam(allowlist)
      ]
    );
  });

  await writeAudit(store, {
    orgId: old.org_id,
    keyId: newId,
    action: 'rotate',
    target: newId,
    name: newName,
    prefix: generated.prefix,
    allowlist
  });

  process.stdout.write(`key=${generated.key}\n`);
  process.stdout.write(`prefix=${generated.prefix}\n`);
  process.stdout.write(`last4=${generated.last4}\n`);
  process.stdout.write(`org=${old.org_name}\n`);
  process.stdout.write(`graceUntil=${graceUntil.toISOString()}\n`);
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
  await writeAudit(store, {
    orgId: org.id,
    action: 'grant',
    target: org.id
  });

  process.stdout.write(`org=${orgName}\n`);
  process.stdout.write(`granted=${credits}\n`);
  process.stdout.write(`balance=${getBalance(org.id)}\n`);
}

function usage() {
  process.stderr.write(
    'usage: apikey.mjs <create|list|revoke|rotate|grant> [--org <name>] [--name <label>] ' +
    '[--plan free|pro|scale] [--credits <n>] [--note <text>] [--prefix <prefix>] ' +
    '[--grace-hours <0..168>] [--allow-cidr <cidr>]...\n'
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
    case 'rotate':
      await rotate(store, flags);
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
