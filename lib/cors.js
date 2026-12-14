'use strict';

/**
 * CORS policy for the whole surface (v1 /api and v2 alike).
 *
 * Auth is a bearer token or `X-API-Key`, never a cookie, so a wildcard origin
 * is safe and `credentials` stays off — a browser refuses the combination
 * anyway. What a browser client *must* be able to do is read the metering and
 * cache headers, otherwise a JS caller cannot tell what a request cost or
 * whether it was served from cache.
 *
 * G2 (#266): the authenticated surfaces (/v2/me/*, /v2/admin/*) are narrowed.
 * A leaked key riding in a browser on an arbitrary site should not be able
 * to read account/balance data cross-origin, so those paths only reflect
 * the request Origin when it is same-origin (the dashboard's own calls) or
 * listed in CORS_ALLOWED_ORIGINS (comma-separated). Everything else —
 * including the public API and /v2/graphql playground — keeps the wildcard.
 * Non-browser callers (no Origin header) are unaffected: CORS never gated
 * them, and bearer auth still does.
 */

export const ALLOWED_METHODS = Object.freeze(['GET', 'HEAD', 'POST', 'OPTIONS']);

export const ALLOWED_HEADERS = Object.freeze([
  'Content-Type',
  'Authorization',
  'X-API-Key',
  'X-Requested-With',
  'Accept'
]);

export const EXPOSED_HEADERS = Object.freeze([
  'X-Request-Id',
  'Server-Timing',
  'X-Credits-Charged',
  'X-RateLimit-Plan',
  'X-Cache',
  'X-Data-Stale',
  'X-Export-Cap',
  'RateLimit-Limit',
  'RateLimit-Remaining',
  'RateLimit-Reset',
  'Retry-After',
  'Deprecation',
  'Sunset'
]);

export const corsOptions = Object.freeze({
  origin: '*',
  credentials: false,
  // POST exists only for GraphQL documents sent as JSON bodies.
  methods: [...ALLOWED_METHODS],
  allowedHeaders: [...ALLOWED_HEADERS],
  exposedHeaders: [...EXPOSED_HEADERS],
  maxAge: 600,
  optionsSuccessStatus: 204
});

/** Paths whose responses carry account/operator data (G2 narrowing). */
export const AUTHENTICATED_SURFACE_PREFIXES = Object.freeze(['/v2/me', '/v2/admin']);

export const isAuthenticatedSurface = (path) =>
  AUTHENTICATED_SURFACE_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));

/** Parse CORS_ALLOWED_ORIGINS (comma-separated, trailing slashes tolerated). */
export const allowedOriginsFromEnv = (env = process.env) =>
  (env.CORS_ALLOWED_ORIGINS || '')
    .split(',')
    .map((origin) => origin.trim().replace(/\/$/, ''))
    .filter(Boolean);

/**
 * Per-request CORS options: the public wildcard everywhere except the
 * authenticated surfaces, where the Origin is reflected only for
 * same-origin calls or CORS_ALLOWED_ORIGINS entries (otherwise no
 * Access-Control-Allow-Origin is emitted and browsers block the read).
 */
export function corsOptionsForRequest(req) {
  const path = req.path || (req.url || '').split('?')[0];
  if (!isAuthenticatedSurface(path)) return corsOptions;

  const origin = req.headers?.origin;
  if (!origin) return corsOptions;

  let sameOrigin = false;
  const host = req.headers?.host;
  if (host) {
    try {
      sameOrigin = new URL(origin).host === host;
    } catch {
      sameOrigin = false;
    }
  }
  const reflected = sameOrigin || allowedOriginsFromEnv().includes(origin.replace(/\/$/, ''));
  return Object.freeze({ ...corsOptions, origin: reflected ? origin : false });
}

export default corsOptions;
