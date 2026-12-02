'use strict';

import crypto from 'node:crypto';

import { getStore, storeEnabled } from '../store/index.js';
import { getPlan } from '../plans.js';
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

export function authMode() {
  const mode = String(process.env.GPLAY_AUTH_MODE || 'optional').toLowerCase();
  return ['off', 'optional', 'required'].includes(mode) ? mode : 'optional';
}

function ipHash(req) {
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

function verifySecret(secret, stored) {
  const [scheme, saltHex, hashHex] = String(stored || '').split('$');
  if (scheme !== 'scrypt' || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = crypto.scryptSync(secret, Buffer.from(saltHex, 'hex'), SCRYPT_KEYLEN);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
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

/**
 * Resolve the caller: a valid key becomes an org identity, a missing key falls
 * back to anonymous (quota-checked) unless GPLAY_AUTH_MODE=required, and
 * GPLAY_AUTH_MODE=off skips authentication entirely.
 */
export function authenticate() {
  return async function authMiddleware(req, res, next) {
    if (!isMeteredPath(req.path) || authMode() === 'off' || !storeEnabled()) return next();

    const key = presentedKey(req);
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
      const row = await store.one(
        'SELECT k.id, k.org_id, k.status, k.hash, o.plan FROM api_keys k JOIN orgs o ON o.id = k.org_id WHERE k.prefix = ?',
        [prefix]
      );

      if (!row || !verifySecret(secret, row.hash)) {
        return unauthorized(res, 'Unknown or invalid API key.');
      }
      if (row.status !== 'active') {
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

      req.auth = {
        kind: 'key',
        keyId: row.id,
        orgId: row.org_id,
        plan: row.plan,
        planLimits: getPlan(row.plan)
      };
      res.set('X-RateLimit-Plan', row.plan);
      return next();
    } catch (err) {
      logger.error({ err: err.message }, 'api key lookup failed');
      return next(err);
    }
  };
}

export default authenticate;
