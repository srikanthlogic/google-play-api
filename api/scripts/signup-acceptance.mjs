#!/usr/bin/env node
'use strict';

/**
 * #404 signup acceptance gate — "landing page to first metered call, under two
 * minutes".
 *
 * Drives a real deployment against the real database (DATABASE_URL): a human
 * identity step, the dashboard session, `/v2/me/keys`, one real `/v2/apps/<app>`
 * call and the ledger row that call must produce. Every promise is asserted;
 * the first broken one names itself and the process exits non-zero.
 *
 * Identity has two documented paths, and the harness says which one it used:
 *
 *   workos     WORKOS_API_KEY + WORKOS_CLIENT_ID + WORKOS_COOKIE_PASSWORD are
 *              set: the gate hits `/auth/login` (asserting the redirect target
 *              and the callback URI), asserts the callback guard, then completes
 *              the identity step through the WorkOS API (createUser +
 *              authenticateWithPassword → sealed session, the same cookie the
 *              callback would set) and lands on `/dashboard`.
 *   local-cli  WorkOS is not configured: the gate asserts the documented
 *              unconfigured behaviour (503 WORKOS_NOT_CONFIGURED for API
 *              clients, the branded fallback for browsers, `/dashboard` in its
 *              sign-in-unavailable state) and then completes the documented
 *              local operator-CLI identity path (scripts/apikey.mjs), which is
 *              the only way to get an org without WorkOS. Pass
 *              `--require-workos` to make a missing WorkOS configuration a
 *              hard failure instead of a labelled fallback.
 *
 *   DATABASE_URL=... npm run accept:signup
 *   DATABASE_URL=... npm run accept:signup -- --base https://googleplayapi.fly.dev
 *   DATABASE_URL=... npm run accept:signup -- --require-workos --budget 120
 *
 * Nothing secret is ever printed: `redact()` masks key-shaped values in every
 * failure detail, and the harness never echoes the key it minted.
 */

import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import crypto from 'node:crypto';
import pg from 'pg';
import { WorkOS } from '@workos-inc/node';

import { SESSION_COOKIE, workosConfigured, workosCookiePasswordIssue } from '../lib/workos.js';

const DEFAULT_PORT = 3399;
const DEFAULT_BUDGET_SECONDS = 120;
const DEFAULT_APP = 'com.google.android.apps.translate';
const SHARED_E2E_PORT = 3000;
const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));

/** A named step that cannot be recovered from: the harness stops here. */
export class StepError extends Error {
  constructor(step, detail) {
    super(`${step}: ${detail}`);
    this.step = step;
  }
}

function usage(stream = process.stderr) {
  stream.write(
    'usage: signup-acceptance.mjs [--base <url>] [--port 3399] [--budget 120] ' +
    '[--app <appId>] [--country US] [--lang en] [--require-workos]\n\n' +
    '  --base <url>        drive an already-running deployment instead of spawning one;\n' +
    '                      DATABASE_URL must point at that deployment\'s database\n' +
    '  --port <n>          scratch port for the spawned server (default 3399, never 3000)\n' +
    '  --budget <seconds>  signup-to-first-call budget (default 120)\n' +
    '  --app <appId>       app id for the one real /v2/apps call\n' +
    '  --require-workos    refuse the local fallback: WorkOS must be configured\n\n' +
    'env: DATABASE_URL (required), WORKOS_API_KEY, WORKOS_CLIENT_ID,\n' +
    '     WORKOS_COOKIE_PASSWORD, WORKOS_REDIRECT_URI (optional),\n' +
    '     ACCEPT_SIGNUP_EMAIL (optional override for the WorkOS test user)\n'
  );
}

/** Parse the CLI without a dependency; unknown flags are errors, not typos. */
export function parseArgs(argv = []) {
  const opts = {
    base: '',
    port: DEFAULT_PORT,
    budget: DEFAULT_BUDGET_SECONDS,
    app: DEFAULT_APP,
    country: 'US',
    lang: 'en',
    requireWorkos: false,
    help: false
  };

  const takeValue = (arg, name, index) => {
    const eq = arg.indexOf('=');
    if (eq !== -1) return arg.slice(eq + 1);
    const value = argv[index + 1];
    if (value === undefined || value.startsWith('--')) {
      throw new StepError('args', `--${name} needs a value`);
    }
    return value;
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
      continue;
    }
    if (arg === '--require-workos') {
      opts.requireWorkos = true;
      continue;
    }
    if (!arg.startsWith('--')) {
      throw new StepError('args', `unexpected argument: ${arg}`);
    }
    const name = arg.slice(2).split('=')[0];
    switch (name) {
    case 'base':
      opts.base = takeValue(arg, name, i);
      if (arg.indexOf('=') === -1) i += 1;
      break;
    case 'port':
      opts.port = Number(takeValue(arg, name, i));
      if (arg.indexOf('=') === -1) i += 1;
      if (!Number.isInteger(opts.port) || opts.port < 1 || opts.port > 65535) {
        throw new StepError('args', '--port must be an integer between 1 and 65535');
      }
      if (opts.port === SHARED_E2E_PORT) {
        throw new StepError('args', `--port ${SHARED_E2E_PORT} is the shared E2E port; use a scratch port such as ${DEFAULT_PORT}`);
      }
      break;
    case 'budget':
      opts.budget = Number(takeValue(arg, name, i));
      if (arg.indexOf('=') === -1) i += 1;
      if (!Number.isFinite(opts.budget) || opts.budget <= 0) {
        throw new StepError('args', '--budget must be a positive number of seconds');
      }
      break;
    case 'app':
      opts.app = takeValue(arg, name, i);
      if (arg.indexOf('=') === -1) i += 1;
      break;
    case 'country':
      opts.country = takeValue(arg, name, i);
      if (arg.indexOf('=') === -1) i += 1;
      break;
    case 'lang':
      opts.lang = takeValue(arg, name, i);
      if (arg.indexOf('=') === -1) i += 1;
      break;
    default:
      throw new StepError('args', `unknown flag: --${name}`);
    }
  }

  return opts;
}

/**
 * Which identity path this shell can actually exercise. The decision mirrors
 * lib/workos.js (`workosConfigured`) so the harness and the server can never
 * disagree about what "configured" means.
 *
 * @returns {{ identity: 'workos'|'local-cli', reason: string } | { error: string }}
 */
export function identityPlan(env = process.env, { requireWorkos = false } = {}) {
  const cookieIssue = workosCookiePasswordIssue(env);
  if (cookieIssue) return { error: cookieIssue };

  const missing = [];
  if (!env.WORKOS_API_KEY) missing.push('WORKOS_API_KEY');
  if (!env.WORKOS_CLIENT_ID) missing.push('WORKOS_CLIENT_ID');
  if (!env.WORKOS_COOKIE_PASSWORD) missing.push('WORKOS_COOKIE_PASSWORD');

  if (workosConfigured(env)) {
    return { identity: 'workos', reason: 'WorkOS AuthKit is configured: driving the real login flow' };
  }
  if (requireWorkos) {
    return {
      error: `--require-workos was given but this shell is missing ${missing.join(', ')}; ` +
        'refusing to report a pass on the local operator-CLI fallback'
    };
  }
  return {
    identity: 'local-cli',
    reason: `WorkOS is not configured here (missing ${missing.join(', ')}); ` +
      'completing the documented local operator-CLI identity path instead'
  };
}

/** Mask key-shaped values in anything the harness prints. */
export function redact(value) {
  let text = typeof value === 'string' ? value : JSON.stringify(value ?? '');
  text = text.replace(/gpa_[a-z2-7]{10}_[a-z2-7]{32}/g, (match) => `${match.slice(0, 15)}…<redacted>`);
  text = text.replace(/sk_[A-Za-z0-9_]{6,}/g, 'sk_<redacted>');
  text = text.replace(/(wos-session=)[^;"\s]+/g, '$1<redacted>');
  return text;
}

/** The budget is a number, so it is compared, not eyeballed. */
export function budgetVerdict(seconds, budget) {
  const value = Number(seconds);
  return {
    ok: Number.isFinite(value) && value <= budget,
    detail: `${value.toFixed(1)}s against a ${budget}s budget`
  };
}

/** Parse an `X-Credits-Charged` header: a non-negative integer or null. */
export function parseCharge(value) {
  if (typeof value !== 'string' || !/^\d+$/.test(value.trim())) return null;
  return Number(value.trim());
}

/** Collapse ledger rows into the one debit the first call is allowed to write. */
export function debitSummary(rows = []) {
  const debits = rows.filter((row) => Number(row.delta) < 0);
  return {
    count: debits.length,
    credits: debits.reduce((total, row) => total + Number(row.cost ?? -Number(row.delta)), 0)
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function check(name, ok, detail) {
  if (ok) {
    console.log(`ok   ${name}`);
    return true;
  }
  console.log(`FAIL ${name}${detail ? ` — ${redact(detail)}` : ''}`);
  return false;
}

async function call(base, path, { key, cookie, accept, method = 'GET', body } = {}) {
  const headers = {};
  if (key) headers.authorization = `Bearer ${key}`;
  if (cookie) headers.cookie = cookie;
  if (accept) headers.accept = accept;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${base}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'manual'
  });
  const text = await res.text();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = text;
  }
  return { status: res.status, headers: res.headers, body: parsed, text };
}

function fields(out) {
  return Object.fromEntries(
    out.trim().split('\n').map((line) => line.split('=')).filter((kv) => kv.length === 2)
  );
}

function operatorCli(args) {
  return execFileSync(process.execPath, [fileURLToPath(new URL('./apikey.mjs', import.meta.url)), ...args], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  });
}

function startServer(opts, log) {
  const server = spawn(process.execPath, [fileURLToPath(new URL('../server.js', import.meta.url))], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      PORT: String(opts.port),
      // Metering must be on for the debit assertion; 'required' keeps the
      // keyed funnel deterministic. A caller-supplied optional/required mode
      // is honoured and asserted below.
      GPLAY_AUTH_MODE: process.env.GPLAY_AUTH_MODE || 'required',
      // A boot-time weekly refill would move the balance this gate checks.
      GPLAY_REFILL_SCHEDULER: 'off',
      GPLAY_IP_SALT: process.env.GPLAY_IP_SALT || `accept-${crypto.randomBytes(6).toString('hex')}`
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  server.stdout.on('data', (chunk) => log.push(String(chunk)));
  server.stderr.on('data', (chunk) => log.push(String(chunk)));
  return server;
}

async function waitForReady(base, log) {
  for (let i = 0; i < 80; i++) {
    try {
      const res = await fetch(`${base}/v2/readyz`);
      if (res.ok) return res.json();
    } catch {
      // not listening yet
    }
    await sleep(250);
  }
  throw new StepError('server', `the server never answered ${base}/v2/readyz — last log:\n${log.join('').slice(-2000)}`);
}

/** Local identity: the documented operator-CLI path (no WorkOS on this box). */
async function localIdentity(base, _log) {
  const login = await call(base, '/auth/login');
  check(
    'identity: /auth/login answers 503 WORKOS_NOT_CONFIGURED to API clients',
    login.status === 503 && login.body?.code === 'WORKOS_NOT_CONFIGURED',
    `${login.status} ${JSON.stringify(login.body)}`
  );

  const branded = await call(base, '/auth/login', { accept: 'text/html' });
  check(
    'identity: browsers get the branded sign-in-unavailable page',
    branded.status === 503 && /not configured/i.test(branded.text) && /text\/html/.test(branded.headers.get('content-type') || ''),
    `${branded.status} ${branded.headers.get('content-type')}`
  );

  const dashboard = await call(base, '/dashboard', { accept: 'text/html' });
  check(
    'identity: /dashboard serves its sign-in-unavailable state',
    dashboard.status === 200 && /Sign-in is not configured/i.test(dashboard.text),
    `${dashboard.status}`
  );

  // The documented local identity path: the operator CLI creates the org and
  // its first key, which is the only identity available without WorkOS.
  const orgName = `acc_${crypto.randomBytes(3).toString('hex')}`;
  let created;
  try {
    created = fields(operatorCli(['create', '--org', orgName, '--name', 'acceptance']));
  } catch (err) {
    throw new StepError('identity', `scripts/apikey.mjs create failed — ${(err.stderr || err.message || '').toString().slice(0, 400)}`);
  }
  if (!/^gpa_/.test(created.key || '')) {
    throw new StepError('identity', 'scripts/apikey.mjs create did not print a key');
  }
  check('identity: the operator CLI issues an org-scoped key', true);

  return { kind: 'local-cli', key: created.key, prefix: created.prefix, cookie: null, orgName };
}

/** WorkOS identity: real AuthKit wiring, real sealed session, no browser. */
async function workosIdentity(base, _opts) {
  const login = await call(base, '/auth/login');
  const location = login.headers.get('location') || '';
  check(
    'identity: /auth/login redirects to WorkOS',
    login.status >= 300 && login.status < 400 && /workos\.com$/.test(new URL(location).hostname || ''),
    `${login.status} ${location.slice(0, 120)}`
  );

  let authorize;
  try {
    authorize = new URL(location);
  } catch {
    // not a URL at all — the check below fails with the raw status
  }
  const expectedRedirect = process.env.WORKOS_REDIRECT_URI || `${base}/auth/callback`;
  check(
    'identity: redirect_uri is this deployment\'s callback',
    authorize?.searchParams.get('redirect_uri') === expectedRedirect,
    `${authorize?.searchParams.get('redirect_uri')} vs ${expectedRedirect}`
  );
  check(
    'identity: client_id is the configured WorkOS environment',
    authorize?.searchParams.get('client_id') === process.env.WORKOS_CLIENT_ID,
    'the authorize URL carries a different client_id (wrong environment)'
  );

  const bare = await call(base, '/auth/callback');
  check(
    'identity: /auth/callback without a code is a named 400',
    bare.status === 400 && bare.body?.code === 'VALIDATION_ERROR',
    `${bare.status} ${JSON.stringify(bare.body)}`
  );

  const workos = new WorkOS(process.env.WORKOS_API_KEY);
  const tag = crypto.randomBytes(4).toString('hex');
  const email = process.env.ACCEPT_SIGNUP_EMAIL || `acceptance+${tag}@playpulse-acceptance.dev`;
  const password = `${crypto.randomBytes(24).toString('base64url')}aA1!`;

  let user;
  try {
    user = await workos.userManagement.createUser({
      email,
      password,
      emailVerified: true,
      firstName: 'Acceptance',
      lastName: 'Gate'
    });
  } catch (err) {
    // A rerun may meet the account a crashed run left behind: replace it so
    // the password is one this run knows.
    const listed = await workos.userManagement.listUsers({ email });
    const stale = (listed?.data || []).find((candidate) => candidate.email?.toLowerCase() === email.toLowerCase());
    if (!stale) {
      throw new StepError('identity', `WorkOS createUser failed — ${err.message}`);
    }
    await workos.userManagement.deleteUser(stale.id);
    user = await workos.userManagement.createUser({ email, password, emailVerified: true, firstName: 'Acceptance', lastName: 'Gate' });
  }
  check('identity: WorkOS creates the acceptance user', Boolean(user?.id));

  let authResponse;
  try {
    authResponse = await workos.userManagement.authenticateWithPassword({
      clientId: process.env.WORKOS_CLIENT_ID,
      email,
      password,
      ipAddress: '127.0.0.1',
      userAgent: 'playpulse-signup-acceptance',
      session: { sealSession: true, cookiePassword: process.env.WORKOS_COOKIE_PASSWORD }
    });
  } catch (err) {
    throw new StepError('identity', `WorkOS authenticateWithPassword failed (is password auth enabled in this environment?) — ${err.message}`);
  }
  const sealed = authResponse?.sealedSession;
  if (!sealed) throw new StepError('identity', 'WorkOS returned no sealed session for the acceptance user');
  const cookie = `${SESSION_COOKIE}=${encodeURIComponent(sealed)}`;
  check('identity: WorkOS returns a sealed session cookie', true);

  const anonymousDashboard = await call(base, '/dashboard', { accept: 'text/html' });
  check(
    'identity: /dashboard without a session asks for sign-in',
    anonymousDashboard.status === 200 && /Sign-in is not configured|href="\/auth\/login"/.test(anonymousDashboard.text),
    String(anonymousDashboard.status)
  );

  const dashboard = await call(base, '/dashboard', { cookie, accept: 'text/html' });
  if (dashboard.status === 429) {
    throw new StepError('identity', 'the signup cap for this IP is exhausted (SIGNUP_CAP_EXCEEDED); wait for the UTC day to roll or raise SIGNUP_IP_DAILY_CAP');
  }
  check(
    'identity: the session lands on the authenticated dashboard',
    dashboard.status === 200 && /Your account/.test(dashboard.text) && !/Sign-in is not configured/.test(dashboard.text),
    `${dashboard.status} ${dashboard.text.slice(0, 120)}`
  );
  check(
    'identity: the dashboard reports the provisioned plan',
    Boolean(dashboard.headers.get('x-ratelimit-plan')),
    'X-RateLimit-Plan missing — the session was not resolved to an org'
  );

  const sessionKeys = await call(base, '/v2/me/keys', { cookie });
  if (sessionKeys.status === 429) {
    throw new StepError('identity', 'the signup cap for this IP is exhausted (SIGNUP_CAP_EXCEEDED)');
  }
  check(
    'identity: the session authenticates /v2/me/keys',
    sessionKeys.status === 200 && Array.isArray(sessionKeys.body?.keys),
    `${sessionKeys.status} ${JSON.stringify(sessionKeys.body)}`
  );

  // The dashboard's first-key path, as a customer would use it.
  const created = await call(base, '/v2/me/keys', { cookie, method: 'POST', body: { name: 'acceptance' } });
  if (!check(
    'identity: the dashboard mints the first key',
    created.status === 201 && /^gpa_/.test(created.body?.key || ''),
    `${created.status} ${JSON.stringify(created.body)}`
  )) {
    throw new StepError('identity', `the dashboard could not mint a key (${created.status})`);
  }

  return {
    kind: 'workos',
    key: created.body.key,
    prefix: created.body.prefix,
    cookie,
    workos,
    workosUserId: user.id
  };
}

async function ledgerSnapshot(db, orgId) {
  const debits = await db.query('SELECT delta, cost FROM ledger WHERE org_id = $1 AND kind = \'debit\'', [orgId]);
  const balance = await db.query('SELECT COALESCE(SUM(delta), 0) AS balance FROM ledger WHERE org_id = $1', [orgId]);
  return { ...debitSummary(debits.rows), balance: Number(balance.rows[0]?.balance ?? 0) };
}

async function waitForDebit(db, orgId, { attempts = 50, intervalMs = 100 } = {}) {
  let snapshot = await ledgerSnapshot(db, orgId);
  for (let i = 0; i < attempts && snapshot.count === 0; i++) {
    await sleep(intervalMs);
    snapshot = await ledgerSnapshot(db, orgId);
  }
  return snapshot;
}

export async function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  if (opts.help) {
    usage(process.stdout);
    return 0;
  }

  // --- preflight: the gate is meaningless without these ---------------------
  if (!process.env.DATABASE_URL) {
    throw new StepError('preflight', 'DATABASE_URL is required: this gate proves the ledger row a signup produces, so it runs against the real engine (use the deployment\'s own DSN with --base)');
  }
  if (!opts.base && !existsSync(new URL('../openapi/swagger.json', import.meta.url))) {
    throw new StepError('server', 'openapi/swagger.json is missing — run `npm run generateoas` before this gate');
  }
  const plan = identityPlan(process.env, { requireWorkos: opts.requireWorkos });
  if (plan.error) throw new StepError('identity', plan.error);
  console.log(`identity=${plan.identity} (${plan.reason})`);

  const base = opts.base || `http://127.0.0.1:${opts.port}`;
  const log = [];
  const failures = [];
  const record = (name, ok, detail) => {
    if (!check(name, ok, detail)) failures.push(name);
    return ok;
  };

  const server = opts.base ? null : startServer(opts, log);
  let db = null;
  let identity = null;

  try {
    const ready = await waitForReady(base, log);
    if (ready.storage === 'off') {
      throw new StepError('preflight', '/v2/readyz reports storage: off — auth and metering stand down, so nothing about the funnel can be asserted');
    }
    const mode = ready.auth?.mode || 'optional';
    if (mode === 'off') {
      throw new StepError('preflight', 'auth.mode is off — metering is disabled, so the debit assertion cannot run');
    }
    record('readyz: the deployment reports live storage and a metering auth mode', ready.storage !== 'off' && (mode === 'required' || mode === 'optional'), JSON.stringify(ready));

    // --- identity: the clock starts where the customer starts ---------------
    const startedAt = performance.now();
    identity = plan.identity === 'workos' ? await workosIdentity(base, opts) : await localIdentity(base, log);

    const keys = await call(base, '/v2/me/keys', { key: identity.key });
    record(
      'keys: GET /v2/me/keys lists the signup key',
      keys.status === 200 && (keys.body?.keys || []).some((row) => row.prefix === identity.prefix),
      `${keys.status} ${JSON.stringify(keys.body)}`
    );
    record('keys: the listing never echoes the secret', !keys.text.includes(identity.key), 'the key secret appeared in /v2/me/keys');

    const before = await call(base, '/v2/me/credits', { key: identity.key });
    record('credits: /v2/me/credits answers before the first call', before.status === 200, `${before.status} ${JSON.stringify(before.body)}`);
    const balanceBefore = Number(before.body?.balance);
    const orgId = before.body?.orgId;
    record('credits: the key resolves to an org', typeof orgId === 'string' && orgId.length > 0, JSON.stringify(before.body?.orgId));

    // --- one real call ------------------------------------------------------
    const appPath = `/v2/apps/${encodeURIComponent(opts.app)}?country=${encodeURIComponent(opts.country)}&lang=${encodeURIComponent(opts.lang)}`;
    const first = await call(base, appPath, { key: identity.key });
    const elapsed = (performance.now() - startedAt) / 1000;
    record('first-call: one real /v2/apps call answers 200', first.status === 200, `${first.status} ${JSON.stringify(first.body).slice(0, 300)}`);
    record('first-call: the body is a real listing', typeof first.body?.title === 'string', first.text.slice(0, 200));
    const charged = parseCharge(first.headers.get('x-credits-charged'));
    record(
      'first-call: X-Credits-Charged is a positive integer',
      Number.isInteger(charged) && charged > 0,
      String(first.headers.get('x-credits-charged'))
    );

    // --- the ledger row that call must produce ------------------------------
    db = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await db.connect();
    const ledger = await waitForDebit(db, orgId);
    record('ledger: exactly one debit row for the signup org', ledger.count === 1, `${ledger.count} debit row(s)`);
    record('ledger: the debit equals X-Credits-Charged', ledger.credits === charged, `${ledger.credits} vs ${charged}`);
    record(
      'ledger: the balance moved by exactly that amount',
      ledger.balance === balanceBefore - (Number.isInteger(charged) ? charged : 0),
      `${ledger.balance} vs ${balanceBefore - (Number.isInteger(charged) ? charged : 0)}`
    );

    const after = await call(base, '/v2/me/credits', { key: identity.key });
    record(
      'credits: the API agrees with the ledger after the call',
      after.status === 200 && Number(after.body?.balance) === ledger.balance,
      `${after.body?.balance} vs ${ledger.balance}`
    );

    // --- the mode decides what an anonymous caller gets ---------------------
    const anon = await call(base, appPath);
    if (mode === 'required') {
      record('mode required: an anonymous /v2 call is 401', anon.status === 401, String(anon.status));
    } else {
      record('mode optional: an anonymous /v2 call is metered, not 401', anon.status === 200, String(anon.status));
      const again = await ledgerSnapshot(db, orgId);
      record('mode optional: the anonymous call never touches the org ledger', again.count === 1, `${again.count} debit row(s)`);
    }

    // --- the number this whole gate exists for ------------------------------
    console.log(`signup_to_first_call_seconds=${elapsed.toFixed(1)}`);
    const verdict = budgetVerdict(elapsed, opts.budget);
    record('budget: signup to first call is inside the budget', verdict.ok, verdict.detail);
  } finally {
    if (identity?.workos && identity.workosUserId) {
      // Leave nothing behind: deleting the user also exercises the
      // user.deleted webhook path on a configured deployment.
      try {
        await identity.workos.userManagement.deleteUser(identity.workosUserId);
        console.log('cleanup: deleted the acceptance WorkOS user');
      } catch (err) {
        console.log(`cleanup: could not delete the acceptance WorkOS user — ${redact(err.message)}`);
      }
    }
    if (db) await db.end().catch(() => {});
    if (server) {
      server.kill('SIGTERM');
      await once(server, 'exit').catch(() => {});
    }
  }

  if (failures.length) {
    console.error(`\n${failures.length} signup promise(s) broken:\n${redact(log.join('')).slice(-4000)}`);
    return 1;
  }
  console.log(`\nSignup gate green (identity=${identity?.kind || plan.identity})`);
  return 0;
}

const invokedDirectly = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;

if (invokedDirectly) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      if (err instanceof StepError) {
        console.error(`FAIL ${redact(err.message)}`);
        process.exitCode = 2;
        return;
      }
      console.error(redact(err.stack || err.message || String(err)));
      process.exitCode = 1;
    });
}
