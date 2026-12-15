'use strict';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { COMMANDS } from '../../cli/src/registry.js';

const readDoc = (name) => readFileSync(new URL('../../docs/' + name, import.meta.url), 'utf8');

const normalize = (value) => value.replace(/\s+/g, ' ').trim();

// Strip tags and decode the few entities used in docs prose so assertions stay
// whitespace/HTML tolerant without pulling in an HTML-parser dependency.
const asText = (html) => normalize(html
  .replace(/<[^>]*>/g, ' ')
  .replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>')
  .replace(/&amp;/g, '&'));

test('#285 every top-level docs page carries the "Pulse of apps" header and footer brand', () => {
  const pages = readdirSync(new URL('../../docs', import.meta.url))
    .filter((name) => name.endsWith('.html'))
    .sort();
  assert.equal(pages.length, 20, 'expected all 20 top-level docs pages');

  for (const name of pages) {
    const html = readDoc(name);
    const brandSubs = [...html.matchAll(/<span class="brand-sub">([^<]*)<\/span>/g)].map((m) => m[1]);
    assert.ok(brandSubs.length > 0, `${name} must have a header brand-sub`);
    for (const sub of brandSubs) {
      assert.match(sub, /Pulse of apps/, `${name} brand-sub must say "Pulse of apps"`);
    }

    const header = html.match(/<header\b[\s\S]*?<\/header>/i);
    assert.ok(header, `${name} must have a header`);
    assert.doesNotMatch(header[0], /Google Play\s+sentiment\s+API/, `${name} header must not carry the legacy sentiment subtitle`);

    const footer = html.match(/<footer\b[\s\S]*?<\/footer>/i);
    assert.ok(footer, `${name} must have a footer`);
    assert.ok(footer[0].includes('<p>PlayPulse &mdash; Pulse of apps. Google Play reviews, ratings, listings and change history as an API.</p>'),
      `${name} footer must carry the PlayPulse tagline`);
    assert.doesNotMatch(footer[0], /Google Play\s+sentiment\s+API/, `${name} footer must not carry the legacy sentiment subtitle`);
  }
});

test('#225 roadmap marks ETag conditional requests shipped on the implementation date', () => {
  const roadmap = readDoc('roadmap.html');
  const items = [...roadmap.matchAll(/<li\b[^>]*>[\s\S]*?<\/li>/gi)].map((m) => m[0]);
  const etagItems = items.filter((item) => /ETag/i.test(item));
  assert.equal(etagItems.length, 1, 'roadmap must have exactly one ETag item (no stale duplicate)');

  const item = etagItems[0];
  assert.match(asText(item), /shipped/i, 'ETag item must carry a shipped marker');
  assert.match(item, /<time\b[^>]*\bdatetime=["']2026-12-10["'][^>]*>\s*2026-12-10\s*<\/time>/i,
    'ETag item must be dated 2026-12-10 (the #218 implementation date)');
});

const etagSection = (html) => {
  const match = html.match(/<h2[^>]*>\s*Conditional requests \(ETag\)\s*<\/h2>([\s\S]*?)(?=<h2\b|$)/i);
  assert.ok(match, 'endpoints.html must have a "Conditional requests (ETag)" section');
  return match[1];
};

test('#225 API docs specify the strong body-hash ETag and conditional 304 contract', () => {
  const text = asText(etagSection(readDoc('endpoints.html')));

  assert.match(text, /strong\s+body-hash\s+ETag/i);
  assert.match(text, /quoted\s+64-character\s+lowercase\s+SHA-256\s+hex\s+digest/i);
  assert.match(text, /exact\s+serialized\s+response-body\s+bytes/i);
  assert.match(text, /If-None-Match/);
  assert.match(text, /304\s+Not\s+Modified/i);
  assert.match(text, /empty\s+body/i);
  assert.match(text, /stale\s+or\s+non-matching/i);
  assert.match(text, /normal\s+200\s+response/i);
});

test('#225 API docs scope validators and exempt streaming export', () => {
  const text = asText(etagSection(readDoc('endpoints.html')));

  // Only buffered GET/HEAD reads are conditional; POST and errors keep their semantics.
  assert.match(text, /\bGET\b/);
  assert.match(text, /\bHEAD\b/);
  assert.match(text, /POST\s+responses\s+are\s+unaffected/i);
  assert.match(text, /Error\s+responses\s+keep\s+their\s+status/i);

  // Freshness rules: weak/list/wildcard matching, case-sensitive digest, no-cache.
  assert.match(text, /comma-separated/i);
  assert.match(text, /\bweak\b/i);
  assert.match(text, /\bwildcard\b/i);
  assert.match(text, /\*/);
  assert.match(text, /case-sensitive/i);
  assert.match(text, /Cache-Control:\s*no-cache/i);

  // A 304 retains cache metadata.
  assert.match(text, /ETag\s+and\s+any\s+existing\s+cache\s+metadata\s+are\s+retained/i);

  // The streaming export bypasses the buffered-body wrapper.
  assert.match(text, /\/v2\/apps\/:appId\/reviews\/export/);
  assert.match(text, /streams\s+NDJSON\/CSV/i);
  assert.match(text, /\bexempt\b/i);
});

// ─── #155: secrets inventory + rotation runbook ──────────────────────────────

const secretsSection = (html) => {
  const match = html.match(/<h2[^>]*id="secrets"[^>]*>[\s\S]*?(?=<h2\b|$)/i);
  assert.ok(match, 'deployment.html must have a "Secrets inventory & rotation" section (#155)');
  return match[0];
};

test('#155 secrets inventory names every deployment secret and how it rotates', () => {
  const text = asText(secretsSection(readDoc('deployment.html')));

  for (const secret of [
    'DATABASE_URL', 'GPLAY_ADMIN_TOKEN', 'GPLAY_IP_SALT',
    'WORKOS_API_KEY', 'WORKOS_CLIENT_ID', 'WORKOS_COOKIE_PASSWORD',
    'WORKOS_WEBHOOK_SECRET', 'XLM_ADDRESS'
  ]) {
    assert.ok(text.includes(secret), `secrets inventory must list ${secret}`);
  }
  // Secrets live in Fly secrets, never the repo; .env.sample is placeholders only.
  assert.match(text, /flyctl secrets/i);
  assert.match(text, /never in the repository/i);
  assert.match(text, /flyctl secrets set/);
  // Blast radius is part of the contract, not an afterthought.
  assert.match(text, /What breaks during rotation/i);
});

test('#155 .env.sample carries placeholders only for secret-named keys', () => {
  const sample = readFileSync(new URL('../../.env.sample', import.meta.url), 'utf8');
  const secretKey = /(TOKEN|SALT|PASSWORD|SECRET|API_KEY|DATABASE_URL|XLM_ADDRESS)/;
  let seen = 0;
  for (const line of sample.split('\n')) {
    const match = line.match(/^(?:export\s+)?([A-Z_0-9]+)=(.*)$/);
    if (!match || !secretKey.test(match[1])) continue;
    seen += 1;
    const value = match[2].trim().replace(/^["']|["']$/g, '');
    const placeholder = value === '' || value === 'change-me' || value.includes('user:password');
    assert.ok(placeholder, `.env.sample must not embed a real value for ${match[1]}: ${value}`);
  }
  assert.ok(seen >= 6, 'expected the sample to declare the secret keys as placeholders');
});

// ─── #293: pinned auth/storage per Fly app + secrets runbook ────────────────

const readRepoFile = (name) => readFileSync(new URL('../../' + name, import.meta.url), 'utf8');
const tomlPin = (text, key, value) => new RegExp(`^\\s*${key}\\s*=\\s*"${value}"\\s*$`, 'm').test(text);

test('#293 every Fly config pins non-secret storage and auth mode', () => {
  for (const file of ['fly.production.toml', 'fly.staging.toml']) {
    const toml = readRepoFile(file);
    assert.ok(tomlPin(toml, 'GPLAY_STORE', 'postgres'), `${file} must pin GPLAY_STORE = "postgres"`);
    assert.ok(tomlPin(toml, 'GPLAY_AUTH_MODE', 'required'), `${file} must pin GPLAY_AUTH_MODE = "required"`);
  }

  // The v2 verification instance keeps the anonymous trial (rate limit disabled).
  const v2 = readRepoFile('fly.v2dev.toml');
  assert.ok(tomlPin(v2, 'GPLAY_STORE', 'postgres'), 'fly.v2dev.toml must pin GPLAY_STORE = "postgres"');
  assert.ok(tomlPin(v2, 'GPLAY_AUTH_MODE', 'optional'), 'fly.v2dev.toml must pin GPLAY_AUTH_MODE = "optional"');

  // Bare fly.toml (manual dev deploy to gplayapidev) stays consistent with staging.
  const dev = readRepoFile('fly.toml');
  assert.ok(tomlPin(dev, 'GPLAY_STORE', 'postgres'), 'fly.toml must pin GPLAY_STORE = "postgres"');
  assert.ok(tomlPin(dev, 'GPLAY_AUTH_MODE', 'required'), 'fly.toml must pin GPLAY_AUTH_MODE = "required"');
});

test('#293 .env.sample declares the admin token placeholder', () => {
  const sample = readRepoFile('.env.sample');
  assert.match(sample, /^export\s+GPLAY_ADMIN_TOKEN=\s*$/m, '.env.sample must declare GPLAY_ADMIN_TOKEN as an empty placeholder');
});

test('#293 deployment docs carry per-app secrets recipes and live verification checklist', () => {
  const html = readDoc('deployment.html');
  const section = html.match(/<h3[^>]*id="per-app-auth"[^>]*>[\s\S]*?(?=<h3[^>]*id="egress-pool")/i);
  assert.ok(section, 'deployment.html must have a Per-app auth configuration section');
  const text = asText(section[0]);

  for (const app of ['googleplayapi', 'gplayapidev', 'gplayapiv2']) {
    assert.ok(text.includes(app), `per-app auth section must cover ${app}`);
  }
  assert.match(text, /flyctl secrets set -a googleplayapi/);
  assert.match(text, /flyctl secrets list/);
  assert.match(text, /\/v2\/readyz/);
  assert.match(text, /\b401\b/);
  assert.match(text, /\brequired\b/);
  assert.match(text, /\boptional\b/);
  for (const secret of [
    'DATABASE_URL', 'GPLAY_IP_SALT', 'WORKOS_API_KEY', 'WORKOS_CLIENT_ID',
    'WORKOS_COOKIE_PASSWORD', 'WORKOS_WEBHOOK_SECRET', 'GPLAY_ADMIN_TOKEN', 'XLM_ADDRESS'
  ]) {
    assert.ok(text.includes(secret), `per-app auth section must list secret ${secret}`);
  }
  assert.match(text, /operator-only/i, 'live verification must be marked operator-only until executed');
  assert.match(text, /auth\/login/, 'checklist must verify the WorkOS login redirect');
  assert.match(text, /\/v2\/admin\/health/, 'checklist must verify the admin gate');
});

// ─── #259: log retention decision + triage runbook ───────────────────────────

test('#259 deployment docs record the log sink, retention and triage queries', () => {
  const html = readDoc('deployment.html');
  const match = html.match(/<h2[^>]*id="logs"[^>]*>[\s\S]*?(?=<h2\b|$)/i);
  assert.ok(match, 'deployment.html must have a Logs retention & triage section (#259)');
  const text = asText(match[0]);

  // Decision: sink, retention floor and cost basis are recorded.
  assert.match(text, /Axiom/i);
  assert.match(text, /30 days/);
  assert.match(text, /\$0\/month at current volume/);
  // Drain is reproducible from the runbook; credentials stay in Fly secrets.
  assert.match(text, /fly-log-shipper/);
  assert.match(text, /AXIOM_TOKEN/);
  assert.match(text, /Fly secrets/);
  // Triage: correlate by requestId, then org/key/status/upstreamMs.
  for (const field of ['requestId', 'orgId', 'keyId', 'statusCode', 'upstreamMs']) {
    assert.ok(text.includes(field), `triage runbook must query by ${field}`);
  }
  // Redaction is pinned to the logger config + test, and the live synthetic-504
  // check is explicitly operator-only (not silently skipped).
  assert.match(text, /REDACT_PATHS/);
  assert.match(text, /operator-only/i);
});

// ─── #260: TECHNICAL_DEBT.md is a live index, not prose archaeology ──────────

test('#260 TECHNICAL_DEBT.md indexes open debt by live issue and stays grep-clean', () => {
  const debt = readFileSync(new URL('../../TECHNICAL_DEBT.md', import.meta.url), 'utf8');

  // Open rows must point at live issues (the four created for this rewrite).
  for (const n of [263, 264, 265, 266]) {
    assert.ok(debt.includes(`/issues/${n}`), `open debt table must link issue #${n}`);
  }
  // Closed rows keep their evidence instead of becoming stale claims.
  assert.match(debt, /## Closed/);
  assert.match(debt, /Last reconciled:\*\* 2026-12-15/);
  // Removed stack names must not creep back as live references.
  assert.doesNotMatch(debt, /newman/i);
  assert.doesNotMatch(debt, /prometheus/i);
  // The runtime console.* claim is checked against the tree, not asserted.
  assert.match(debt, /console\.\*/);
});

// ─── #287: plans-first pricing page with details tucked below ────────────────

test('#287 pricing page leads with plans and CTA, details below the fold', () => {
  const html = readDoc('pricing.html');
  const firstDetails = html.indexOf('<details');
  assert.ok(firstDetails > 0, 'pricing.html must use <details> for secondary detail');
  const firstScreen = html.slice(0, firstDetails);
  const firstText = asText(firstScreen);

  // Three plans with numbers from lib/plans.js (Free 5k/10/2, Pro 50k/60/10, Scale 500k/300/50).
  for (const plan of ['Free', 'Pro', 'Scale']) {
    assert.match(firstText, new RegExp(`\\b${plan}\\b`), `first screen must name the ${plan} plan`);
  }
  for (const number of ['5,000', '50,000', '500,000']) {
    assert.ok(firstText.includes(number), `first screen must show weekly credits ${number}`);
  }
  assert.match(firstText, /Sign up free/);
  assert.match(firstScreen, /href="\/auth\/login"/, 'primary CTA must link to /auth/login');
  assert.match(firstScreen, /href="\/docs\/billing\.html"/, 'secondary CTA must link to billing docs');

  // Stale caveat/banner removed from first screen and the page as a whole.
  assert.doesNotMatch(firstText, /updates soon|being revised/i);
  assert.doesNotMatch(html, /Credit pricing updates soon/i);
  assert.doesNotMatch(html, /being revised/i);
  assert.doesNotMatch(html, /<meta name="description"[^>]*updates soon/i);

  // Plan availability is honest: no implied self-serve Pro/Scale checkout.
  assert.match(asText(firstScreen), /arranged with the operator/i);
  assert.match(asText(firstScreen), /self-serve/i);
});

test('#287 pricing page keeps cost, GraphQL, billing and beta-rate detail below', () => {
  const html = readDoc('pricing.html');
  const details = [...html.matchAll(/<details\b[\s\S]*?<\/details>/gi)].map((m) => m[0]);
  assert.ok(details.length >= 2, 'pricing details must exist for credit costs and billing');
  const detailsText = asText(details.join('\n'));

  assert.match(detailsText, /Credit costs by endpoint/i);
  assert.match(detailsText, /How billing behaves/i);
  assert.match(detailsText, /402 Payment Required/);
  assert.match(detailsText, /GraphQL query/i);
  assert.match(detailsText, /max\(2, expensive root fields\)/i);
  assert.match(detailsText, /max 20 per query/i);
  assert.match(detailsText, /X-Credits-Charged/);
  assert.match(detailsText, /100 credits\/day per IP/i);
  assert.match(detailsText, /Stripe is\s+not yet available/i);

  // Beta/placeholder XLM rate is clearly labeled, never a settled price.
  const text = asText(html);
  assert.match(text, /beta placeholder rate/i);
  assert.match(text, /2 XLM per 1,000 credits/i);
  assert.match(text, /subject to change before general availability/i);
  assert.match(text, /not a settled production price/i);
  assert.doesNotMatch(text, /(?:is|at)\s+(?:a\s+)?settled\s+production\s+price/i);
});

test('#287 landing, business and llms mirror honest beta pricing copy', () => {
  const landing = asText(readDoc('landing.html'));
  const business = asText(readDoc('business.html'));
  const llms = readFileSync(new URL('../../docs/llms.txt', import.meta.url), 'utf8');

  const rawLanding = readDoc('landing.html');
  const rawBusiness = readDoc('business.html');
  for (const [name, text, raw] of [
    ['landing.html', landing, rawLanding],
    ['business.html', business, rawBusiness],
    ['llms.txt', llms, llms]
  ]) {
    assert.doesNotMatch(text, /Credit pricing is being revised/i, `${name} must drop the stale caveat`);
    assert.doesNotMatch(text, /Credit pricing updates soon/i, `${name} must drop the stale banner`);
    assert.match(text, /2 XLM per 1,000 credits/i, `${name} must state the beta placeholder rate`);
    assert.match(text, /beta|placeholder/i, `${name} must label the XLM rate as beta/placeholder`);
    assert.match(raw, /\/docs\/pricing\.html/, `${name} must link to /docs/pricing.html`);
  }
  assert.match(landing, /arranged with the operator/i);
  assert.match(business, /arranged with the operator/i);
});

// ─── #292: customer docs truth-up (/v2/me surface, weekly spend, CLI, split) ──

test('#292 endpoints docs cover every /v2/me/* route and describe ISO-week spend', () => {
  const source = readRepoFile('api/lib/routes/me.js');
  const routes = [...source.matchAll(/router\.(get|post|delete|put|patch)\(\s*['"]([^'"]+)['"]/g)]
    .map((m) => ({ method: m[1].toUpperCase(), path: m[2] }))
    .filter((route) => route.path.startsWith('/me/'));
  assert.equal(routes.length, 8, 'expected the full /v2/me/* route surface (8 routes)');

  const html = readDoc('endpoints.html');
  const sectionMatch = html.match(/<h2[^>]*>\s*Self-service[\s\S]*?<\/table>/i);
  assert.ok(sectionMatch, 'endpoints.html must have a Self-service section table');
  const section = sectionMatch[0];
  const rows = [...section.matchAll(/<tr\b[\s\S]*?<\/tr>/gi)].map((m) => m[0]);

  for (const { method, path } of routes) {
    const colon = `/v2${path}`;
    const braced = colon.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
    const row = rows.find((r) => r.includes(`<td>${method}</td>`) &&
      (r.includes(colon) || r.includes(braced)));
    assert.ok(row, `endpoints.html must document ${method} ${colon} (or braced params)`);
  }

  // Spend is the current Monday-start ISO week (UTC), not a calendar month.
  const sectionText = asText(section);
  assert.doesNotMatch(html, /calendar month/i, 'endpoints.html must not claim calendar-month spend');
  assert.match(sectionText, /ISO week/i);
  assert.match(sectionText, /Monday-start ISO week \(UTC\)/i);
  assert.match(sectionText, /0 credits|free/i);
  assert.match(sectionText, /dashboard session/i);
});

test('#292 auth docs operator CLI table carries required flags and /me key lifecycle', () => {
  const html = readDoc('auth.html');
  const text = asText(html);
  for (const flag of ['list --org', 'revoke --prefix', 'rotate --prefix', 'create --org', 'grant --org', '--credits']) {
    assert.ok(text.includes(flag), `auth.html CLI table must document "${flag}"`);
  }
  for (const route of [
    'POST /v2/me/keys',
    'DELETE /v2/me/keys/:prefix',
    'POST /v2/me/keys/:prefix/rotate',
    'POST /v2/me/topup',
    'GET /v2/me/invoices'
  ]) {
    assert.ok(html.includes(route), `auth.html must document ${route}`);
  }
});

test('#292 billing page is customer-first and operator content moved to deployment', () => {
  const billingRaw = readDoc('billing.html');
  const billing = asText(billingRaw);
  for (const heading of [
    'Buying credits',
    'When the credits land',
    'What is deliberately not handled',
    'Checking what you bought'
  ]) {
    assert.ok(billing.includes(heading), `billing.html must keep customer section "${heading}"`);
  }
  assert.match(billing, /POST \/v2\/me\/topup|POST https:\/\/gplayapiv2\.fly\.dev\/v2\/me\/topup|\/v2\/me\/topup/);
  assert.match(billing, /text memo \(memo type 1\)/i);
  assert.ok(billingRaw.includes('/docs/deployment.html#xlm-topups'),
    'billing.html must link operators to deployment.html#xlm-topups');

  // Payment instructions are reachable in the first screenful, before any
  // discussion of delivery/no-handling/operator pointers.
  const firstScreenEnd = billingRaw.indexOf('<h2>When the credits land</h2>');
  assert.ok(firstScreenEnd > 0, 'billing.html must keep the "When the credits land" section');
  const firstScreenRaw = billingRaw.slice(0, firstScreenEnd);
  assert.match(firstScreenRaw, /<h2>Buying credits<\/h2>/, 'first screenful must include Buying credits');
  assert.match(firstScreenRaw, /\/v2\/me\/topup/, 'first screenful must include the top-up request');
  assert.match(asText(firstScreenRaw), /text memo \(memo type 1\)/i);

  // Operator runbook is gone from the customer page.
  assert.doesNotMatch(billingRaw, /Operating the rail/i, 'billing.html must not embed the operator runbook');
  for (const needle of [
    'Freighter', 'Lobstr', 'we custody', 'recovery phrase',
    'flyctl secrets set -a gplayapiv2', 'xlm_watch_failure', 'xlm_payment_attention'
  ]) {
    assert.ok(!billingRaw.includes(needle), `billing.html must not carry operator content: ${needle}`);
  }

  const deploymentRaw = readDoc('deployment.html');
  assert.match(deploymentRaw, /<h2[^>]*id="xlm-topups"[^>]*>[\s\S]*?XLM top-up rail operations/i,
    'deployment.html must host the XLM rail operations section');
  const deployment = asText(deploymentRaw);
  for (const needle of [
    'Freighter', 'Lobstr', 'we custody', 'recovery phrase',
    '1 XLM base reserve', 'flyctl secrets set -a gplayapiv2',
    'XLM_PER_1000_CREDITS', 'XLM_WATCH_INTERVAL_MS=300000',
    'xlm_watch_failure', 'xlm_payment_attention', 'xlm_watch_complete'
  ]) {
    assert.ok(deployment.includes(needle), `deployment.html XLM rail ops must mention ${needle}`);
  }
  const railSection = deploymentRaw.match(/<h2[^>]*id="xlm-topups"[^>]*>[\s\S]*?(?=<h2\b|$)/i);
  assert.ok(railSection, 'deployment.html must contain the XLM rail ops section');
  assert.ok(railSection[0].includes('/docs/billing.html'),
    'deployment.html XLM rail ops must link back to the customer billing flow');
});


test('identity runbook: per-app WorkOS table, Dashboard-only steps, triage ladder, rotation', () => {
  const raw = readDoc('deployment.html');
  const section = raw.match(/<h2[^>]*id="identity-workos"[^>]*>[\s\S]*?(?=<h2\b)/i);
  assert.ok(section, 'deployment.html must have an Identity (WorkOS) section');
  const html = section[0];
  const text = asText(html);

  // The decision: production signup stays off in 0.0.4, and why.
  assert.match(text, /Decision \(2026-12-15\): production signup stays off/);
  assert.match(text, /Production billing is not active/);
  assert.match(text, /read-only/);

  // Per-app rows naming the real environments / client IDs.
  assert.ok(text.includes('environment_01M9RJF8PNVRV4TD7MM5MBS5YR'), 'production environment id');
  assert.ok(text.includes('environment_01M9RJF77QQ1Z4CV1V7B3B05DW'), 'sandbox environment id');
  assert.ok(text.includes('client_01M9RJF8RGX81ZXT8ZEZYBMHKY'), 'production client id');
  assert.ok(text.includes('client_01M9RJF7EE8KZT5MYB5C4B59KA'), 'sandbox client id');
  for (const app of ['googleplayapi', 'gplayapidev', 'gplayapiv2']) {
    assert.ok(html.includes(`<code>${app}</code>`), `identity table must have a row for ${app}`);
  }

  // Dashboard-only values are called out as write-once.
  assert.match(text, /Dashboard-only/);
  assert.match(text, /write-once/);
  assert.match(text, /signing secret/);
  assert.match(text, /API key/);

  // The numbered checklist starts with billing and ends with the measured gate.
  assert.match(text, /activate production billing/i);
  assert.match(text, /npm run accept:signup/);
  assert.match(text, /signup_to_first_call_seconds/);

  // Triage ladder: all four cases.
  assert.match(text, /503 WORKOS_NOT_CONFIGURED/);
  assert.match(text, /redirect_uri mismatch/);
  assert.match(text, /No sign-in method enabled/);
  assert.match(text, /Cookie password shorter than 32/);

  // Rotation covers all three secrets.
  assert.match(text, /Cookie password/);
  assert.match(text, /API key/);
  assert.match(text, /Webhook signing secret/);
});

test('accept:signup is wired as an npm script and documented', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.scripts['accept:signup'], 'node scripts/signup-acceptance.mjs');
  const raw = readDoc('deployment.html');
  assert.ok(raw.includes('npm run accept:signup'));
});

test('signup abuse caps are documented with defaults, env knobs and audit actions', () => {
  const raw = readDoc('auth.html');
  const section = raw.match(/<h3[^>]*id="signup-caps"[^>]*>[\s\S]*?(?=<h2\b)/i);
  assert.ok(section, 'auth.html must document signup abuse caps');
  const text = asText(section[0]);
  assert.match(text, /SIGNUP_IP_DAILY_CAP/);
  assert.match(text, /SIGNUP_DOMAIN_DAILY_CAP/);
  assert.match(text, /KEY_CREATE_DAILY_CAP/);
  assert.match(text, /Retry-After/);
  assert.match(text, /signup\.cap_refused/);
  assert.match(text, /key\.create_cap_refused/);
  assert.match(text, /HMAC hashes/);
});

// ─── #332: customer docs for the CLI and agent skill ────────────────────────

const decodeEntities = (value) => value
  .replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"')
  .replace(/&amp;/g, '&');

const GLOBAL_FLAGS = new Set([
  'base-url', 'api-key', 'timeout', 'header', 'json', 'quiet', 'no-color', 'help', 'version'
]);
const COMMAND_PATHS = COMMANDS.map((command) => command.path);

function resolveCliCommand(tokens) {
  let match = null;
  for (const path of COMMAND_PATHS) {
    if (path.length > tokens.length) continue;
    if (!path.every((part, index) => part === tokens[index])) continue;
    if (!match || path.length > match.length) match = path;
  }
  return match;
}

// Walk one `playpulse ...` snippet and reject invented subcommands or flags.
function checkCliMention(snippet) {
  const words = (snippet.match(/"[^"]*"|'[^']*'|\S+/g) ?? [])
    .map((word) => word.replace(/;$/, ''));
  assert.equal(words[0], 'playpulse');
  const base = [];
  const flags = [];
  for (const word of words.slice(1)) {
    if (word.startsWith('--')) {
      flags.push(word.split('=')[0].slice(2));
      continue;
    }
    if (word.startsWith('-') && word !== '-') continue;
    if (flags.length) continue;
    base.push(word);
  }
  if (!base.length) {
    return flags.every((flag) => GLOBAL_FLAGS.has(flag))
      ? null
      : `global-only invocation uses unknown flag(s): ${flags.join(', ')}`;
  }
  const path = resolveCliCommand(base);
  if (!path) return `unknown command: ${base.join(' ')}`;
  const command = COMMANDS.find((entry) => entry.path.join(' ') === path.join(' '));
  if (command.group && base.length > path.length) {
    const next = base[path.length];
    const child = COMMANDS.find((entry) => entry.path.length === path.length + 1
      && path.every((part, index) => entry.path[index] === part)
      && entry.path[entry.path.length - 1] === next);
    if (!child) return `unknown subcommand: ${base.slice(0, path.length + 1).join(' ')}`;
  }
  const allowed = new Set([...GLOBAL_FLAGS, ...Object.keys(command.options ?? {})]);
  const unknown = flags.filter((flag) => !allowed.has(flag));
  if (unknown.length) return `${path.join(' ')} uses unknown flag(s): ${unknown.join(', ')}`;
  return null;
}

// <code> holds both single commands and whole <pre> blocks in these pages.
function playpulseSnippets(html) {
  const snippets = [];
  for (const block of html.matchAll(/<code>([\s\S]*?)<\/code>/g)) {
    for (const line of decodeEntities(block[1]).split('\n')) {
      const trimmed = line.trim().replace(/\\$/, '');
      if (/^playpulse\b/.test(trimmed)) snippets.push(trimmed);
    }
  }
  return snippets;
}

const DEPRECATED_CALL = /\/api\/(?:apps|reviews|developers|suggest|me|health|categories|collections|lists|graphql)\b/;
const REAL_LOOKING_KEY = /gpa_[a-z2-7]{10}_[A-Za-z0-9]{16,}/;

test('#332 CLI page documents install, configuration, scripting and recovery', () => {
  const cli = readDoc('cli.html');
  const text = asText(cli);

  assert.match(text, /npm install -g @playpulse\/cli/, 'must document the global install');
  assert.match(text, /npx @playpulse\/cli/, 'must document the no-install path');
  for (const name of [
    'PLAYPULSE_BASE_URL', 'PLAYPULSE_API_KEY', 'GPLAY_API_KEY', 'PLAYPULSE_TIMEOUT_MS'
  ]) {
    assert.ok(text.includes(name), `CLI page must document ${name}`);
  }
  assert.match(text, /--json/, 'must document JSON output');
  assert.match(text, /Idempotency-Key/, 'must document safe POST retries');
  assert.match(text, /0600/, 'must state the config file mode');
  assert.match(text, /0700/, 'must state the config directory mode');
  assert.match(text, /TOPUPS_NOT_CONFIGURED/, 'must document the top-up rail being off');

  // The exit-code table is the scripting contract.
  for (const code of ['0', '1', '2', '3', '4', '5', '6']) {
    assert.match(cli, new RegExp(`<td><code>${code}</code></td>`), `CLI page must document exit code ${code}`);
  }
  assert.match(text, /401\/403/);
  assert.match(text, /429/);
  assert.match(text, /408\/502\/503\/504/);

  assert.doesNotMatch(cli, DEPRECATED_CALL, 'CLI quickstart must use /v2/, not /api/');
  assert.doesNotMatch(cli, REAL_LOOKING_KEY, 'CLI examples must not contain a real-looking key');
});

test('#332 CLI page covers every command in the registry', () => {
  const cli = decodeEntities(readDoc('cli.html'));
  const missing = COMMANDS
    .filter((command) => !command.group)
    .map((command) => `playpulse ${command.path.join(' ')}`)
    .filter((phrase) => !cli.includes(phrase));
  assert.deepEqual(missing, [], `CLI page is missing: ${missing.join(', ')}`);
});

test('#332 CLI page commands and flags exist in the registry', () => {
  const failures = [];
  for (const snippet of playpulseSnippets(readDoc('cli.html'))) {
    const problem = checkCliMention(snippet);
    if (problem) failures.push(`${problem}\n  in: ${snippet}`);
  }
  assert.deepEqual(failures, [], failures.join('\n'));
});

test('#332 skill page documents install, routing, credentials and privacy', () => {
  const skill = readDoc('skill.html');
  const text = asText(skill);

  assert.match(text, /npx skills add srikanthlogic\/PlayPulse --skill playpulse/,
    'must document the install command');
  assert.match(text, /--list/, 'must document checking discovery first');
  for (const surface of ['REST', 'GraphQL', 'CLI']) {
    assert.match(text, new RegExp(`\\b${surface}\\b`), `must explain the ${surface} surface`);
  }
  for (const link of ['/llms.txt', '/openapi.json', '/docs/cli.html']) {
    assert.ok(skill.includes(`href="${link}"`), `skill page must link ${link}`);
  }
  assert.ok(text.includes('PLAYPULSE_API_KEY'), 'must document the preferred key variable');
  assert.ok(text.includes('GPLAY_API_KEY'), 'must document the compatibility alias');
  assert.match(text, /userdata=true/, 'must document the review privacy default');
  assert.match(text, /100 credits\/day per IP/, 'must state the anonymous pool');
  assert.match(text, /never printed/i, 'must forbid printing keys');

  // Keep the page on the shipped skill version instead of a hand-maintained claim.
  const version = readRepoFile('skills/playpulse/SKILL.md').match(/^version:\s*(\S+)$/m)[1];
  assert.ok(text.includes(`version: ${version}`), `skill page must show version ${version}`);
  assert.ok(text.includes(`playpulse >= ${version}`), 'skill page must show the compatibility line');

  assert.doesNotMatch(skill, DEPRECATED_CALL, 'skill page must route new work to /v2/');
  assert.doesNotMatch(skill, REAL_LOOKING_KEY, 'skill examples must not contain a real-looking key');
});

test('#332 index, developer guide, llms.txt and README point at the CLI and skill', () => {
  for (const page of ['index.html', 'developers.html']) {
    const html = readDoc(page);
    assert.ok(html.includes('href="/docs/cli.html"'), `${page} must link the CLI page`);
    assert.ok(html.includes('href="/docs/skill.html"'), `${page} must link the skill page`);
  }

  const developers = asText(readDoc('developers.html'));
  assert.match(developers, /npm install -g @playpulse\/cli/, 'developer quickstart must show the CLI install');
  assert.match(developers, /npx skills add srikanthlogic\/PlayPulse --skill playpulse/,
    'developer guide must show the skill install');

  const llms = readRepoFile('docs/llms.txt');
  assert.match(llms, /\/docs\/cli\.html/);
  assert.match(llms, /\/docs\/skill\.html/);
  assert.match(llms, /npm install -g @playpulse\/cli/);
  assert.match(llms, /npx skills add srikanthlogic\/PlayPulse --skill playpulse/);
  assert.match(llms, /PLAYPULSE_API_KEY/);

  const readme = readRepoFile('README.md');
  assert.match(readme, /docs\/cli\.html/);
  assert.match(readme, /docs\/skill\.html/);
  assert.match(readme, /npm install -g @playpulse\/cli/);
  assert.match(readme, /npx skills add srikanthlogic\/PlayPulse --skill playpulse/);

  // The developer subnav exposes the new pages from every developer doc.
  for (const page of [
    'developers.html', 'endpoints.html', 'graphql.html', 'auth.html',
    'errors.html', 'throttling.html', 'localization.html'
  ]) {
    const html = readDoc(page);
    assert.ok(html.includes('href="/docs/cli.html"'), `${page} subnav must link the CLI page`);
    assert.ok(html.includes('href="/docs/skill.html"'), `${page} subnav must link the skill page`);
  }
});

test('#332 new customer docs pages only link to pages that exist', () => {
  for (const page of ['cli.html', 'skill.html']) {
    for (const match of readDoc(page).matchAll(/href="(\/docs\/[^"#]+\.html)(?:#[^"]*)?"/g)) {
      const file = match[1].replace('/docs/', '');
      assert.ok(existsSync(new URL('../../docs/' + file, import.meta.url)),
        `${page} links to missing /docs/${file}`);
    }
  }
});

// ─── #333: roadmap, AGENTS, README and debt index describe the 0.0.5 release ─

test('#333 roadmap marks 0.0.4 shipped and 0.0.5 active with its issue list', () => {
  const roadmap = readDoc('roadmap.html');
  const desc = roadmap.match(/<meta name="description" content="([^"]+)"/)[1];
  assert.match(desc, /0\.0\.5/, 'roadmap meta description must name the active milestone');
  assert.doesNotMatch(desc, /active 0\.0\.3/, 'roadmap meta description must not name 0.0.3 as active');

  const shipped = roadmap.match(/<h2[^>]*id="shipped-0-0-4"[^>]*>[\s\S]*?(?=<h2\b)/i);
  assert.ok(shipped, 'roadmap must mark 0.0.4 shipped');
  assert.match(shipped[0], /releases\/tag\/v0\.0\.4/, 'shipped 0.0.4 must link its release');
  assert.match(shipped[0], /milestone\/8/, 'shipped 0.0.4 must link its milestone');

  const active = roadmap.match(/<h2[^>]*id="active-0-0-5"[^>]*>[\s\S]*?(?=<h2\b)/i);
  assert.ok(active, 'roadmap must make 0.0.5 the active milestone');
  assert.match(active[0], /Customer skill, CLI &amp; monorepo/);
  for (let issue = 324; issue <= 334; issue += 1) {
    assert.ok(active[0].includes(`/issues/${issue}`), `0.0.5 milestone list must link #${issue}`);
  }
  assert.doesNotMatch(roadmap, /id="active-0-0-4"/, 'stale active 0.0.4 section must be gone');
  assert.doesNotMatch(roadmap, /Next — parked for after 0\.0\.4/, 'later section must follow 0.0.5');
});

test('#333 docs index points at the active 0.0.5 milestone', () => {
  const index = readDoc('index.html');
  assert.match(index, /href="\/docs\/roadmap\.html#active-0-0-5"/);
  assert.match(index, /0\.0\.5 Customer skill, CLI &amp; monorepo/);
  assert.doesNotMatch(index, /#active-0-0-4/, 'docs index must not link the shipped 0.0.4 anchor');
});

test('#333 README, AGENTS and llms.txt agree on the 0.0.5 release', () => {
  const readme = readRepoFile('README.md');
  assert.match(readme, /Current release: \*\*v0\.0\.5\*\*/);
  assert.match(readme, /milestone\/10/);
  assert.match(readme, /issues\/334/);
  assert.doesNotMatch(readme, /Current release: \*\*v0\.0\.2\*\*/, 'stale 0.0.2 release line');
  assert.doesNotMatch(readme, /localhost:3000\/api\//, 'README quickstart must use /v2, not /api');
  assert.match(readme, /api\/openapi\/swagger\.json/, 'README must name the generated OAS path');
  assert.match(readme, /gplayapiv2\.fly\.dev\/api-docs/, 'README must link the live API reference');

  const agents = readRepoFile('AGENTS.md');
  assert.match(agents, /Release version is `0\.0\.5`/);
  assert.doesNotMatch(agents, /Current release `0\.0\.4`; manifests are being staged/);
  assert.match(agents, /milestone\/10/);
  for (let issue = 324; issue <= 334; issue += 1) {
    assert.ok(agents.includes(`/issues/${issue}`), `AGENTS milestone table must link #${issue}`);
  }

  const llms = readRepoFile('docs/llms.txt');
  assert.match(llms, /Release: v0\.0\.5/);
  assert.match(llms, /@playpulse\/cli/);

  const ladder = readRepoFile('v2-plan/SAAS-LADDER.md');
  assert.match(ladder, /0\.0\.5 update/);
  assert.match(ladder, /@playpulse\/cli/);
  assert.match(ladder, /Agent Skill/);
});

test('#333 debt index records the 0.0.5 release debt with a tracking issue', () => {
  const debt = readRepoFile('TECHNICAL_DEBT.md');
  assert.match(debt, /#345/);
  for (const item of [
    'npm publish credential', 'skill can drift', 'repository layout',
    'Credit-debit assertion', 'DEVELOP.md'
  ]) {
    assert.ok(debt.includes(item), `debt index must record: ${item}`);
  }
  assert.doesNotMatch(debt, /skip the test|skip\(/i, 'the flake must be fixed, not skipped');
});
