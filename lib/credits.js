'use strict';

/**
 * Per-endpoint credit costs.
 *
 * Keys match the logical endpoint names used across the v2 API, not raw URLs.
 * costFor() also resolves a request path (e.g. '/v2/apps/com.foo/reviews') to
 * the same keys so route handlers can charge without hard-coding numbers.
 *
 * apps.batch is charged per requested app elsewhere; costFor returns the floor
 * (1) and the caller multiplies by the batch size.
 */
export const COST_TABLE = Object.freeze({
  search: 1,
  suggest: 1,
  'apps.details': 1,
  'apps.similar': 1,
  'apps.permissions': 1,
  'apps.datasafety': 1,
  'apps.reviews': 1,
  'apps.availability': 1,
  'apps.batch': 1,
  lists: 1,
  developers: 1,
  'reviews.export': 5,
  // One GraphQL query may resolve several resources; charge two credits.
  graphql: 2,
  'apps.history': 0,
  'apps.changes': 0,
  categories: 0,
  collections: 0,
  health: 0,
  // Reading your own account state is free: a customer must never spend their
  // last credit to discover they have none.
  me: 0
});

// Unknown routes are charged the floor rather than being free by accident.
const FALLBACK_COST = 1;

const PREFIX_SEGMENTS = new Set(['api', 'v1', 'v2']);

function segmentsOf(input) {
  const raw = String(input || '');
  const pathOnly = raw.split('?')[0].split('#')[0];
  return pathOnly.split('/').filter(Boolean);
}

function stripVersionPrefix(segments) {
  const segs = [...segments];
  while (segs.length && PREFIX_SEGMENTS.has(segs[0].toLowerCase())) {
    segs.shift();
  }
  return segs;
}

function keyForSegments(segments) {
  const [a, b, c, d] = stripVersionPrefix(segments);
  if (!a) return null;

  switch (a.toLowerCase()) {
  case 'health':
  case 'healthz':
  case 'readyz':
    return 'health';
  case 'search':
    return 'search';
  case 'suggest':
    return 'suggest';
  case 'lists':
    return 'lists';
  case 'developers':
    return 'developers';
  case 'graphql':
    return 'graphql';
  case 'me':
    return 'me';
  case 'categories':
    return 'categories';
  case 'collections':
    return 'collections';
  case 'reviews':
    return b && b.toLowerCase() === 'export' ? 'reviews.export' : null;
  case 'apps': {
    if (!b) return null;
    if (b.toLowerCase() === 'batch') return 'apps.batch';
    if (!c) return 'apps.details';
    switch (c.toLowerCase()) {
    case 'similar':
      return 'apps.similar';
    case 'permissions':
      return 'apps.permissions';
    case 'datasafety':
      return 'apps.datasafety';
    case 'reviews':
      // Streaming export is the bulk path; it costs more than a page of reviews.
      return d && d.toLowerCase() === 'export' ? 'reviews.export' : 'apps.reviews';
    case 'availability':
      return 'apps.availability';
    case 'history':
      return 'apps.history';
    case 'changes':
      return 'apps.changes';
    default:
      return null;
    }
  }
  default:
    return null;
  }
}

/**
 * Credit cost for an endpoint.
 *
 * @param {string} method logical endpoint name ('apps.details') or an HTTP verb
 * @param {string} [path] request path, used when method is not a cost key
 * @returns {number}
 */
export function costFor(method, path) {
  const name = String(method || '').trim();
  if (Object.prototype.hasOwnProperty.call(COST_TABLE, name)) {
    return COST_TABLE[name];
  }

  const target = path === undefined && name.includes('/') ? name : path;
  const key = keyForSegments(segmentsOf(target));
  return key === null ? FALLBACK_COST : COST_TABLE[key];
}

export default costFor;
