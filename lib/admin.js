'use strict';

import crypto from 'node:crypto';
import fs from 'node:fs';

import Express from 'express';
import { z } from 'zod';

import { getErrorStatusCode, problemDetails } from './errors.js';
import { recomputeBalance, grantCredits } from './ledger.js';
import { getUsageReport, parseUsageQuery } from './me.js';
import {
  AdminAdjustRequestSchema,
  AdminAdjustResultSchema,
  AdminHealthSchema,
  AdminOverviewSchema,
  AdminBulkAdjustRequestSchema,
  AdminBulkAdjustResultSchema,
  AdminKeyStatusRequestSchema,
  AdminKeyStatusResultSchema,
  AdminOrgDetailSchema,
  AdminOrgListSchema,
  MeUsageSchema
} from './schemas.js';
import { getStore } from './store/index.js';

/**
 * E5 (#152): minimal operator console + token-gated JSON API.
 *
 * The router is mounted at /v2/admin **before** the customer authenticate(),
 * rate limiter and credit metering in server.js. That ordering is the auth
 * boundary: a customer API key never reaches this surface, and an operator
 * request is never metered as customer traffic.
 */

const BEARER = /^Bearer\s+(\S+)\s*$/i;
const consoleHtml = fs.readFileSync(new URL('./admin/console.html', import.meta.url), 'utf8');

/**
 * CSP for the operator console: the page is a single file with inline
 * script/style, and the operator token lives in that page's JS reach — a
 * hash-based policy keeps any injected markup from executing without
 * refactoring the console into separate assets.
 */
function inlineHashes(tag) {
  const re = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'gi');
  const hashes = [];
  let match;
  while ((match = re.exec(consoleHtml)) !== null) {
    hashes.push(`'sha256-${crypto.createHash('sha256').update(match[1]).digest('base64')}'`);
  }
  return hashes.join(' ') || '\'none\'';
}

const ADMIN_CSP = [
  'default-src \'none\'',
  `script-src ${inlineHashes('script')}`,
  `style-src ${inlineHashes('style')}`,
  'connect-src \'self\'',
  'img-src \'self\' data:',
  'base-uri \'none\'',
  'form-action \'self\'',
  'frame-ancestors \'none\''
].join('; ');

const OrgListQuerySchema = z.strictObject({
  q: z.string().optional().default(''),
  limit: z.coerce.number().int().min(1).max(50).optional().default(20)
});

const UsageQuerySchema = z.strictObject({
  org: z.string().trim().min(1).optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  groupBy: z.enum(['endpoint', 'day', 'key']).optional()
});

function toIso(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function toNumber(value) {
  return Number(value ?? 0);
}

function jsonObject(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') {
    try {
      return JSON.parse(value);
    } catch {
      return null;
    }
  }
  return value;
}

/**
 * Constant-time token comparison. Both values are hashed to a fixed 32-byte
 * digest first, so a length mismatch cannot short-circuit timingSafeEqual and
 * leak the configured token's length through the error path.
 */
function tokenMatches(presented, configured) {
  const left = crypto.createHash('sha256').update(String(presented)).digest();
  const right = crypto.createHash('sha256').update(String(configured)).digest();
  return crypto.timingSafeEqual(left, right);
}

function sendProblem(req, res, err, status) {
  const problem = problemDetails(err, req, status);
  res.status(status).type('application/problem+json').json(problem);
}

function adminProblem(res, status, code, title, detail) {
  res.status(status).type('application/problem+json').json({
    type: `about:blank#${code.toUpperCase()}`,
    title,
    status,
    code,
    detail
  });
}

function validationProblem(req, res, issues, status) {
  const error = new Error(issues.issues
    .map((issue) => `${issue.path.join('.') || 'body'}: ${issue.message}`)
    .join('; '));
  error.code = 'VALIDATION_ERROR';
  return sendProblem(req, res, error, status);
}

function notFound(req, res, message) {
  const error = new Error(message);
  error.status = 404;
  return sendProblem(req, res, error, 404);
}

function storageError() {
  const error = new Error('Storage is disabled on this server');
  error.status = 503;
  error.code = 'STORAGE_DISABLED';
  return error;
}

function send(res, schema, body) {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    const error = new Error('Response failed schema validation');
    error.status = 500;
    throw error;
  }
  return res.json(parsed.data);
}

/** True when the operator token is configured (admin surface enabled). */
export function adminConfigured(env = process.env) {
  return Boolean(env.GPLAY_ADMIN_TOKEN);
}

/**
 * #294: fail-closed boot check for the operator bearer token. Unset is fine
 * (admin routes answer 503); a short configured token is a misconfiguration
 * and refuses boot. Never include the token value.
 */
export function adminTokenIssue(env = process.env) {
  const token = env.GPLAY_ADMIN_TOKEN || '';
  if (!token) return null;
  if (token.length < 16) {
    return `GPLAY_ADMIN_TOKEN must be at least 16 characters (got ${token.length})`;
  }
  return null;
}

export function requireAdmin(req, res, next) {
  const configured = process.env.GPLAY_ADMIN_TOKEN || '';
  if (!adminConfigured()) {
    adminProblem(
      res,
      503,
      'admin_disabled',
      'Admin surface disabled',
      'GPLAY_ADMIN_TOKEN is not configured on this server.'
    );
    return;
  }

  const match = BEARER.exec(req.get('authorization') || '');
  const presented = match ? match[1] : '';
  if (!presented || !tokenMatches(presented, configured)) {
    res.set('WWW-Authenticate', 'Bearer realm="admin"');
    adminProblem(
      res,
      401,
      'admin_unauthorized',
      'Admin unauthorized',
      'A valid operator token is required for /v2/admin requests.'
    );
    return;
  }

  req.admin = { kind: 'operator' };
  next();
}

const adminRouter = Express.Router();

// Authorization first: a malformed JSON body must never reach the parser (and
// therefore never be echoed back) before the operator token is verified.
adminRouter.use(requireAdmin);
adminRouter.use(Express.json({ limit: '256kb' }));

function mapOrgSummary(row) {
  return {
    id: row.id,
    name: row.name,
    plan: row.plan,
    createdAt: toIso(row.created_at),
    credits: toNumber(row.credits),
    keys: {
      active: toNumber(row.active),
      suspended: toNumber(row.suspended),
      revoked: toNumber(row.revoked)
    }
  };
}

adminRouter.get('/orgs', async (req, res, next) => {
  const parsed = OrgListQuerySchema.safeParse(req.query);
  if (!parsed.success) return validationProblem(req, res, parsed.error, 400);

  try {
    const store = getStore();
    if (!store) return next(storageError());

    const { q, limit } = parsed.data;
    const rows = await store.all(
      `SELECT o.id, o.name, o.plan, o.created_at,
              COALESCE(l.credits, 0) AS credits,
              COALESCE(k.active, 0) AS active,
              COALESCE(k.suspended, 0) AS suspended,
              COALESCE(k.revoked, 0) AS revoked
       FROM orgs o
       LEFT JOIN (
         SELECT org_id, SUM(delta) AS credits FROM ledger GROUP BY org_id
       ) l ON l.org_id = o.id
       LEFT JOIN (
         SELECT org_id,
                COUNT(*) FILTER (WHERE status = 'active') AS active,
                COUNT(*) FILTER (WHERE status = 'suspended') AS suspended,
                COUNT(*) FILTER (WHERE status = 'revoked') AS revoked
         FROM api_keys
         GROUP BY org_id
       ) k ON k.org_id = o.id
       WHERE (? = '' OR POSITION(LOWER(?) IN LOWER(o.id)) > 0 OR POSITION(LOWER(?) IN LOWER(o.name)) > 0)
       ORDER BY o.created_at DESC, o.id DESC
       LIMIT ?`,
      [q, q, q, limit]
    );

    return send(res, AdminOrgListSchema, { results: rows.map(mapOrgSummary) });
  } catch (err) {
    return next(err);
  }
});

adminRouter.get('/orgs/:id', async (req, res, next) => {
  try {
    const store = getStore();
    if (!store) return next(storageError());

    const org = await store.one(
      'SELECT id, name, plan, created_at FROM orgs WHERE id = ?',
      [req.params.id]
    );
    if (!org) return notFound(req, res, 'Organization not found');

    const [creditsRow, keys, ledger, audit] = await Promise.all([
      store.one('SELECT COALESCE(SUM(delta), 0) AS credits FROM ledger WHERE org_id = ?', [org.id]),
      store.all(
        `SELECT id, prefix, last4, name, status, created_at, revoked_at
         FROM api_keys WHERE org_id = ?
         ORDER BY created_at DESC, id DESC`,
        [org.id]
      ),
      store.all(
        `SELECT id, kind, delta, endpoint, cost, note, created_at
         FROM ledger WHERE org_id = ?
         ORDER BY created_at DESC, id DESC
         LIMIT 20`,
        [org.id]
      ),
      store.all(
        `SELECT id, actor, action, target, meta, created_at
         FROM audit_events WHERE org_id = ?
         ORDER BY created_at DESC, id DESC
         LIMIT 20`,
        [org.id]
      )
    ]);

    return send(res, AdminOrgDetailSchema, {
      org: {
        id: org.id,
        name: org.name,
        plan: org.plan,
        createdAt: toIso(org.created_at),
        credits: toNumber(creditsRow?.credits)
      },
      keys: keys.map((row) => ({
        id: row.id,
        prefix: row.prefix,
        last4: row.last4,
        name: row.name,
        status: row.status,
        createdAt: toIso(row.created_at),
        revokedAt: toIso(row.revoked_at)
      })),
      ledger: ledger.map((row) => ({
        id: toNumber(row.id),
        kind: row.kind,
        delta: toNumber(row.delta),
        endpoint: row.endpoint ?? null,
        cost: row.cost === null || row.cost === undefined ? null : toNumber(row.cost),
        note: row.note ?? null,
        createdAt: toIso(row.created_at)
      })),
      audit: audit.map((row) => ({
        id: toNumber(row.id),
        actor: row.actor,
        action: row.action,
        target: row.target ?? null,
        meta: jsonObject(row.meta),
        createdAt: toIso(row.created_at)
      }))
    });
  } catch (err) {
    return next(err);
  }
});

adminRouter.post('/orgs/:id/credits', async (req, res, next) => {
  const parsed = AdminAdjustRequestSchema.safeParse(req.body ?? {});
  if (!parsed.success) return validationProblem(req, res, parsed.error, 422);

  const { delta, reason } = parsed.data;
  try {
    const store = getStore();
    if (!store) return next(storageError());

    const result = await store.tx(async () => {
      const org = await store.one('SELECT id FROM orgs WHERE id = ? FOR UPDATE', [req.params.id]);
      if (!org) return null;

      // Clamp at zero (decided): an adjustment may not drive a balance
      // negative — balances are clamped spendable credit, not debt.
      const balanceRow = await store.one(
        'SELECT COALESCE(SUM(delta), 0) AS balance FROM ledger WHERE org_id = ?',
        [org.id]
      );
      if (Number(balanceRow.balance) + delta < 0) return 'insufficient';

      const inserted = await store.one(
        `INSERT INTO ledger (org_id, key_id, kind, delta, endpoint, cost, request_id, note, created_at)
         VALUES (?, NULL, 'adjust', ?, NULL, NULL, NULL, ?, ?)
         RETURNING id`,
        [org.id, delta, reason, new Date().toISOString()]
      );

      await store.exec(
        `INSERT INTO audit_events (org_id, key_id, actor, action, target, meta)
         VALUES (?, NULL, 'operator', 'credits.adjust', ?, ?::jsonb)`,
        [org.id, org.id, JSON.stringify({ delta, reason })]
      );

      return { orgId: org.id, ledgerId: toNumber(inserted?.id) };
    });

    if (result === 'insufficient') {
      return adminProblem(res, 422, 'insufficient_balance', 'Insufficient balance', 'This adjustment would drive the organization balance below zero.');
    }
    if (!result) return notFound(req, res, 'Organization not found');

    // The ledger write bypassed grantCredits(), so refresh the per-store cache
    // explicitly; otherwise the next metered call reads a stale balance.
    const balance = await recomputeBalance(result.orgId);
    return send(res, AdminAdjustResultSchema, {
      orgId: result.orgId,
      balance,
      ledgerId: result.ledgerId
    });
  } catch (err) {
    return next(err);
  }
});

adminRouter.post('/keys/:id/status', async (req, res, next) => {
  const parsed = AdminKeyStatusRequestSchema.safeParse(req.body ?? {});
  if (!parsed.success) return validationProblem(req, res, parsed.error, 422);

  const { status, reason } = parsed.data;
  try {
    const store = getStore();
    if (!store) return next(storageError());

    const result = await store.tx(async () => {
      const key = await store.one(
        'SELECT id, org_id FROM api_keys WHERE id = ? FOR UPDATE',
        [req.params.id]
      );
      if (!key) return null;

      const revokedAt = status === 'suspended' ? new Date().toISOString() : null;
      await store.exec(
        'UPDATE api_keys SET status = ?, revoked_at = ? WHERE id = ?',
        [status, revokedAt, key.id]
      );

      await store.exec(
        `INSERT INTO audit_events (org_id, key_id, actor, action, target, meta)
         VALUES (?, ?, 'operator', ?, ?, ?::jsonb)`,
        [
          key.org_id,
          key.id,
          status === 'suspended' ? 'key.suspend' : 'key.reinstate',
          key.id,
          JSON.stringify({ status, reason })
        ]
      );

      return { id: key.id, status };
    });

    if (!result) return notFound(req, res, 'API key not found');

    return send(res, AdminKeyStatusResultSchema, result);
  } catch (err) {
    return next(err);
  }
});

adminRouter.get('/health', async (req, res, next) => {
  try {
    // Lazy import avoids a health.js <-> admin.js cycle: health reports
    // adminConfigured from this module, while this route needs the report.
    const { buildHealthReport } = await import('./health.js');
    // The console's Refresh must show live upstream health, not only the
    // observed-traffic snapshot that GET /v2/health returns by default.
    const report = await buildHealthReport({ probe: true });
    const store = getStore();
    let db = false;
    if (store) {
      try {
        await store.one('SELECT 1 AS ok');
        db = true;
      } catch {
        db = false;
      }
    }
    return send(res, AdminHealthSchema, { ...report, db });
  } catch (err) {
    return next(err);
  }
});

adminRouter.get('/usage', async (req, res, next) => {
  const parsed = UsageQuerySchema.safeParse(req.query);
  if (!parsed.success) return validationProblem(req, res, parsed.error, 400);

  // The admin view defaults to day buckets; /v2/me/usage keeps its endpoint
  // default because parseUsageQuery() is called without the override there.
  const usage = parseUsageQuery(parsed.data, new Date(), { defaultGroupBy: 'day' });
  if (usage.error) {
    const error = new Error(usage.error);
    error.code = usage.code;
    const problem = problemDetails(error, req, 400);
    if (usage.code === 'INVALID_RANGE') problem.type = 'about:blank#INVALID_RANGE';
    return res.status(400).type('application/problem+json').json(problem);
  }

  try {
    const store = getStore();
    if (!store) return next(storageError());

    const org = parsed.data.org || null;
    if (org) {
      const known = await store.one('SELECT 1 AS seen FROM orgs WHERE id = ?', [org]);
      if (!known) {
        return send(res, MeUsageSchema, {
          from: usage.value.from,
          to: usage.value.to,
          groupBy: usage.value.groupBy,
          rows: []
        });
      }
    }

    const report = await getUsageReport(org, usage.value);
    return send(res, MeUsageSchema, report);
  } catch (err) {
    return next(err);
  }
});

// --- Governance overview (§4): cross-org aggregates over existing tables ---

adminRouter.get('/overview', async (req, res, next) => {
  try {
    const store = getStore();
    if (!store) return next(storageError());

    const num = (row, field) => toNumber(row?.[field] ?? 0);
    const [counts, flows7, flows30, anon, provisions, topOrgs, topEndpoints, lowBalance] = await Promise.all([
      store.one(
        `SELECT
           (SELECT COUNT(*) FROM orgs) AS orgs_total,
           (SELECT COUNT(*) FROM orgs WHERE created_at >= now() - interval '7 days') AS orgs_new_7d,
           (SELECT COUNT(*) FROM orgs WHERE created_at >= now() - interval '30 days') AS orgs_new_30d,
           (SELECT COUNT(DISTINCT org_id) FROM usage_daily WHERE day >= CURRENT_DATE - 6) AS active_orgs_7d,
           (SELECT COUNT(*) FROM api_keys WHERE status = 'active') AS active_keys`
      ),
      store.one(
        `SELECT
           COALESCE(SUM(delta) FILTER (WHERE kind = 'grant'), 0) AS granted,
           COALESCE(SUM(-delta) FILTER (WHERE kind = 'debit'), 0) AS burned
         FROM ledger WHERE created_at >= now() - interval '7 days'`
      ),
      store.one(
        `SELECT
           COALESCE(SUM(delta) FILTER (WHERE kind = 'grant'), 0) AS granted,
           COALESCE(SUM(-delta) FILTER (WHERE kind = 'debit'), 0) AS burned
         FROM ledger WHERE created_at >= now() - interval '30 days'`
      ),
      store.one(
        'SELECT COALESCE(SUM(credits), 0) AS credits FROM anon_daily WHERE day >= CURRENT_DATE - 6'
      ),
      store.one('SELECT COALESCE(SUM(count), 0) AS n FROM provision_daily WHERE day = CURRENT_DATE'),
      store.all(
        `SELECT u.org_id AS org_id, o.name AS name, SUM(u.calls) AS calls, SUM(u.credits) AS credits
         FROM usage_daily u JOIN orgs o ON o.id = u.org_id
         WHERE u.day >= CURRENT_DATE - 6
         GROUP BY u.org_id, o.name ORDER BY credits DESC LIMIT 10`
      ),
      store.all(
        `SELECT endpoint, SUM(calls) AS calls, SUM(credits) AS credits
         FROM usage_daily WHERE day >= CURRENT_DATE - 6
         GROUP BY endpoint ORDER BY credits DESC LIMIT 10`
      ),
      store.all(
        `SELECT o.id AS org_id, o.name AS name, COALESCE(SUM(l.delta), 0) AS balance
         FROM orgs o LEFT JOIN ledger l ON l.org_id = o.id
         GROUP BY o.id, o.name HAVING COALESCE(SUM(l.delta), 0) < 100
         ORDER BY balance ASC LIMIT 10`
      )
    ]);

    return send(res, AdminOverviewSchema, {
      orgsTotal: num(counts, 'orgs_total'),
      orgsNew7d: num(counts, 'orgs_new_7d'),
      orgsNew30d: num(counts, 'orgs_new_30d'),
      activeOrgs7d: num(counts, 'active_orgs_7d'),
      activeKeys: num(counts, 'active_keys'),
      provisionsToday: num(provisions, 'n'),
      creditsGranted7d: num(flows7, 'granted'),
      creditsBurned7d: num(flows7, 'burned'),
      creditsGranted30d: num(flows30, 'granted'),
      creditsBurned30d: num(flows30, 'burned'),
      anonCredits7d: num(anon, 'credits'),
      topOrgs7d: topOrgs.map((row) => ({ orgId: row.org_id, name: row.name, calls: num(row, 'calls'), credits: num(row, 'credits') })),
      topEndpoints7d: topEndpoints.map((row) => ({ endpoint: row.endpoint, calls: num(row, 'calls'), credits: num(row, 'credits') })),
      lowBalanceOrgs: lowBalance.map((row) => ({ orgId: row.org_id, name: row.name, balance: num(row, 'balance') }))
    });
  } catch (err) {
    return next(err);
  }
});

// Campaign grant: +delta to every org, idempotent per (campaign, org) via
// the ledger request_id — a retry of the same campaign grants nothing twice.
adminRouter.post('/orgs/bulk-credits', async (req, res, next) => {
  const parsed = AdminBulkAdjustRequestSchema.safeParse(req.body ?? {});
  if (!parsed.success) return validationProblem(req, res, parsed.error, 422);

  const { delta, reason, campaign } = parsed.data;
  try {
    const store = getStore();
    if (!store) return next(storageError());

    const orgs = await store.all('SELECT id FROM orgs ORDER BY id');
    let grantedOrgs = 0;
    let skippedOrgs = 0;
    for (const org of orgs) {
      const result = await grantCredits({
        orgId: org.id,
        credits: delta,
        note: reason,
        requestId: `bulk:${campaign}:${org.id}`
      });
      if (result.granted) {
        grantedOrgs += 1;
        await store.exec(
          `INSERT INTO audit_events (org_id, key_id, actor, action, target, meta)
           VALUES (?, NULL, 'operator', 'credits.bulk_adjust', ?, ?::jsonb)`,
          [org.id, org.id, JSON.stringify({ delta, reason, campaign })]
        ).catch(() => {});
      } else {
        skippedOrgs += 1;
      }
    }

    return send(res, AdminBulkAdjustResultSchema, {
      campaign,
      grantedOrgs,
      skippedOrgs,
      totalCredits: grantedOrgs * delta
    });
  } catch (err) {
    return next(err);
  }
});

// Usage report as CSV (same query as GET /usage, operator/agent friendly).
adminRouter.get('/usage.csv', async (req, res, next) => {
  const parsed = UsageQuerySchema.safeParse(req.query);
  if (!parsed.success) return validationProblem(req, res, parsed.error, 400);

  const usage = parseUsageQuery(parsed.data, new Date(), { defaultGroupBy: 'day' });
  if (usage.error) {
    const error = new Error(usage.error);
    error.code = usage.code;
    return sendProblem(req, res, error, 400);
  }

  try {
    const store = getStore();
    if (!store) return next(storageError());
    const report = await getUsageReport(parsed.data.org || null, usage.value);
    const esc = (value) => {
      const text = String(value ?? '');
      return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
    };
    const lines = ['bucket,calls,credits', ...report.rows.map((row) => [esc(row.bucket), row.calls, row.credits].join(','))];
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="usage.csv"');
    return res.status(200).send(`${lines.join('\n')}\n`);
  } catch (err) {
    return next(err);
  }
});

// Authorized but unknown admin path/method: 404, never the customer auth path.
adminRouter.use((req, res) => notFound(req, res, 'Admin route not found'));

adminRouter.use((err, req, res, _next) => {
  if (res.headersSent) return;
  if (err?.type === 'entity.parse.failed' && !err.code) err.code = 'INVALID_JSON';
  sendProblem(req, res, err, getErrorStatusCode(err));
});

/** GET /admin — the single-file operator console (no build step, no framework). */
export function adminPageHandler(req, res) {
  res.setHeader('Content-Security-Policy', ADMIN_CSP);
  res.type('text/html').send(consoleHtml);
}

export default adminRouter;
