'use strict';

import crypto from 'node:crypto';
import { promisify } from 'node:util';

import { getStore, storeEnabled } from '../store/index.js';
import { getPlan } from '../plans.js';
import { ipInAnyCidr } from '../net/cidr.js';
import logger from '../logger.js';

const KEY_FORMAT = /^gpa_([a-z2-7]{10})_([a-z2-7]{32})$/;
const EXEMPT_PATHS = new Set(['/v2/healthz', '/v2/readyz', '/healthz', '/readyz']);
const SCRYPT_KEYLEN = 32;

/** Today as YYYY-MM-DD (UTC), the bucket key for anonymous spend. */
export function today(now = new Date()) {
  return now.toISOString().slice(0, 10);
}

export function anonDailyCredits() {
  const value = Number(process.env.GPLAY_ANON_DAILY_CREDITS);
  return Number.isInteger(value) && value >= 0 ? value : 100;
}

/** Only /v2 is metered; docs, health and the legacy /api surface are not. */
export function isMeteredPath(pathname) {
  const path = String(pathname || '');
  return (path === '/v2' || path.startsWith('/v2/')) && !EXEMPT_PATHS.has(path);
}

const AUTH_MODES = ['off', 'optional', 'required'];

export function authMode(env = process.env) {
  const mode = String(env.GPLAY_AUTH_MODE || 'optional').trim().toLowerCase();
  return AUTH_MODES.includes(mode) ? mode : 'optional';
}

/**
 * #294: fail-closed boot check for GPLAY_AUTH_MODE. Unset (or blank) means
 * the default `optional`; any other value that is not off/optional/required
 * (case-insensitive, trimmed) is a misconfiguration, not a silent fallback.
 */
export function authModeIssue(env = process.env) {
  const raw = env.GPLAY_AUTH_MODE;
  if (raw === undefined || raw === null) return null;
  const value = String(raw).trim();
  if (!value) return null;
  if (AUTH_MODES.includes(value.toLowerCase())) return null;
  return `GPLAY_AUTH_MODE="${raw}" is invalid; expected one of off, optional, required`;
}

/** Values that must never be accepted as the production IP salt. */
const WEAK_IP_SALTS = new Set(['gplay-anon-v1', 'change-me']);

/**
 * Fail-closed salt check (security §7b.1): anonymous per-IP metering hashes
 * IPs with HMAC under GPLAY_IP_SALT. A missing/short/known-default salt makes
 * those hashes precomputable by anyone, so storage-on deployments must refuse
 * to boot without a real secret. Returns a human-readable issue or null.
 */
export function ipSaltIssue(env = process.env) {
  const salt = env.GPLAY_IP_SALT || '';
  if (!salt) return 'GPLAY_IP_SALT is not set (required when storage is enabled)';
  if (WEAK_IP_SALTS.has(salt)) return 'GPLAY_IP_SALT is a known placeholder value; set a random secret';
  if (salt.length < 16) return 'GPLAY_IP_SALT is too short (minimum 16 characters)';
  return null;
}

export function ipHash(req) {
  const salt = process.env.GPLAY_IP_SALT || 'gplay-anon-v1';
  const ip = req.ip || req.socket?.remoteAddress || 'unknown';
  return crypto.createHmac('sha256', salt).update(ip).digest('hex').slice(0, 32);
}

function presentedKey(req) {
  const header = req.get('authorization') || '';
  const match = /^Bearer\s+(.+)$/i.exec(header);
  if (match) return match[1].trim();
  const apiKey = req.get('x-api-key');
  return apiKey ? apiKey.trim() : null;
}

const scryptAsync = promisify(crypto.scrypt);

async function verifySecret(secret, stored) {
  const [scheme, saltHex, hashHex] = String(stored || '').split('$');
  if (scheme !== 'scrypt' || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, 'hex');
  // Async scrypt: the sync KDF blocked the event loop for every concurrent
  // caller on the shared vCPU (measured in the perf pass). Same parameters,
  // same stored hashes — verification work just no longer stalls the loop.
  const actual = await scryptAsync(secret, Buffer.from(saltHex, 'hex'), SCRYPT_KEYLEN);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

/**
 * Verified-key KDF cache: the DB row (status, grace, allowlist, hash) is
 * re-read on EVERY request, so revocation/suspension/rotation take effect
 * immediately. What the cache skips — for a short TTL, keyed by
 * sha256(presented key) and bound to the row's current hash — is only the
 * expensive scrypt verification, which is the part that blocked the event
 * loop. A rotated secret misses (different presented key / changed hash)
 * and re-verifies. Set GPLAY_KEY_VERIFY_CACHE_TTL_MS=0 to disable.
 */
const VERIFY_CACHE_MAX = 512;
const verifyCache = new Map();

export function clearKeyVerifyCache() {
  verifyCache.clear();
}

function verifyCacheTtlMs() {
  const value = Number(process.env.GPLAY_KEY_VERIFY_CACHE_TTL_MS);
  return Number.isInteger(value) && value >= 0 ? value : 30000;
}

function unauthorized(res, detail) {
  res.set('WWW-Authenticate', 'Bearer realm="google-play-api"');
  res.status(401).json({
    type: 'about:blank#UNAUTHORIZED',
    title: 'Unauthorized',
    status: 401,
    code: 'UNAUTHORIZED',
    detail
  });
}

function keyExpired(res) {
  res.set('WWW-Authenticate', 'Bearer realm="google-play-api"');
  res.status(401).json({
    type: 'about:blank#KEY_EXPIRED',
    title: 'API key expired',
    status: 401,
    code: 'KEY_EXPIRED',
    detail: 'This key is past its rotation grace period. Use the replacement key.'
  });
}

function ipNotAllowed(res) {
  res.status(403).json({
    type: 'about:blank#IP_NOT_ALLOWED',
    title: 'IP address not allowed',
    status: 403,
    code: 'IP_NOT_ALLOWED',
    detail: 'This key is restricted to networks that do not include the request IP.'
  });
}

/** Epoch milliseconds for a grace_until value, or null when there is none. */
function graceTimestamp(value) {
  if (value === undefined || value === null) return null;
  const date = value instanceof Date ? value : new Date(value);
  const time = date.getTime();
  return Number.isFinite(time) ? time : null;
}

/**
 * JSONB columns normally arrive parsed. Treat anything unreadable as an empty
 * allowlist (deny) rather than silently removing the network restriction.
 */
function allowlistFromRow(value) {
  if (value === undefined || value === null) return null;
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

function requestIp(req) {
  return req.ip || req.socket?.remoteAddress || '';
}

/**
 * Resolve the caller: a valid key becomes an org identity, a missing key falls
 * back to anonymous (quota-checked) unless GPLAY_AUTH_MODE=required, and
 * GPLAY_AUTH_MODE=off skips authentication entirely.
 */
export function authenticate() {
  return async function authMiddleware(req, res, next) {
    if (!isMeteredPath(req.path) || authMode() === 'off' || !storeEnabled()) return next();

    const key = presentedKey(req);
    // A dashboard session (WorkOS, set by the session middleware on /v2/me/*)
    // is an organisation identity too — preserve it instead of demoting the
    // caller to anonymous. An explicit API key always wins over the cookie.
    if (!key && req.auth?.kind === 'session') return next();
    if (!key) {
      if (authMode() === 'required') return unauthorized(res, 'An API key is required for /v2 endpoints.');
      req.auth = { kind: 'anon', ipHash: ipHash(req) };
      return next();
    }

    const match = KEY_FORMAT.exec(key);
    if (!match) return unauthorized(res, 'Malformed API key. Expected gpa_<prefix>_<secret>.');

    const [, prefix, secret] = match;
    try {
      const store = getStore();
      // Fresh DB row every request: status/grace/allowlist below are always
      // current, so revocation and suspension bite immediately (#238 fix
      // round 2 — an earlier cache serving the whole row broke that).
      const row = await store.one(
        `SELECT k.id, k.org_id, k.status, k.revoked_reason, k.hash, k.grace_until, k.ip_allowlist, o.plan
         FROM api_keys k JOIN orgs o ON o.id = k.org_id WHERE k.prefix = ?`,
        [prefix]
      );

      if (!row) {
        return unauthorized(res, 'Unknown or invalid API key.');
      }
      const ttlMs = verifyCacheTtlMs();
      const cacheKey = crypto.createHash('sha256').update(key).digest('hex');
      const cached = ttlMs > 0 ? verifyCache.get(cacheKey) : null;
      const cacheHit = Boolean(cached && Date.now() - cached.at < ttlMs && cached.hash === row.hash);
      if (!cacheHit) {
        if (!(await verifySecret(secret, row.hash))) {
          return unauthorized(res, 'Unknown or invalid API key.');
        }
        if (ttlMs > 0) {
          verifyCache.set(cacheKey, { at: Date.now(), hash: row.hash });
          if (verifyCache.size > VERIFY_CACHE_MAX) {
            verifyCache.delete(verifyCache.keys().next().value);
          }
        }
      }
      // Revoked keys keep the documented 403 KEY_REVOKED contract; an expired
      // rotation grace window is an authentication failure (401 KEY_EXPIRED).
      // A swept key (#404) is already `revoked` with revoked_reason 'expired',
      // and must keep answering 401 — the sweep is bookkeeping, not a contract
      // change.
      if (row.status !== 'active') {
        if (row.revoked_reason === 'expired') return keyExpired(res);
        req.auth = { kind: 'key', keyId: row.id, orgId: row.org_id, plan: row.plan, status: row.status };
        res.status(403).json({
          type: 'about:blank#KEY_REVOKED',
          title: 'API key revoked',
          status: 403,
          code: 'KEY_REVOKED',
          detail: 'This key was revoked. Create a new key for the org.'
        });
        return undefined;
      }

      const graceAt = graceTimestamp(row.grace_until);
      if (graceAt !== null && graceAt <= Date.now()) {
        return keyExpired(res);
      }

      const allowlist = allowlistFromRow(row.ip_allowlist);
      if (allowlist !== null && !ipInAnyCidr(requestIp(req), allowlist)) {
        return ipNotAllowed(res);
      }

      req.auth = {
        kind: 'key',
        keyId: row.id,
        orgId: row.org_id,
        plan: row.plan,
        planLimits: getPlan(row.plan)
      };
      if (graceAt !== null) {
        req.auth.graceUntil = new Date(graceAt).toISOString();
        res.set('Deprecation', 'true');
        res.set('Sunset', new Date(graceAt).toUTCString());
      }
      res.set('X-RateLimit-Plan', row.plan);
      return next();
    } catch (err) {
      logger.error({ err: err.message }, 'api key lookup failed');
      return next(err);
    }
  };
}

export default authenticate;
