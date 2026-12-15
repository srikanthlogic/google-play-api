#!/usr/bin/env node
'use strict';

/**
 * B10 (#112): OpenAPI 3.1 generated from the zod schemas in lib/schemas.js.
 * Replaces the Postman-generated pipeline (postman-to-openapi).
 *
 * - Route inventory is introspected from the live Express router, so the
 *   spec cannot drift from registered endpoints.
 * - Response components are derived from zod via z.toJSONSchema()
 *   (JSON Schema 2020-12 — natively valid in OpenAPI 3.1).
 */

import fs from 'node:fs';
import path from 'node:path';

import router from '../lib/index.js';
import adminRouter from '../lib/admin.js';
import {
  AppSchema,
  ReviewSchema,
  DataSafetySchema,
  PermissionSchema,
  PermissionShortListSchema,
  SuggestItemSchema,
  AvailabilitySchema,
  BatchRequestSchema,
  DeveloperAppsSchema,
  BatchSettledSchema,
  StringArraySchema,
  IteratorPageSchema,
  HealthReportSchema,
  HistoryListSchema,
  ChangesReportSchema,
  MeCreditsSchema,
  MeUsageSchema,
  MeKeysSchema,
  MeCreatedKeySchema,
  MeRevokedKeySchema,
  RotateKeyRequestSchema,
  MeRotatedKeySchema,
  CreateKeyRequestSchema,
  InvoiceSchema,
  MeInvoicesSchema,
  AdminOrgListSchema,
  AdminOrgDetailSchema,
  AdminAdjustRequestSchema,
  AdminAdjustResultSchema,
  AdminKeyStatusRequestSchema,
  AdminKeyStatusResultSchema,
  AdminHealthSchema,
  AdminOverviewSchema,
  AdminBulkAdjustRequestSchema,
  AdminBulkAdjustResultSchema
} from '../lib/schemas.js';
import { z } from 'zod';

// ─── helpers ─────────────────────────────────────────────────────────────────

function componentize (name, schema) {
  const json = schema.toJSONSchema
    ? schema.toJSONSchema({ io: 'output', unrepresentable: 'any' })
    : JSON.parse(JSON.stringify(schema)); // never hit; guards older zod
  return json;
}

const ref = (name) => ({ $ref: `#/components/schemas/${name}` });

const AppListSchema = z.object({ results: z.array(AppSchema) });
const ReviewsSchema = z.object({
  results: z.object({
    data: z.array(ReviewSchema),
    nextPaginationToken: z.string().optional()
  })
});
const PermissionListSchema = z.object({ results: z.array(PermissionSchema) });
const SuggestListSchema = z.object({ results: z.array(SuggestItemSchema) });
const BatchListSchema = z.object({ results: z.array(BatchSettledSchema) });

const ProblemSchema = z.object({
  type: z.string(),
  title: z.string(),
  status: z.number(),
  detail: z.string().optional(),
  instance: z.string().optional(),
  retryAfter: z.number().optional()
});

// name -> { schema, register }
const RESPONSES = {
  App: AppSchema,
  AppList: AppListSchema,
  Reviews: ReviewsSchema,
  DataSafety: DataSafetySchema,
  PermissionList: PermissionListSchema,
  PermissionShortList: PermissionShortListSchema,
  SuggestList: SuggestListSchema,
  Availability: AvailabilitySchema,
  DeveloperApps: DeveloperAppsSchema,
  BatchList: BatchListSchema,
  BatchRequest: BatchRequestSchema,
  StringArray: StringArraySchema,
  IteratorPageApp: IteratorPageSchema(AppSchema),
  HealthReport: HealthReportSchema,
  HistoryList: HistoryListSchema,
  ChangesReport: ChangesReportSchema,
  MeCredits: MeCreditsSchema,
  MeUsage: MeUsageSchema,
  MeKeys: MeKeysSchema,
  MeCreatedKey: MeCreatedKeySchema,
  MeRevokedKey: MeRevokedKeySchema,
  RotateKeyRequest: RotateKeyRequestSchema,
  MeRotatedKey: MeRotatedKeySchema,
  CreateKeyRequest: CreateKeyRequestSchema,
  Invoice: InvoiceSchema,
  MeInvoices: MeInvoicesSchema,
  AdminOrgList: AdminOrgListSchema,
  AdminOrgDetail: AdminOrgDetailSchema,
  AdminAdjustRequest: AdminAdjustRequestSchema,
  AdminAdjustResult: AdminAdjustResultSchema,
  AdminKeyStatusRequest: AdminKeyStatusRequestSchema,
  AdminKeyStatusResult: AdminKeyStatusResultSchema,
  AdminHealth: AdminHealthSchema,
  AdminOverview: AdminOverviewSchema,
  AdminBulkAdjustRequest: AdminBulkAdjustRequestSchema,
  AdminBulkAdjustResult: AdminBulkAdjustResultSchema,
  TopupRequest: z.object({ credits: z.number().int().positive() }),
  Problem: ProblemSchema,
  LegacyError: z.object({ error: z.string(), message: z.string(), url: z.string().optional() }),
  DevHelp: z.object({ message: z.string(), example: z.string() })
};

// ─── route inventory (introspected) ──────────────────────────────────────────

// Flatten a router stack, recursing into sub-routers mounted without a path
// prefix via router.use(subRouter) (#264 split lib/index.js into
// lib/routes/*.js). Prefix-less mounts contribute no path segment.
function collectRoutes (stack, prefix, routes) {
  for (const layer of stack) {
    if (layer.route) {
      const methods = Object.keys(layer.route.methods).filter(m => layer.route.methods[m]);
      routes.push({ path: prefix + layer.route.path, methods });
    } else if (layer.handle && Array.isArray(layer.handle.stack)) {
      collectRoutes(layer.handle.stack, prefix, routes);
    }
  }
  return routes;
}

function inventory () {
  const routes = collectRoutes(router.stack, '', []);
  // E5: the admin router is mounted at /v2/admin in server.js; the spec keeps
  // the /admin prefix so every path resolves against the /v2 server entry.
  collectRoutes(adminRouter.stack, '/admin', routes);
  return routes;
}

// express-path → OAS metadata for every endpoint the router serves.
// `ok` names a component in RESPONSES (an array emits a oneOf for
// conditional response shapes); `raw` documents a non-JSON response.
const META = {
  '/apps/': {
    get: {
      summary: 'List apps by category/collection (paginated)',
      tags: ['apps'],
      ok: 'AppList',
      queryParams: ['category', 'collection', 'num', 'start', 'country', 'lang', 'fullDetail', 'price']
    }
  },
  '/apps/:appId': {
    get: { summary: 'Full app detail', tags: ['apps'], ok: 'App', pathParams: ['appId'], queryParams: ['fields', 'country', 'lang', 'fullDetail'] }
  },
  '/apps/:appId/similar': {
    get: { summary: 'Apps similar to the given app', tags: ['apps'], ok: 'AppList', pathParams: ['appId'], queryParams: ['country', 'lang', 'fullDetail'] }
  },
  '/apps/:appId/datasafety': {
    get: { summary: 'Data safety section', tags: ['apps'], ok: 'DataSafety', pathParams: ['appId'], queryParams: ['country', 'lang'] }
  },
  '/apps/:appId/permissions': {
    get: { summary: 'Requested permissions', tags: ['apps'], ok: ['PermissionList', 'PermissionShortList'], pathParams: ['appId'], queryParams: ['country', 'lang', 'short'] }
  },
  '/apps/:appId/availability': {
    get: { summary: 'Country availability map', tags: ['apps'], ok: 'Availability', pathParams: ['appId'], queryParams: ['countries'] }
  },
  '/apps/:appId/reviews': {
    get: { summary: 'Reviews (token-paginated upstream)', tags: ['reviews'], ok: 'Reviews', pathParams: ['appId'], queryParams: ['sort', 'num', 'score', 'device', 'nextPaginationToken', 'country', 'lang', 'userdata', 'replies'] }
  },
  '/apps/:appId/reviews/export': {
    get: {
      summary: 'Export all reviews as NDJSON or CSV stream',
      tags: ['reviews'],
      ok: null,
      raw: {
        'application/x-ndjson': { description: 'Newline-delimited JSON review stream (format=ndjson)' },
        'text/csv': { description: 'CSV review stream with header row (format=csv, default)' }
      },
      pathParams: ['appId'],
      queryParams: ['format', 'sort', 'score', 'device', 'country', 'lang', 'userdata']
    }
  },
  '/apps/search': {
    get: { summary: 'Search apps (cursor-paginated iterator)', tags: ['search'], ok: 'IteratorPageApp', queryParams: ['q', 'pageSize', 'cursor', 'country', 'lang', 'fullDetail', 'price'] }
  },
  '/apps/batch': {
    post: {
      summary: 'Batch app details (allSettled semantics)',
      tags: ['apps'],
      ok: 'BatchList',
      body: 'BatchRequest',
      queryParams: ['fields', 'country', 'lang']
    }
  },
  '/developers/': {
    get: { summary: 'Developer id required (help payload)', tags: ['developers'], ok: 'DevHelp' }
  },
  '/developers/:devId/': {
    get: { summary: 'Apps by developer (page)', tags: ['developers'], ok: 'DeveloperApps', pathParams: ['devId'], queryParams: ['num', 'country', 'lang', 'fullDetail'] }
  },
  '/developers/:devId/apps': {
    get: { summary: 'Apps by developer (cursor-paginated iterator)', tags: ['developers'], ok: 'IteratorPageApp', pathParams: ['devId'], queryParams: ['pageSize', 'cursor', 'country', 'lang', 'fullDetail'] }
  },
  '/lists/': {
    get: { summary: 'Top lists by category and collection', tags: ['lists'], ok: 'AppList', queryParams: ['category', 'collection', 'num', 'start', 'country', 'lang', 'fullDetail'] }
  },
  '/categories/': {
    get: { summary: 'All category keys', tags: ['meta'], ok: 'StringArray' }
  },
  '/collections/': {
    get: { summary: 'All collection keys', tags: ['meta'], ok: 'StringArray' }
  },
  '/suggest': {
    get: { summary: 'Search suggestions', tags: ['search'], ok: 'SuggestList', queryParams: ['q', 'country', 'lang'] }
  },
  '/health': {
    get: { summary: 'Integrity snapshot: cache/coalesce/breaker/retry/egress stats', tags: ['health'], ok: 'HealthReport', queryParams: ['probe'] }
  },
  '/apps/:appId/history': {
    get: { summary: 'Snapshot timeline for an app (B9 change detection)', tags: ['history'], ok: 'HistoryList', pathParams: ['appId'], queryParams: ['country', 'lang', 'seed'] }
  },
  '/apps/:appId/changes': {
    get: { summary: 'Field-level changes between snapshots since a date', tags: ['history'], ok: 'ChangesReport', pathParams: ['appId'], queryParams: ['since', 'country', 'lang', 'seed'] }
  },
  '/me/credits': {
    get: { summary: 'Credits, plan allowance and active-key count for the authenticated org', tags: ['me'], ok: 'MeCredits' }
  },
  '/me/usage': {
    get: { summary: 'Usage rollups for the authenticated org (by endpoint, day or key)', tags: ['me'], ok: 'MeUsage', queryParams: ['from', 'to', 'groupBy'] }
  },
  '/me/keys': {
    get: { summary: 'Keys belonging to the authenticated org (prefix + last four only)', tags: ['me'], ok: 'MeKeys' },
    post: {
      summary: 'Create an API key for the authenticated org; the full secret is returned once',
      tags: ['me'],
      ok: 'MeCreatedKey',
      body: 'CreateKeyRequest'
    }
  },
  '/me/keys/:prefix': {
    delete: {
      summary: 'Revoke an API key belonging to the authenticated org (takes effect immediately)',
      tags: ['me'],
      ok: 'MeRevokedKey',
      pathParams: ['prefix']
    }
  },
  '/me/keys/:prefix/rotate': {
    post: {
      summary: 'Rotate an API key: issue a replacement and keep the old key for a grace window',
      tags: ['me'],
      ok: 'MeRotatedKey',
      body: 'RotateKeyRequest',
      pathParams: ['prefix']
    }
  },
  '/me/topup': {
    post: {
      summary: 'Buy credits with XLM — returns the invoice to pay (address, memo, amount)',
      tags: ['billing'],
      ok: 'Invoice',
      body: 'TopupRequest'
    }
  },
  '/me/invoices': {
    get: { summary: 'Recent XLM invoices for the authenticated org', tags: ['billing'], ok: 'MeInvoices' }
  },
  '/admin/orgs': {
    get: {
      summary: 'Search organizations by id/name (operator token required)',
      tags: ['admin'],
      ok: 'AdminOrgList',
      queryParams: ['q', 'limit'],
      security: true
    }
  },
  '/admin/orgs/:id': {
    get: {
      summary: 'Organization detail: balance, keys, ledger and audit (latest 20 each)',
      tags: ['admin'],
      ok: 'AdminOrgDetail',
      pathParams: ['id'],
      security: true
    }
  },
  '/admin/orgs/:id/credits': {
    post: {
      summary: 'Adjust an organization credit balance with a reason (audited)',
      tags: ['admin'],
      ok: 'AdminAdjustResult',
      body: 'AdminAdjustRequest',
      pathParams: ['id'],
      security: true
    }
  },
  '/admin/overview': {
    get: {
      summary: 'Cross-org governance overview: signups, active orgs, granted vs burned credits, top orgs/endpoints, low balances',
      tags: ['admin'],
      ok: 'AdminOverview',
      security: true
    }
  },
  '/admin/orgs/bulk-credits': {
    post: {
      summary: 'Grant credits to every org as an idempotent campaign (audited per org)',
      tags: ['admin'],
      ok: 'AdminBulkAdjustResult',
      body: 'AdminBulkAdjustRequest',
      security: true
    }
  },
  '/admin/usage.csv': {
    get: {
      summary: 'Usage rollups as CSV (same query as GET /admin/usage)',
      tags: ['admin'],
      raw: true,
      queryParams: ['org', 'from', 'to', 'groupBy'],
      security: true
    }
  },
  '/admin/keys/:id/status': {
    post: {
      summary: 'Suspend or reinstate an API key with a reason (audited)',
      tags: ['admin'],
      ok: 'AdminKeyStatusResult',
      body: 'AdminKeyStatusRequest',
      pathParams: ['id'],
      security: true
    }
  },
  '/admin/health': {
    get: {
      summary: 'Live upstream probe plus database reachability',
      tags: ['admin'],
      ok: 'AdminHealth',
      security: true
    }
  },
  '/admin/usage': {
    get: {
      summary: 'Usage rollups for one org, or across all orgs when org is omitted',
      tags: ['admin'],
      ok: 'MeUsage',
      queryParams: [
        'org',
        'from',
        'to',
        {
          name: 'groupBy',
          description: 'Usage bucket dimension (admin default: day)',
          schema: { type: 'string', enum: ['endpoint', 'day', 'key'], default: 'day' }
        }
      ],
      security: true
    }
  }
};

const COMMON_QUERY_DOCS = {
  country: { description: 'ISO 3166-1 alpha-2 country code', schema: { type: 'string', default: 'US' }, example: 'US' },
  lang: { description: 'BCP-47 language tag', schema: { type: 'string', default: 'en' }, example: 'en' },
  fullDetail: { description: 'Fetch full app details (slower)', schema: { type: 'boolean', default: false } },
  price: { description: 'Price filter (scraper search option)', schema: { type: 'string', enum: ['all', 'free', 'paid'], default: 'all' } },
  num: { description: 'Result page size (max 200)', schema: { type: 'integer', minimum: 1, maximum: 200 } },
  start: { description: 'Pagination start offset (v1 emulation)', schema: { type: 'integer', minimum: 0 } },
  fields: { description: 'Comma-separated projection of app fields', schema: { type: 'string' }, example: 'appId,title,score,version' },
  sort: { description: 'Review sort order', schema: { type: 'string', enum: ['helpful', 'rated', 'newest'] }, example: 'newest' },
  nextPaginationToken: { description: 'Token from a previous reviews response', schema: { type: 'string' } },
  pageSize: { description: 'Iterator page size (1–100)', schema: { type: 'integer', minimum: 1, maximum: 100 } },
  cursor: { description: 'Opaque nextToken from a previous iterator response', schema: { type: 'string', pattern: '^[A-Za-z0-9_-]+$' } },
  q: { description: 'Search term (required)', schema: { type: 'string', minLength: 1 } },
  term: { description: 'Suggestion prefix', schema: { type: 'string', minLength: 1 } },
  category: { description: 'Category key — see GET /categories/', schema: { type: 'string' }, example: 'GAME_ACTION' },
  collection: { description: 'Collection key — see GET /collections/', schema: { type: 'string' }, example: 'TOP_FREE' },
  format: { description: 'Export wire format', schema: { type: 'string', enum: ['ndjson', 'csv'], default: 'csv' } },
  probe: { description: 'Run a live upstream probe (~1s)', schema: { type: 'boolean', default: false } },
  from: { description: 'Inclusive start day (YYYY-MM-DD, UTC); defaults to 29 days before `to`', schema: { type: 'string', format: 'date' }, example: '2026-11-02' },
  to: { description: 'Inclusive end day (YYYY-MM-DD, UTC); defaults to today', schema: { type: 'string', format: 'date' }, example: '2026-12-02' },
  groupBy: { description: 'Usage bucket dimension', schema: { type: 'string', enum: ['endpoint', 'day', 'key'], default: 'endpoint' } },
  limit: { description: 'Maximum results returned (admin)', schema: { type: 'integer', minimum: 1, maximum: 50, default: 20 } },
  org: { description: 'Organization id to scope the admin usage report', schema: { type: 'string', minLength: 1 } },
  score: { description: 'Server-side star-score filter for reviews (scraper 1.4)', schema: { type: 'integer', minimum: 1, maximum: 5 } },
  device: { description: 'Server-side storefront device filter for reviews (scraper 1.4)', schema: { type: 'string', enum: ['mobile', 'tablet', 'watch', 'chromebook', 'tv'] } },
  short: { description: 'true returns unique permission-name strings instead of permission entries', schema: { type: 'boolean', default: false } }
};

const PATH_PARAM = (name) => ({
  name,
  in: 'path',
  required: true,
  schema: { type: 'string' },
  example: name === 'devId'
    ? 'Wikimedia Foundation'
    : name === 'prefix'
      ? 'aaaaaaaaaa'
      : 'com.spotify.music'
});

function buildOperation (method, meta) {
  const op = {
    operationId: `${method}${meta.tags[0]}${Math.abs(hash(meta.summary))}`,
    summary: meta.summary,
    tags: meta.tags,
    responses: {}
  };

  if (meta.pathParams) {
    op.parameters = meta.pathParams.map(PATH_PARAM);
  }
  if (meta.queryParams) {
    op.parameters = [
      ...(op.parameters || []),
      ...meta.queryParams.map((q) => {
        if (typeof q !== 'string') return { in: 'query', ...q };
        return {
          name: q,
          in: 'query',
          ...(COMMON_QUERY_DOCS[q] || { schema: { type: 'string' } })
        };
      })
    ];
  }

  if (meta.body) {
    op.requestBody = {
      required: true,
      content: { 'application/json': { schema: ref(meta.body) } }
    };
  }

  // E5: the admin surface authenticates with the operator bearer token, never
  // a customer API key.
  if (meta.security) {
    op.security = [{ AdminBearer: [] }];
  }

  // E5: /v2/admin is mounted only under /v2 (server.js), so the global /api
  // server entry must not advertise these operations. An operation-level
  // servers list overrides the global one for exactly these six operations.
  if (meta.tags.includes('admin')) {
    op.servers = [{ url: '/v2', description: 'Admin surface (v2 only)' }];
  }

  if (meta.raw) {
    op.responses['200'] = { description: meta.summary.replace(/^\w/, c => c.toLowerCase()), content: meta.raw };
  } else if (meta.ok) {
    // `ok` may be an array for conditional response shapes (e.g. permissions
    // ?short=true returns strings instead of entries) — emit a oneOf.
    const schema = Array.isArray(meta.ok) ? { oneOf: meta.ok.map(ref) } : ref(meta.ok);
    op.responses['200'] = {
      description: 'Successful response',
      content: { 'application/json': { schema } }
    };
  }

  // v2 surfaces use RFC 9457 problem+json; /api keeps the legacy shape.
  if (meta.ok !== 'HealthReport') {
    op.responses['400'] = {
      description: 'Validation error',
      content: {
        'application/problem+json': { schema: ref('Problem') },
        'application/json': { schema: ref('LegacyError') }
      }
    };
  }
  if (!['HealthReport', 'DevHelp'].includes(meta.ok)) {
    op.responses.default = {
      description: 'Upstream failure (502 schema drift / 504 timeout) or not found',
      content: {
        'application/problem+json': { schema: ref('Problem') },
        'application/json': { schema: ref('LegacyError') }
      }
    };
  }
  if (meta.security) {
    op.responses['401'] = {
      description: 'Operator token missing or invalid',
      content: { 'application/problem+json': { schema: ref('Problem') } }
    };
    op.responses['503'] = {
      description: 'Admin surface disabled (GPLAY_ADMIN_TOKEN unset)',
      content: { 'application/problem+json': { schema: ref('Problem') } }
    };
  }
  return op;
}

function hash (s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = ((h << 5) - h + s.charCodeAt(i)) | 0;
  return h;
}

// ─── assemble ────────────────────────────────────────────────────────────────

function main () {
  const paths = {};
  const missing = [];

  for (const { path: p, methods } of inventory()) {
    const meta = META[p];
    if (!meta) { missing.push(p); continue; }
    // Express registers each method on its own layer, so a path with GET+POST
    // arrives as two inventory entries. Merge them instead of overwriting.
    const item = paths[p] ?? {};
    let documented = 0;
    for (const m of methods) {
      if (META[p][m]) { item[m] = buildOperation(m, META[p][m]); documented++; }
    }
    if (documented > 0) paths[p] = item;
  }

  if (missing.length) {
    console.error('Routes without OAS metadata:', missing.join(', '));
    process.exitCode = 1;
  }

  const components = {};
  for (const [name, schema] of Object.entries(RESPONSES)) {
    components[name] = componentize(name, schema);
  }

  const spec = {
    openapi: '3.1.0',
    info: {
      title: 'PlayPulse API',
      version: '2.0.0',
      description: 'PlayPulse — Pulse of apps: Google Play reviews, ratings, listings and change history as REST + GraphQL. REST API over Google Play Store data. Every path below is served under `/v2/` (canonical, RFC 9457 errors) and under `/api/` (v1 legacy shape, deprecated — Sunset header announces retirement), except the `/admin/*` operations, which exist only under `/v2/`. Generated from zod schemas in `lib/schemas.js`.',
      license: { name: 'MIT' }
    },
    servers: [
      { url: '/v2', description: 'v2 canonical envelope + problem+json errors' },
      { url: '/api', description: 'v1 legacy (deprecated)' }
    ],
    paths,
    components: {
      schemas: components,
      securitySchemes: {
        AdminBearer: {
          type: 'http',
          scheme: 'bearer',
          description: 'Operator token from GPLAY_ADMIN_TOKEN (never a customer API key).'
        }
      }
    },
    'x-generated-by': 'scripts/generate-oas.mjs (zod schemas)'
  };

  const outPath = path.resolve('openapi/swagger.json');
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(spec, null, 2) + '\n');
  console.log(`OpenAPI ${spec.openapi}: ${Object.keys(paths).length} paths, ${Object.keys(components).length} schemas -> ${outPath}`);
}

main();
