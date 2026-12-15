'use strict';

import { z } from 'zod';

import { recordIntegrity } from './health.js';

/**
 * Upstream response schemas for @mradex77/google-play-scraper.
 * These validate the *essential* contract fields at the API boundary.
 * Extra fields are allowed via .passthrough() so minor scraper additions
 * don't break the API — only structural drift triggers 502.
 */

// Minimal app object — the fields every consumer relies on.
// Live @mradex77/google-play-scraper output uses `appId` (not `id`).
// Scraper 1.6 delta fields (summaryHTML/recentChangesHTML markup twins,
// offersIAP now always boolean, developerId populated on cluster items)
// are declared optional: the scraper zod-validates its own output, so
// declaring them required here would only add 502 surface on drift.
const AppSchema = z.object({
  appId: z.string(),
  title: z.string(),
  url: z.string(),
  summaryHTML: z.string().optional(),
  recentChangesHTML: z.string().optional(),
  offersIAP: z.boolean().optional(),
  developerId: z.string().optional()
}).passthrough();

// Review object — matches @mradex77/google-play-scraper output
const ReviewSchema = z.object({
  id: z.string(),
  userName: z.string().optional(),
  date: z.string(),
  url: z.string().optional(),
  score: z.number(),
  scoreText: z.string().optional(),
  title: z.string().nullable(),
  text: z.string(),
  replyDate: z.string().nullable().optional(),
  replyText: z.string().nullable().optional(),
  version: z.string().nullable().optional(),
  thumbsUp: z.number(),
  criterias: z.array(z.object({
    criteria: z.string(),
    rating: z.union([z.number(), z.null()]),
    comments: z.array(z.string()).optional()
  })).optional()
}).passthrough();

// Data safety entry (element of sharedData / collectedData arrays)
const DataSafetyEntrySchema = z.object({
  data: z.string().optional(),
  type: z.union([z.string(), z.number()]).optional(),
  purpose: z.string().optional(),
  optional: z.boolean().optional()
}).passthrough();

// Security practice entry (element of securityPractices array).
// Scraper 1.4+ returns descriptionHTML as the markup twin of description.
const SecurityPracticeSchema = z.object({
  practice: z.string().optional(),
  description: z.string().optional(),
  descriptionHTML: z.string().optional()
}).passthrough();

// Full dataSafety response is an object, not a list wrapper
const DataSafetySchema = z.object({
  sharedData: z.array(DataSafetyEntrySchema).optional(),
  collectedData: z.array(DataSafetyEntrySchema).optional(),
  securityPractices: z.array(SecurityPracticeSchema).optional(),
  privacyPolicyUrl: z.string().optional()
}).passthrough();

// Permission entry. Scraper 1.4+ guarantees `permission` (the name) and
// `group` (its category, e.g. "Identity") on every entry; `type` is the
// COMMON/OTHER index, mapped to a name string by the route.
const PermissionSchema = z.object({
  permission: z.string().optional(),
  group: z.string().optional(),
  type: z.union([z.string(), z.number()])
}).passthrough();

// Suggest term object (mapped by the route to {term, url})
const SuggestItemSchema = z.object({
  term: z.string(),
  url: z.string()
}).passthrough();

// Categories / collections return arrays of strings (keys)
const StringArraySchema = z.array(z.string());

// toList wrapper: { results: [...] }
const ListWrapper = (itemSchema) => z.object({ results: z.array(itemSchema) });

/**
 * Validate upstream scraper output. Returns the data unchanged on success.
 * Throws UpstreamSchemaDriftError on structural mismatch.
 */
export class UpstreamSchemaDriftError extends Error {
  constructor (endpoint, issues) {
    super(`Upstream schema drift detected for ${endpoint}`);
    this.name = 'UpstreamSchemaDriftError';
    this.code = 'UPSTREAM_SCHEMA_DRIFT';
    this.statusCode = 502;
    this.issues = issues;
  }
}

function validate (schema, data, endpoint) {
  const result = schema.safeParse(data);
  if (!result.success) {
    const issues = result.error.issues.slice(0, 5);
    // C5: structural drift is an upstream-integrity event — record it so
    // /v2/health and the Telegram alert hook surface scraper breakage.
    recordIntegrity({ kind: 'schema_drift', endpoint, detail: issues[0] ? `${issues[0].path.join('.')}: ${issues[0].message}` : 'unknown' });
    throw new UpstreamSchemaDriftError(endpoint, issues);
  }
  return result.data;
}

export const validateAppList = (data, endpoint) => validate(ListWrapper(AppSchema), data, endpoint);
export const validateApp = (data, endpoint) => validate(AppSchema, data, endpoint);
export const validateReviews = (data, endpoint) => validate(z.object({
  results: z.object({
    data: z.array(ReviewSchema),
    nextPaginationToken: z.string().optional()
  })
}), data, endpoint);
export const validateDataSafety = (data, endpoint) => validate(DataSafetySchema, data, endpoint);
export const validatePermissions = (data, endpoint) => validate(ListWrapper(PermissionSchema), data, endpoint);
// permissions?short=true returns unique permission-name strings, not entries
export const PermissionShortListSchema = ListWrapper(z.string());
export const validatePermissionsShort = (data, endpoint) => validate(PermissionShortListSchema, data, endpoint);
export const validateSuggest = (data, endpoint) => validate(ListWrapper(SuggestItemSchema), data, endpoint);
export const validateStringArray = (data, endpoint) => validate(StringArraySchema, data, endpoint);

// Availability response: { appId, countries: { CC: { status, message? } } }
const CountryAvailabilitySchema = z.object({
  status: z.enum(['available', 'unavailable', 'error']),
  message: z.string().optional()
}).passthrough();

const AvailabilitySchema = z.object({
  appId: z.string(),
  countries: z.record(z.string(), CountryAvailabilitySchema)
});

export const validateAvailability = (data, endpoint) => validate(AvailabilitySchema, data, endpoint);

// Developer apps response: { devId, apps: [...] }
const DeveloperAppsSchema = z.object({
  devId: z.string(),
  apps: z.array(AppSchema)
}).passthrough();

export const validateDeveloperApps = (data, endpoint) => validate(DeveloperAppsSchema, data, endpoint);

// Batch app details response: { results: [{ appId, status: 'fulfilled', app } | { appId, status: 'rejected', error }] }
// Mirrors Promise.allSettled shape returned by @mradex77/google-play-scraper apps().
const BatchSettledSchema = z.discriminatedUnion('status', [
  z.object({
    appId: z.string(),
    status: z.literal('fulfilled'),
    app: AppSchema
  }),
  z.object({
    appId: z.string(),
    status: z.literal('rejected'),
    error: z.string()
  })
]);

const BatchSchema = ListWrapper(BatchSettledSchema);

export const validateBatch = (data, endpoint) => validate(BatchSchema, data, endpoint);

// ─── Raw schema exports (B10): single source of truth for OpenAPI generation ──

// Iterator page (B4): { results: [...], nextToken: string|null }
const IteratorPageSchema = (itemSchema) => z.object({
  results: z.array(itemSchema),
  nextToken: z.string().nullable().optional()
});

// C5: /v2/health integrity snapshot
const HealthReportSchema = z.object({
  status: z.enum(['ok', 'degraded']),
  uptimeSec: z.number(),
  cache: z.record(z.string(), z.number()),
  coalesce: z.object({ joined: z.number() }).passthrough(),
  breaker: z.record(z.string(), z.any()),
  retry: z.record(z.string(), z.number()),
  egress: z.record(z.string(), z.any()),
  recentEvents: z.array(z.record(z.string(), z.any())),
  probe: z.object({ ok: z.boolean() }).optional(),
  // #294: auth-state visibility (modes/flags only; never secrets).
  auth: z.object({
    mode: z.enum(['off', 'optional', 'required']).optional(),
    storage: z.string().optional(),
    workosConfigured: z.boolean().optional(),
    adminConfigured: z.boolean().optional(),
    enforced: z.boolean().optional()
  }).optional()
}).passthrough();

export {
  AppSchema,
  ReviewSchema,
  DataSafetyEntrySchema,
  SecurityPracticeSchema,
  DataSafetySchema,
  PermissionSchema,
  SuggestItemSchema,
  CountryAvailabilitySchema,
  AvailabilitySchema,
  DeveloperAppsSchema,
  BatchSettledSchema,
  StringArraySchema,
  IteratorPageSchema,
  HealthReportSchema
};

// B9: history + changes response schemas
// #258: coverage metadata distinguishes "no changes since baseline" from
// "PlayPulse has never observed this app". baselineAt/firstObservation are the
// oldest snapshot's timestamp (null on an empty, seed=false timeline).
export const HistoryCoverageSchema = z.object({
  baselineAt: z.string().nullable(),
  snapshots: z.number().int().nonnegative(),
  firstObservation: z.string().nullable(),
  lastObservation: z.string().nullable().optional()
});

export const HistoryListSchema = z.object({
  appId: z.string(),
  coverage: HistoryCoverageSchema,
  snapshots: z.array(z.object({
    at: z.string(),
    version: z.union([z.string(), z.number()]).optional(),
    score: z.number().optional(),
    ratings: z.number().optional(),
    price: z.number().optional(),
    priceText: z.string().optional(),
    currency: z.string().optional(),
    contentRating: z.string().optional(),
    updated: z.union([z.string(), z.number()]).optional()
  }).passthrough())
});

export const ChangesReportSchema = z.object({
  appId: z.string(),
  since: z.string().nullable(),
  coverage: HistoryCoverageSchema,
  changes: z.array(z.object({
    field: z.string(),
    from: z.any(),
    to: z.any(),
    at: z.string()
  }))
});

// R2/D9: self-service reads under /v2/me (scoped to req.auth.orgId).
export const MeCreditsSchema = z.object({
  orgId: z.string(),
  plan: z.string(),
  balance: z.number(),
  weeklyCredits: z.number(),
  balanceCap: z.number(),
  spentThisWeek: z.number(),
  keyCount: z.number()
});

export const MeUsageRowSchema = z.object({
  bucket: z.string(),
  calls: z.number(),
  credits: z.number()
});

export const MeUsageSchema = z.object({
  from: z.string(),
  to: z.string(),
  groupBy: z.enum(['endpoint', 'day', 'key']),
  rows: z.array(MeUsageRowSchema)
});

export const MeKeySchema = z.object({
  id: z.string(),
  name: z.string(),
  prefix: z.string(),
  last4: z.string(),
  plan: z.string(),
  status: z.string(),
  createdAt: z.string(),
  rotatedFrom: z.string().nullable(),
  graceUntil: z.string().nullable()
});

export const MeKeysSchema = z.object({
  keys: z.array(MeKeySchema)
});

/** POST /v2/me/keys request + one-time reveal response (secret shown once). */
export const CreateKeyRequestSchema = z.object({
  name: z.string().trim().min(1).max(60).optional()
});

export const MeCreatedKeySchema = z.object({
  id: z.string(),
  key: z.string(),
  prefix: z.string(),
  last4: z.string(),
  name: z.string(),
  status: z.string(),
  createdAt: z.string()
});

/** DELETE /v2/me/keys/:prefix response. */
export const MeRevokedKeySchema = z.object({
  id: z.string(),
  name: z.string(),
  prefix: z.string(),
  last4: z.string(),
  status: z.literal('revoked'),
  revokedAt: z.string()
});

/** POST /v2/me/keys/:prefix/rotate request + one-time reveal response. */
export const RotateKeyRequestSchema = z.strictObject({
  graceHours: z.number().int().min(0).max(168).default(24)
});

export const MeRotatedKeySchema = MeCreatedKeySchema.extend({
  rotatedFrom: z.string(),
  graceUntil: z.string()
});

export const InvoicePayToSchema = z.object({
  address: z.string(),
  memo: z.string(),
  amountXlm: z.string(),
  asset: z.string()
});

export const InvoiceSchema = z.object({
  id: z.string(),
  orgId: z.string(),
  credits: z.number(),
  asset: z.string(),
  status: z.string(),
  amountStroops: z.string(),
  amountXlm: z.string(),
  receivedStroops: z.string(),
  receivedXlm: z.string(),
  excessStroops: z.string(),
  excessXlm: z.string(),
  partiallyPaid: z.boolean(),
  address: z.string(),
  memo: z.string(),
  payTo: InvoicePayToSchema,
  pricing: z.object({
    credits: z.number(),
    rateXlmPer1000: z.string(),
    rateStroopsPer1000: z.string(),
    amountStroops: z.string(),
    amountXlm: z.string(),
    rounding: z.literal('ceil'),
    source: z.string(),
    beta: z.boolean()
  }).optional(),
  txHash: z.string().nullable(),
  createdAt: z.union([z.string(), z.date()]),
  expiresAt: z.union([z.string(), z.date()]),
  paidAt: z.union([z.string(), z.date()]).nullable(),
  reused: z.boolean().optional()
});

export const MeInvoicesSchema = z.object({
  invoices: z.array(InvoiceSchema)
});

// E5 (#152): operator admin surface. The page/API is token-gated, but every
// response still crosses the zod boundary so a broken query can never ship a
// shape the console cannot render.
export const AdminOrgSchema = z.object({
  id: z.string(),
  name: z.string(),
  plan: z.string(),
  createdAt: z.string(),
  credits: z.number()
});

export const AdminKeyCountsSchema = z.object({
  active: z.number(),
  suspended: z.number(),
  revoked: z.number()
});

export const AdminOrgSummarySchema = AdminOrgSchema.extend({
  keys: AdminKeyCountsSchema
});

export const AdminOrgListSchema = z.object({
  results: z.array(AdminOrgSummarySchema)
});

export const AdminKeySchema = z.object({
  id: z.string(),
  prefix: z.string(),
  last4: z.string(),
  name: z.string(),
  status: z.string(),
  createdAt: z.string(),
  revokedAt: z.string().nullable()
});

export const AdminLedgerRowSchema = z.object({
  id: z.number(),
  kind: z.string(),
  delta: z.number(),
  endpoint: z.string().nullable(),
  cost: z.number().nullable(),
  note: z.string().nullable(),
  createdAt: z.string()
});

export const AdminAuditRowSchema = z.object({
  id: z.number(),
  actor: z.string(),
  action: z.string(),
  target: z.string().nullable(),
  meta: z.record(z.string(), z.any()).nullable(),
  createdAt: z.string()
});

export const AdminOrgDetailSchema = z.object({
  org: AdminOrgSchema,
  keys: z.array(AdminKeySchema),
  ledger: z.array(AdminLedgerRowSchema),
  audit: z.array(AdminAuditRowSchema)
});

export const AdminAdjustRequestSchema = z.strictObject({
  delta: z.number().int().refine((value) => value !== 0, {
    message: 'delta must be a non-zero integer'
  }),
  reason: z.string().trim().min(3, 'reason must be at least 3 characters')
});

export const AdminAdjustResultSchema = z.object({
  orgId: z.string(),
  balance: z.number(),
  ledgerId: z.number()
});

export const AdminKeyStatusRequestSchema = z.strictObject({
  status: z.enum(['suspended', 'active']),
  reason: z.string().trim().min(3, 'reason must be at least 3 characters')
});

export const AdminKeyStatusResultSchema = z.object({
  id: z.string(),
  status: z.enum(['suspended', 'active'])
});

export const AdminHealthSchema = HealthReportSchema.extend({
  db: z.boolean()
});

export const AdminOverviewOrgSchema = z.object({
  orgId: z.string(),
  name: z.string(),
  calls: z.number(),
  credits: z.number()
});

export const AdminOverviewSchema = z.object({
  orgsTotal: z.number(),
  orgsNew7d: z.number(),
  orgsNew30d: z.number(),
  activeOrgs7d: z.number(),
  activeKeys: z.number(),
  provisionsToday: z.number(),
  creditsGranted7d: z.number(),
  creditsBurned7d: z.number(),
  creditsGranted30d: z.number(),
  creditsBurned30d: z.number(),
  anonCredits7d: z.number(),
  topOrgs7d: z.array(AdminOverviewOrgSchema),
  topEndpoints7d: z.array(z.object({
    endpoint: z.string(),
    calls: z.number(),
    credits: z.number()
  })),
  lowBalanceOrgs: z.array(z.object({
    orgId: z.string(),
    name: z.string(),
    balance: z.number()
  }))
});

export const AdminBulkAdjustRequestSchema = z.strictObject({
  delta: z.number().int().min(1).max(1000000),
  reason: z.string().trim().min(3, 'reason must be at least 3 characters'),
  campaign: z.string().trim().min(3).max(80)
});

export const AdminBulkAdjustResultSchema = z.object({
  campaign: z.string(),
  grantedOrgs: z.number(),
  skippedOrgs: z.number(),
  totalCredits: z.number()
});
