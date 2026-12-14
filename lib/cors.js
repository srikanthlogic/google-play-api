'use strict';

/**
 * CORS policy for the whole surface (v1 /api and v2 alike).
 *
 * Auth is a bearer token or `X-API-Key`, never a cookie, so a wildcard origin
 * is safe and `credentials` stays off — a browser refuses the combination
 * anyway. What a browser client *must* be able to do is read the metering and
 * cache headers, otherwise a JS caller cannot tell what a request cost or
 * whether it was served from cache.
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

export default corsOptions;
