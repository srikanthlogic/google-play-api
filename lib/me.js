'use strict';

import { z } from 'zod';

import { getStore } from './store/index.js';
import { getBalance } from './ledger.js';
import { getPlan } from './plans.js';
import { problemDetails } from './errors.js';
import { MeCreditsSchema, MeUsageSchema, MeKeysSchema, InvoiceSchema, MeInvoicesSchema, CreateKeyRequestSchema, MeCreatedKeySchema } from './schemas.js';
import crypto from 'node:crypto';

import { createInvoice, invoiceView, listInvoices } from './billing/xlm.js';
import { newKey } from './apiKeyGen.js';

/**
 * R2/D9 (#142): self-service reads for an authenticated org.
 *
 * Every query filters on the org id supplied by the auth middleware — never on
 * anything the client sends. Keys are identified by prefix, so a caller can
 * only ever see the rows that belong to its own org.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

const UsageQuerySchema = z.object({
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  groupBy: z.enum(['endpoint', 'day', 'key']).optional()
});

/** Today as YYYY-MM-DD (UTC), matching the usage_daily day column. */
function todayUtc(now = new Date()) {
  return now.toISOString().slice(0, 10);
}

function shiftDays(day, delta) {
  return new Date(Date.parse(`${day}T00:00:00.000Z`) + delta * DAY_MS).toISOString().slice(0, 10);
}

/** Inclusive number of calendar days in [from, to]. */
function daySpan(from, to) {
  return Math.round((Date.parse(`${to}T00:00:00.000Z`) - Date.parse(`${from}T00:00:00.000Z`)) / DAY_MS) + 1;
}

/** Monday-start ISO week bounds (UTC), matching the weekly refill cycle. */
function weekBounds(now = new Date()) {
  const midnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const mondayOffset = (now.getUTCDay() + 6) % 7;
  const start = midnight - mondayOffset * DAY_MS;
  return {
    start: new Date(start).toISOString().slice(0, 10),
    end: new Date(start + 7 * DAY_MS).toISOString().slice(0, 10)
  };
}

function toIso(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function toCount(value) {
  return Number(value ?? 0);
}

function validationProblem(req, res, message, { code = 'VALIDATION_ERROR', type } = {}) {
  const error = new Error(message);
  error.code = code;
  const problem = problemDetails(error, req, 400);
  if (type) problem.type = type;
  res.status(400).type('application/problem+json').json(problem);
}

/**
 * Validate the usage query string. Unknown query params are ignored by
 * convention (the repo's v2 contract), so only the three documented keys are
 * considered.
 * @returns {{ value: { from: string, to: string, groupBy: string } } | { error: string, code: string }}
 */
export function parseUsageQuery(raw = {}, now = new Date(), { defaultGroupBy = 'endpoint' } = {}) {
  const parsed = UsageQuerySchema.safeParse({
    from: raw.from,
    to: raw.to,
    groupBy: raw.groupBy
  });

  if (!parsed.success) {
    return {
      error: parsed.error.issues
        .map((issue) => `${issue.path.join('.') || 'query'}: ${issue.message}`)
        .join('; '),
      code: 'VALIDATION_ERROR'
    };
  }

  const to = parsed.data.to || todayUtc(now);
  const from = parsed.data.from || shiftDays(to, -29);

  if (from > to) {
    return { error: 'from must be on or before to', code: 'INVALID_RANGE' };
  }
  if (daySpan(from, to) > 366) {
    return { error: 'The requested range must not exceed 366 days', code: 'INVALID_RANGE' };
  }

  return {
    value: {
      from,
      to,
      groupBy: parsed.data.groupBy || defaultGroupBy
    }
  };
}

/** Credits, plan allowance and active-key count for one org. */
export async function getCreditsSummary({ orgId, plan }) {
  const store = getStore();
  const week = weekBounds();

  const [balance, spentRow, keyRow] = await Promise.all([
    getBalance(orgId),
    store.one(
      'SELECT COALESCE(SUM(credits), 0) AS spent FROM usage_daily WHERE org_id = ? AND day >= ? AND day < ?',
      [orgId, week.start, week.end]
    ),
    store.one(
      'SELECT COUNT(*) AS count FROM api_keys WHERE org_id = ? AND status = ?',
      [orgId, 'active']
    )
  ]);

  return {
    orgId,
    plan,
    balance,
    weeklyCredits: getPlan(plan).weeklyCredits,
    balanceCap: getPlan(plan).balanceCap,
    spentThisWeek: toCount(spentRow?.spent),
    keyCount: toCount(keyRow?.count)
  };
}

/**
 * Usage rollups bucketed by endpoint, day or key. `orgId` scopes the report to
 * one org; `null` aggregates every org (the operator admin view). `getUsageReport`
 * keeps the org predicate whenever an id is supplied — only the admin caller can
 * pass null.
 */
export async function getUsageReport(orgId, { from, to, groupBy }) {
  // #229: an explicit org selector must be one non-empty string. A repeated or
  // structured ?org (array/object) used to fall through to aggregate mode and
  // silently return every org's rows — fail closed instead.
  if (orgId !== null && orgId !== undefined && (typeof orgId !== 'string' || orgId.trim() === '')) {
    const error = new Error('org must be a single non-empty string');
    error.code = 'INVALID_ORG';
    error.status = 400;
    throw error;
  }
  const store = getStore();
  const scoped = typeof orgId === 'string';
  const scope = scoped ? [orgId] : [];
  let rows;

  if (groupBy === 'day') {
    rows = await store.all(
      `SELECT TO_CHAR(day, 'YYYY-MM-DD') AS bucket,
              SUM(calls) AS calls,
              SUM(credits) AS credits
       FROM usage_daily
       WHERE ${scoped ? 'org_id = ? AND ' : ''}day >= ? AND day <= ?
       GROUP BY day
       ORDER BY day`,
      [...scope, from, to]
    );
  } else if (groupBy === 'key') {
    rows = await store.all(
      `SELECT u.key_id AS key_id,
              MAX(k.name) AS name,
              SUM(u.calls) AS calls,
              SUM(u.credits) AS credits
       FROM usage_daily u
       LEFT JOIN api_keys k ON k.id = u.key_id AND k.org_id = u.org_id
       WHERE ${scoped ? 'u.org_id = ? AND ' : ''}u.day >= ? AND u.day <= ?
       GROUP BY u.key_id
       ORDER BY u.key_id`,
      [...scope, from, to]
    );
  } else {
    rows = await store.all(
      `SELECT endpoint AS bucket,
              SUM(calls) AS calls,
              SUM(credits) AS credits
       FROM usage_daily
       WHERE ${scoped ? 'org_id = ? AND ' : ''}day >= ? AND day <= ?
       GROUP BY endpoint
       ORDER BY endpoint`,
      [...scope, from, to]
    );
  }

  return {
    from,
    to,
    groupBy,
    rows: rows.map((row) => ({
      bucket: groupBy === 'key'
        ? (row.name || row.key_id || '')
        : String(row.bucket ?? ''),
      calls: toCount(row.calls),
      credits: toCount(row.credits)
    }))
  };
}

/** Every key for one org — never the hash, never the full secret. */
export async function getKeys(orgId) {
  const store = getStore();
  const rows = await store.all(
    `SELECT k.id, k.name, k.prefix, k.last4, o.plan, k.status,
            k.created_at, k.rotated_from, k.grace_until
     FROM api_keys k
     JOIN orgs o ON o.id = k.org_id
     WHERE k.org_id = ?
     ORDER BY k.created_at DESC, k.id DESC`,
    [orgId]
  );

  return {
    keys: rows.map((row) => ({
      id: row.id,
      name: row.name,
      prefix: row.prefix,
      last4: row.last4,
      plan: row.plan,
      status: row.status,
      createdAt: toIso(row.created_at),
      rotatedFrom: row.rotated_from ?? null,
      graceUntil: toIso(row.grace_until)
    }))
  };
}

function send(res, next, schema, body) {
  const parsed = schema.safeParse(body);
  if (!parsed.success) return next(new Error('Response failed schema validation'));
  return res.json(parsed.data);
}

export async function creditsHandler(req, res, next) {
  try {
    const summary = await getCreditsSummary({ orgId: req.auth.orgId, plan: req.auth.plan });
    return send(res, next, MeCreditsSchema, summary);
  } catch (err) {
    return next(err);
  }
}

export async function usageHandler(req, res, next) {
  const parsed = parseUsageQuery(req.query);
  if (parsed.error) {
    validationProblem(req, res, parsed.error, {
      code: parsed.code,
      type: parsed.code === 'INVALID_RANGE' ? 'about:blank#INVALID_RANGE' : undefined
    });
    return;
  }

  try {
    const report = await getUsageReport(req.auth.orgId, parsed.value);
    send(res, next, MeUsageSchema, report);
  } catch (err) {
    next(err);
  }
}

/**
 * A top-up page has to be cheap: creating an invoice costs nothing, so a
 * customer who is out of credits can still reach the screen that gets them
 * more. The invoice is reused for a few minutes, so a refresh does not hand
 * out a second memo to reconcile.
 */
export async function topupHandler(req, res, next) {
  const credits = Number(req.body?.credits);
  if (!Number.isInteger(credits) || credits <= 0) {
    return validationProblem(req, res, 'credits must be a positive integer', {
      code: 'INVALID_CREDITS',
      type: 'about:blank#INVALID_CREDITS'
    });
  }

  try {
    const { invoice, reused } = await createInvoice({ orgId: req.auth.orgId, credits });
    const body = { ...invoiceView(invoice), reused };
    return send(res, next, InvoiceSchema, body);
  } catch (err) {
    // The rail is optional: without a receiving address the deployment cannot
    // take crypto yet, and that is a 503, not a mystery 500.
    if (/XLM_ADDRESS is not configured/.test(err.message)) {
      return next(Object.assign(new Error('Crypto top-ups are not enabled on this deployment'), {
        statusCode: 503,
        code: 'TOPUPS_NOT_CONFIGURED'
      }));
    }
    return next(err);
  }
}

export async function invoicesHandler(req, res, next) {
  try {
    const invoices = await listInvoices(req.auth.orgId);
    const parsed = MeInvoicesSchema.safeParse({ invoices });
    if (!parsed.success) return next(new Error('Response failed schema validation'));
    return res.json(parsed.data);
  } catch (err) {
    return next(err);
  }
}

export async function keysHandler(req, res, next) {
  try {
    const listing = await getKeys(req.auth.orgId);
    return send(res, next, MeKeysSchema, listing);
  } catch (err) {
    return next(err);
  }
}

/**
 * Create a key for the caller's org (API-key or WorkOS dashboard session).
 * The full secret is returned exactly once; only its scrypt hash is stored.
 * This is also the dashboard's first-key path after signup provisioning.
 */
export async function createKeyHandler(req, res, next) {
  const parsed = CreateKeyRequestSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    return validationProblem(req, res, 'name must be a string of 1-60 characters', { code: 'VALIDATION_ERROR' });
  }

  try {
    const store = getStore();
    const plan = getPlan(req.auth.plan);
    const name = parsed.data.name || (req.auth.kind === 'session' ? 'dashboard' : 'api');
    const generated = newKey();
    const keyId = crypto.randomUUID();
    const createdAt = new Date().toISOString();

    const outcome = await store.tx(async () => {
      const countRow = await store.one(
        'SELECT COUNT(*) AS count FROM api_keys WHERE org_id = ? AND status = \'active\'',
        [req.auth.orgId]
      );
      if (Number(countRow?.count ?? 0) >= plan.maxKeys) return 'ceiling';

      await store.exec(
        `INSERT INTO api_keys (id, org_id, name, prefix, last4, hash, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'active', ?)`,
        [keyId, req.auth.orgId, name, generated.prefix, generated.last4, generated.hash, createdAt]
      );
      await store.exec(
        `INSERT INTO audit_events (org_id, key_id, actor, action, target, meta)
         VALUES (?, ?, ?, 'create', ?, ?::jsonb)`,
        [req.auth.orgId, keyId, req.auth.kind === 'session' ? 'workos-user' : 'api-key', keyId,
          JSON.stringify({ name, prefix: generated.prefix, via: req.auth.kind })]
      );
      return 'created';
    });

    if (outcome === 'ceiling') {
      const problem = problemDetails(
        Object.assign(new Error(`Plan ${req.auth.plan} allows at most ${plan.maxKeys} active keys`), { code: 'KEY_CEILING' }),
        req,
        409
      );
      problem.type = 'about:blank#KEY_CEILING';
      return res.status(409).type('application/problem+json').json(problem);
    }

    res.status(201);
    return send(res, next, MeCreatedKeySchema, {
      id: keyId,
      key: generated.key,
      prefix: generated.prefix,
      last4: generated.last4,
      name,
      status: 'active',
      createdAt
    });
  } catch (err) {
    return next(err);
  }
}
