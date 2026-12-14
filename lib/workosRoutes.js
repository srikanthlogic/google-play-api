'use strict';

import crypto from 'node:crypto';
import fs from 'node:fs';

import Express from 'express';

import {
  getWorkosClient,
  workosConfig,
  workosConfigured,
  webhookConfigured,
  verifyWebhookSignature,
  loadSession,
  cookieValue,
  sessionCookieHeader,
  clearSessionCookieHeader,
  SESSION_COOKIE
} from './workos.js';
import { provisionOrgForWorkosUser, suspendOrgKeysForWorkosUser, removeWorkosMembership, ProvisionCapError } from './provision.js';
import { ipHash } from './middleware/auth.js';
import { getPlan } from './plans.js';
import { storeEnabled } from './store/index.js';
import logger from './logger.js';

/**
 * Human-identity surface (SaaS milestone §2): WorkOS AuthKit login/callback,
 * dashboard session resolution for /v2/me/*, and the WorkOS webhook.
 *
 * Invariants: a WorkOS session authenticates ONLY /v2/me/* (org-scoped
 * account reads + key creation); it never satisfies the API-key gate elsewhere
 * and never authenticates /v2/admin. An explicit API-key header always wins
 * over the session cookie.
 */

function problem(res, status, code, title, detail) {
  res.status(status).type('application/problem+json').json({
    type: `about:blank#${code}`,
    title,
    status,
    code,
    detail
  });
}

function notConfigured(res) {
  problem(res, 503, 'WORKOS_NOT_CONFIGURED', 'Identity not configured', 'WorkOS AuthKit is not configured on this deployment.');
}

function redirectUriFor(req) {
  return process.env.WORKOS_REDIRECT_URI || `${req.protocol}://${req.get('host')}/auth/callback`;
}

/**
 * Resolve a WorkOS dashboard session into an org-scoped `req.auth`
 * (kind 'session'), provisioning the org just-in-time on first login.
 * Mounted on /v2/me/* BEFORE the API-key authenticate() middleware, which
 * preserves a session identity when no key is presented.
 */
export function dashboardSession(clientOverride) {
  return async function dashboardSessionMiddleware(req, res, next) {
    try {
      if (!workosConfigured() || !storeEnabled()) return next();
      if (req.get('authorization') || req.get('x-api-key')) return next();
      if (!cookieValue(req, SESSION_COOKIE)) return next();

      const session = await loadSession(req, res, clientOverride || getWorkosClient());
      if (!session) return next();

      const provisioned = await provisionOrgForWorkosUser({
        workosUserId: session.user.id,
        workosOrgId: session.organizationId,
        ipHash: ipHash(req)
      });
      req.auth = {
        kind: 'session',
        workosUserId: session.user.id,
        orgId: provisioned.orgId,
        plan: provisioned.plan,
        planLimits: getPlan(provisioned.plan)
      };
      req.workosUser = session.user;
      res.set('X-RateLimit-Plan', provisioned.plan);
      return next();
    } catch (err) {
      if (err instanceof ProvisionCapError) {
        problem(res, 429, 'SIGNUP_CAP_EXCEEDED', 'Signup limit reached', 'Too many accounts were created from this network today. Try again tomorrow.');
        return undefined;
      }
      logger.error({ err: err.message }, 'dashboard session resolution failed');
      return next(err);
    }
  };
}

// --- Dashboard page ----------------------------------------------------------

const dashboardHtml = fs.readFileSync(new URL('./dashboard.html', import.meta.url), 'utf8');
const dashboardLoginHtml = fs.readFileSync(new URL('./dashboardLogin.html', import.meta.url), 'utf8');

const DASHBOARD_SIGN_IN = `<p class="muted">WorkOS AuthKit handles sign-in for your PlayPulse account.</p>
    <div class="cta-row">
      <a class="btn btn-primary" href="/auth/login">Sign in</a>
      <a class="btn btn-ghost" href="/docs/auth.html">Auth &amp; API keys</a>
    </div>`;

const DASHBOARD_SIGN_IN_UNAVAILABLE = `<div class="callout warn" role="status">
      <strong>Sign-in is not configured on this deployment.</strong>
      WorkOS AuthKit is not set up here, so the dashboard cannot sign you in.
      You can still browse the <a href="/docs/">documentation</a> or the <a href="/api-docs">API reference</a>.
    </div>`;

function inlineHashes(tag, ...htmls) {
  const re = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'gi');
  const hashes = new Set();
  for (const html of htmls) {
    let match;
    while ((match = re.exec(html)) !== null) {
      hashes.add(`'sha256-${crypto.createHash('sha256').update(match[1]).digest('base64')}'`);
    }
  }
  return [...hashes].join(' ') || '\'none\'';
}

// Union of both templates' inline hashes: safe because hashes only permit the
// exact inline blocks shipped in one of the two server-side states.
const DASHBOARD_CSP = [
  'default-src \'none\'',
  `script-src ${inlineHashes('script', dashboardHtml, dashboardLoginHtml)}`,
  `style-src ${inlineHashes('style', dashboardHtml, dashboardLoginHtml)}`,
  'img-src \'self\' data:',
  'connect-src \'self\'',
  'base-uri \'none\'',
  'form-action \'self\'',
  'frame-ancestors \'none\''
].join('; ');

function dashboardLoginPage() {
  const signIn = workosConfigured() ? DASHBOARD_SIGN_IN : DASHBOARD_SIGN_IN_UNAVAILABLE;
  return dashboardLoginHtml.replace('{{SIGN_IN}}', signIn);
}

export function dashboardPageHandler(req, res) {
  res.setHeader('Content-Security-Policy', DASHBOARD_CSP);
  res.type('text/html');
  const html = req.auth?.kind === 'session' ? dashboardHtml : dashboardLoginPage();
  res.send(html);
}

// --- Auth routes -------------------------------------------------------------

export function createAuthRouter(clientOverride) {
  const router = Express.Router();
  const client = () => clientOverride || getWorkosClient();

  router.get('/auth/login', (req, res) => {
    const workos = client();
    if (!workosConfigured() || !workos) return notConfigured(res);
    const url = workos.userManagement.getAuthorizationUrl({
      provider: 'authkit',
      clientId: workosConfig().clientId,
      redirectUri: redirectUriFor(req)
    });
    res.redirect(url);
  });

  router.get('/auth/callback', async (req, res, next) => {
    try {
      const workos = client();
      if (!workosConfigured() || !workos) return notConfigured(res);
      const code = req.query.code;
      if (typeof code !== 'string' || !code) {
        problem(res, 400, 'VALIDATION_ERROR', 'Missing authorization code', 'The identity provider did not return a code.');
        return undefined;
      }

      const authResponse = await workos.userManagement.authenticateWithCode({
        code,
        clientId: workosConfig().clientId,
        ipAddress: req.ip,
        userAgent: req.get('user-agent'),
        session: { sealSession: true, cookiePassword: workosConfig().cookiePassword }
      });
      const sealed = authResponse.sealedSession;
      if (!sealed) {
        logger.error('WorkOS callback returned no sealed session');
        problem(res, 502, 'IDENTITY_PROVIDER_ERROR', 'Identity provider error', 'The identity provider did not return a session.');
        return undefined;
      }

      // JIT provisioning at first login: this is where the client IP is real
      // (webhook deliveries originate from WorkOS, not the user).
      if (storeEnabled()) {
        await provisionOrgForWorkosUser({
          workosUserId: authResponse.user.id,
          workosOrgId: authResponse.organizationId || null,
          ipHash: ipHash(req)
        });
      }

      res.setHeader('Set-Cookie', sessionCookieHeader(req, sealed));
      res.redirect('/dashboard');
      return undefined;
    } catch (err) {
      if (err instanceof ProvisionCapError) {
        problem(res, 429, 'SIGNUP_CAP_EXCEEDED', 'Signup limit reached', 'Too many accounts were created from this network today. Try again tomorrow.');
        return undefined;
      }
      return next(err);
    }
  });

  router.get('/auth/logout', async (req, res) => {
    res.setHeader('Set-Cookie', clearSessionCookieHeader());
    const workos = client();
    if (workosConfigured() && workos && cookieValue(req, SESSION_COOKIE)) {
      try {
        const session = await loadSession(req, res, workos);
        if (session?.session) {
          const returnTo = `${req.protocol}://${req.get('host')}/`;
          res.redirect(session.session.getLogoutUrl({ returnTo }));
          return;
        }
      } catch {
        // Fall through to the local redirect.
      }
    }
    res.redirect('/');
  });

  router.get('/dashboard', dashboardSession(clientOverride), dashboardPageHandler);

  return router;
}

// --- Webhook -----------------------------------------------------------------

export function createWebhookRouter() {
  const router = Express.Router();

  router.post(
    '/',
    Express.raw({ type: 'application/json', limit: '256kb' }),
    async (req, res, next) => {
      try {
        if (!webhookConfigured()) {
          problem(res, 503, 'WEBHOOKS_NOT_CONFIGURED', 'Webhooks not configured', 'A WorkOS webhook secret is not configured on this deployment.');
          return;
        }
        const rawBody = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
        const headers = {
          'workos-signature': req.get('workos-signature')
        };
        const valid = verifyWebhookSignature({
          rawBody,
          headers,
          secret: workosConfig().webhookSecret
        });
        if (!valid) {
          problem(res, 401, 'WEBHOOK_SIGNATURE_INVALID', 'Invalid webhook signature', 'The webhook signature did not verify.');
          return;
        }

        let payload;
        try {
          payload = JSON.parse(rawBody);
        } catch {
          problem(res, 400, 'VALIDATION_ERROR', 'Invalid webhook payload', 'Body is not valid JSON.');
          return;
        }

        const event = payload.event || '';
        const data = payload.data || {};

        // Provisioning is deliberately NOT done here (see provision.js): the
        // webhook carries no client IP. It handles lifecycle only.
        if (event === 'user.deleted' && data.id) {
          await suspendOrgKeysForWorkosUser(data.id, 'workos-webhook');
        } else if (event === 'organization_membership.deleted') {
          const userId = data.user_id || data.userId || data.user?.id;
          if (userId) await removeWorkosMembership(userId);
        }

        res.status(200).json({ received: true });
      } catch (err) {
        next(err);
      }
    }
  );

  return router;
}

export default createAuthRouter();
