'use strict';

import crypto from 'node:crypto';
import { WorkOS } from '@workos-inc/node';

/**
 * WorkOS AuthKit integration boundary (SaaS milestone §2).
 *
 * WorkOS owns human identity only: credentials, verified email, sessions.
 * API keys (`gpa_…`) remain our own machine credential, and `/v2/admin`
 * never accepts a WorkOS session — three separate audiences, enforced by
 * three separate middlewares.
 *
 * Everything here reads config from env at call time so tests and the
 * not-configured deployment (503, never a crash) behave identically:
 *   WORKOS_API_KEY, WORKOS_CLIENT_ID, WORKOS_WEBHOOK_SECRET,
 *   WORKOS_COOKIE_PASSWORD (seals the session cookie; ≥32 chars)
 */

let cachedClient = null;

export function workosConfig(env = process.env) {
  return {
    apiKey: env.WORKOS_API_KEY || '',
    clientId: env.WORKOS_CLIENT_ID || '',
    webhookSecret: env.WORKOS_WEBHOOK_SECRET || '',
    cookiePassword: env.WORKOS_COOKIE_PASSWORD || ''
  };
}

export function workosConfigured(env = process.env) {
  const config = workosConfig(env);
  return Boolean(config.apiKey && config.clientId && config.cookiePassword);
}

/**
 * #294: fail-closed boot check for the session-cookie sealing secret.
 * Unset/blank is fine (WorkOS login disabled); a set value shorter than 32
 * characters is weak and refuses boot. Never include the value itself.
 */
export function workosCookiePasswordIssue(env = process.env) {
  const cookiePassword = env.WORKOS_COOKIE_PASSWORD || '';
  if (!cookiePassword) return null;
  if (cookiePassword.length < 32) {
    return `WORKOS_COOKIE_PASSWORD must be at least 32 characters (got ${cookiePassword.length})`;
  }
  return null;
}

// Alias kept for callers/tests that prefer the broader config-check name.
export const workosConfigIssue = workosCookiePasswordIssue;

export function webhookConfigured(env = process.env) {
  return Boolean(workosConfig(env).webhookSecret);
}

export function getWorkosClient() {
  const { apiKey } = workosConfig();
  if (!apiKey) return null;
  if (!cachedClient) cachedClient = new WorkOS(apiKey);
  return cachedClient;
}

/** Test hook: drop the cached SDK client (env changes between suites). */
export function resetWorkosClient() {
  cachedClient = null;
}

export const SESSION_COOKIE = 'wos-session';

/** Parse one cookie out of a Cookie header (no cookie-parser dependency). */
export function cookieValue(req, name) {
  const header = req.get('cookie') || '';
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) {
      return decodeURIComponent(part.slice(eq + 1).trim());
    }
  }
  return null;
}

export function sessionCookieHeader(req, sealedSession) {
  const secure = req.secure || process.env.NODE_ENV === 'production' ? '; Secure' : '';
  return `${SESSION_COOKIE}=${encodeURIComponent(sealedSession)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${60 * 60 * 24 * 30}${secure}`;
}

export function clearSessionCookieHeader() {
  return `${SESSION_COOKIE}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0`;
}

/**
 * WorkOS webhook signature verification (official scheme): header
 * `WorkOS-Signature: t=<epoch-ms>,v1=<hex>`, signature is hex HMAC-SHA256
 * keyed with the endpoint secret as-is over `<t>.<rawBody>`, compared in
 * constant time. Enforces a 5-minute replay tolerance.
 * @returns {boolean}
 */
export function verifyWebhookSignature({ rawBody, headers, secret, nowMs = Date.now(), toleranceMs = 300000 }) {
  if (!secret || !rawBody) return false;
  const sigHeader = headers['workos-signature'] || '';
  let timestamp = '';
  const candidates = [];
  for (const part of sigHeader.split(',')) {
    const trimmed = part.trim();
    if (trimmed.startsWith('t=')) timestamp = trimmed.slice(2);
    else if (trimmed.startsWith('v1=')) candidates.push(trimmed.slice(3));
  }
  if (!timestamp || !candidates.length) return false;

  const ts = Number(timestamp);
  if (!Number.isInteger(ts) || Math.abs(nowMs - ts) > toleranceMs) return false;

  const expected = Buffer.from(
    crypto.createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex')
  );
  return candidates.some((candidate) => {
    const presented = Buffer.from(candidate);
    return presented.length === expected.length && crypto.timingSafeEqual(presented, expected);
  });
}

/**
 * Authenticate the sealed session cookie. Returns the WorkOS user + org on
 * success (refreshing the sealed cookie via `res` when the access token has
 * rotated), or null when there is no valid session.
 */
export async function loadSession(req, res, client = getWorkosClient()) {
  if (!client) return null;
  const { cookiePassword } = workosConfig();
  const sealed = cookieValue(req, SESSION_COOKIE);
  if (!sealed || !cookiePassword) return null;

  const session = client.userManagement.loadSealedSession({ sessionData: sealed, cookiePassword });
  const result = await session.authenticate();
  if (result.authenticated) {
    return { user: result.user, organizationId: result.organizationId || null, session };
  }

  // Access token expired: try a refresh once and re-seal the cookie.
  try {
    const refreshed = await session.refresh({ cookiePassword });
    if (refreshed.authenticated && refreshed.sealedSession) {
      res.setHeader('Set-Cookie', sessionCookieHeader(req, refreshed.sealedSession));
      return { user: refreshed.user, organizationId: refreshed.organizationId || null, session };
    }
  } catch {
    // Refresh failure is just "logged out" — never a 500 on a page load.
  }
  return null;
}

export default {
  workosConfig,
  workosConfigured,
  workosCookiePasswordIssue,
  workosConfigIssue,
  webhookConfigured,
  getWorkosClient,
  resetWorkosClient,
  verifyWebhookSignature,
  loadSession,
  cookieValue,
  SESSION_COOKIE
};
