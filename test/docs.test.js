'use strict';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

const readDoc = (name) => readFileSync(new URL('../docs/' + name, import.meta.url), 'utf8');

const normalize = (value) => value.replace(/\s+/g, ' ').trim();

// Strip tags and decode the few entities used in docs prose so assertions stay
// whitespace/HTML tolerant without pulling in an HTML-parser dependency.
const asText = (html) => normalize(html
  .replace(/<[^>]*>/g, ' ')
  .replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>')
  .replace(/&amp;/g, '&'));

test('#285 every top-level docs page carries the "Pulse of apps" header and footer brand', () => {
  const pages = readdirSync(new URL('../docs', import.meta.url))
    .filter((name) => name.endsWith('.html'))
    .sort();
  assert.equal(pages.length, 18, 'expected all 18 top-level docs pages');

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
  const sample = readFileSync(new URL('../.env.sample', import.meta.url), 'utf8');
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

const readRepoFile = (name) => readFileSync(new URL('../' + name, import.meta.url), 'utf8');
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
  const debt = readFileSync(new URL('../TECHNICAL_DEBT.md', import.meta.url), 'utf8');

  // Open rows must point at live issues (the four created for this rewrite).
  for (const n of [263, 264, 265, 266]) {
    assert.ok(debt.includes(`/issues/${n}`), `open debt table must link issue #${n}`);
  }
  // Closed rows keep their evidence instead of becoming stale claims.
  assert.match(debt, /## Closed/);
  assert.match(debt, /Last reconciled:\*\* 2026-12-14/);
  // Removed stack names must not creep back as live references.
  assert.doesNotMatch(debt, /newman/i);
  assert.doesNotMatch(debt, /prometheus/i);
  // The runtime console.* claim is checked against the tree, not asserted.
  assert.match(debt, /console\.\*/);
});
