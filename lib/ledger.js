'use strict';

import { getStore } from './store/index.js';
import { AppError, BadRequestError } from './errors.js';

/**
 * Append-only credit ledger backed by PostgreSQL (Neon in production, a local
 * PostgreSQL 15 in tests).
 *
 * Ledger rows are never updated or deleted: balance is SUM(delta). Debits run
 * inside a transaction so concurrent requests cannot both spend the same
 * credits, and request_id is UNIQUE (partial index) so a retried request is
 * charged once. The unique index is the authority; the pre-read below only
 * avoids writing a row that would be discarded.
 */

export class InsufficientCreditsError extends AppError {
  constructor(message = 'Insufficient credits') {
    super(message, 402);
    this.code = 'INSUFFICIENT_CREDITS';
  }
}

const UNIQUE_VIOLATION = '23505';

const balanceCaches = new WeakMap();

function cacheFor(store) {
  let cache = balanceCaches.get(store);
  if (!cache) {
    cache = new Map();
    balanceCaches.set(store, cache);
  }
  return cache;
}

function invalidate(store, orgId) {
  cacheFor(store).delete(orgId);
}

async function sumBalance(store, orgId) {
  const row = await store.one(
    'SELECT COALESCE(SUM(delta), 0) AS balance FROM ledger WHERE org_id = ?',
    [orgId]
  );
  return Number(row?.balance ?? 0);
}

function requireOrgId(orgId) {
  if (typeof orgId !== 'string' || !orgId.trim()) {
    throw new BadRequestError('orgId is required');
  }
}

function requireCredits(credits, field = 'credits') {
  const value = Number(credits);
  if (!Number.isInteger(value) || value <= 0) {
    throw new BadRequestError(`${field} must be a positive integer`);
  }
  return value;
}

function nowIso() {
  return new Date().toISOString();
}

async function alreadyRecorded(store, requestId) {
  if (requestId === undefined || requestId === null) return false;
  const row = await store.one('SELECT 1 AS seen FROM ledger WHERE request_id = ?', [requestId]);
  return Boolean(row);
}

async function insertLedger(store, sql, params) {
  try {
    const { changes } = await store.exec(sql, params);
    return changes > 0;
  } catch (err) {
    // A concurrent duplicate lost the race against the partial unique index.
    if (err?.code === UNIQUE_VIOLATION) return false;
    throw err;
  }
}

/**
 * Add credits to an org. A repeated requestId is a no-op, not a double grant.
 * @returns {Promise<{ balance: number, granted: boolean }>}
 */
export async function grantCredits({ orgId, credits, note, requestId } = {}) {
  requireOrgId(orgId);
  const amount = requireCredits(credits);
  const store = getStore();

  const inserted = await insertLedger(
    store,
    `INSERT INTO ledger (org_id, key_id, kind, delta, endpoint, cost, request_id, note, created_at)
     VALUES (?, NULL, 'grant', ?, NULL, NULL, ?, ?, ?)`,
    [orgId, amount, requestId ?? null, note ?? null, nowIso()]
  );

  invalidate(store, orgId);

  return { balance: await getBalance(orgId), granted: inserted };
}

/**
 * Atomically spend credits. Throws InsufficientCreditsError when the balance
 * cannot cover the cost; a repeated requestId returns the current balance with
 * charged: false. A zero cost never writes a row.
 * @returns {Promise<{ balance: number, charged: boolean }>}
 */
export async function deductCredits({ orgId, keyId, cost, endpoint, requestId } = {}) {
  requireOrgId(orgId);
  const store = getStore();
  const amount = Number(cost);

  if (!Number.isInteger(amount) || amount < 0) {
    throw new BadRequestError('cost must be a non-negative integer');
  }

  if (amount === 0) {
    return { balance: await getBalance(orgId), charged: false };
  }

  if (await alreadyRecorded(store, requestId)) {
    return { balance: await getBalance(orgId), charged: false };
  }

  return store.tx(async () => {
    // FOR UPDATE on the org row serialises concurrent debits for one org, so the
    // balance read below cannot be spent twice by two connections.
    await store.one('SELECT id FROM orgs WHERE id = ? FOR UPDATE', [orgId]).catch(() => undefined);

    const balance = await sumBalance(store, orgId);
    if (balance < amount) {
      throw new InsufficientCreditsError(
        `Insufficient credits: balance ${balance}, cost ${amount}`
      );
    }

    const inserted = await insertLedger(
      store,
      `INSERT INTO ledger (org_id, key_id, kind, delta, endpoint, cost, request_id, note, created_at)
       VALUES (?, ?, 'debit', ?, ?, ?, ?, NULL, ?)`,
      [orgId, keyId ?? null, -amount, endpoint ?? null, amount, requestId ?? null, nowIso()]
    );

    invalidate(store, orgId);

    if (!inserted) {
      return { balance: await sumBalance(store, orgId), charged: false };
    }
    // Usage rollup in the SAME transaction: one round-trip instead of a
    // separate post-response insert per debit (throughput, #238/perf pass).
    if (endpoint) {
      await upsertUsage(store, { orgId, keyId: keyId ?? '', endpoint, cost: amount });
    }
    return { balance: balance - amount, charged: true };
  });
}

/** Current balance from the per-store cache, falling back to SUM(delta). */
export async function getBalance(orgId) {
  requireOrgId(orgId);
  const store = getStore();
  const cache = cacheFor(store);
  if (cache.has(orgId)) {
    return cache.get(orgId);
  }
  const balance = await sumBalance(store, orgId);
  cache.set(orgId, balance);
  return balance;
}

/** Authoritative SUM(delta), bypassing the cache and refreshing it. */
export async function recomputeBalance(orgId) {
  requireOrgId(orgId);
  const store = getStore();
  const balance = await sumBalance(store, orgId);
  cacheFor(store).set(orgId, balance);
  return balance;
}

async function upsertUsage(store, { orgId, keyId, endpoint, cost, day } = {}) {
  const bucket = day || nowIso().slice(0, 10);
  await store.exec(
    `INSERT INTO usage_daily (org_id, key_id, day, endpoint, calls, credits)
     VALUES (?, ?, ?, ?, 1, ?)
     ON CONFLICT (org_id, key_id, day, endpoint)
     DO UPDATE SET calls = usage_daily.calls + 1, credits = usage_daily.credits + excluded.credits`,
    [orgId, keyId ?? '', bucket, endpoint, cost]
  );
}

/** Upsert the daily usage rollup for one org/key/endpoint combination. */
export async function recordUsage({ orgId, keyId, endpoint, cost, day } = {}) {
  requireOrgId(orgId);
  if (typeof endpoint !== 'string' || !endpoint.trim()) {
    throw new BadRequestError('endpoint is required');
  }
  const credits = Number(cost);
  if (!Number.isInteger(credits) || credits < 0) {
    throw new BadRequestError('cost must be a non-negative integer');
  }
  await upsertUsage(getStore(), { orgId, keyId: keyId ?? '', endpoint, cost: credits, day });
}

/** Credits already spent anonymously from one IP hash on one day. */
export async function getAnonSpend(ipHash, day) {
  if (typeof ipHash !== 'string' || !ipHash.trim()) {
    throw new BadRequestError('ipHash is required');
  }
  const row = await getStore().one(
    'SELECT credits FROM anon_daily WHERE ip_hash = ? AND day = ?',
    [ipHash, day]
  );
  return Number(row?.credits ?? 0);
}

/** Add to the anonymous daily spend for an IP hash. */
export async function addAnonSpend(ipHash, day, credits) {
  if (typeof ipHash !== 'string' || !ipHash.trim()) {
    throw new BadRequestError('ipHash is required');
  }
  const amount = Number(credits);
  if (!Number.isInteger(amount) || amount < 0) {
    throw new BadRequestError('credits must be a non-negative integer');
  }
  await getStore().exec(
    `INSERT INTO anon_daily (ip_hash, day, credits)
     VALUES (?, ?, ?)
     ON CONFLICT (ip_hash, day)
     DO UPDATE SET credits = anon_daily.credits + excluded.credits`,
    [ipHash, day, amount]
  );
  return getAnonSpend(ipHash, day);
}
