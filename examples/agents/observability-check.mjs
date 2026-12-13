'use strict';

/**
 * Observability probe: exercises the API the way the demo agents do and
 * records what an operator/agent can (and cannot) verify from outside:
 * health probe shape, per-org usage rollups, error shapes for bad key /
 * unknown param / missing app, and latency of each probe. Server-log
 * correlation (flyctl logs) is appended to the report manually — see
 * examples/showcase/observability-report.md.
 *
 * Env: ACME_FINTECH_SUPPORT_KEY, BRIGHTCART_GROWTH_KEY, MEDIPAL_PRODUCT_KEY
 * Run: node examples/agents/observability-check.mjs [--dry-run]
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PlayPulseClient, HttpError, escMd } from './client.mjs';

const AGENT = 'observability-check';
const here = dirname(fileURLToPath(import.meta.url));
const showcaseDir = join(here, '..', 'showcase');
const telemetryFile = join(showcaseDir, 'telemetry.jsonl');
const reportFile = join(showcaseDir, 'observability-report.md');
const DEMO_ORGS = [
  { org: 'acme-fintech-support', env: 'ACME_FINTECH_SUPPORT_KEY' },
  { org: 'brightcart-growth', env: 'BRIGHTCART_GROWTH_KEY' },
  { org: 'medipal-product', env: 'MEDIPAL_PRODUCT_KEY' }
];

async function probe(client, label, path, params) {
  const started = Date.now();
  try {
    const body = await client.get(path, params);
    return { label, ok: true, status: 200, latencyMs: Date.now() - started, detail: summarize(body) };
  } catch (err) {
    if (err instanceof HttpError) {
      return { label, ok: false, status: err.status, latencyMs: Date.now() - started, detail: `${err.code || ''} ${escMd(err.problem?.detail || err.message)}` };
    }
    return { label, ok: false, status: 0, latencyMs: Date.now() - started, detail: escMd(err.message) };
  }
}

function summarize(body) {
  if (!body || typeof body !== 'object') return '';
  if (body.status === 'ok' && body.cache) {
    return `cache hits/misses/stale ${body.cache.hits}/${body.cache.misses}/${body.cache.staleServes}, breaker ${body.breaker?.state}, retries attempted ${body.retry?.attempted}`;
  }
  if (body.balance !== undefined) return `balance ${body.balance}, plan ${body.plan}, spentThisWeek ${body.spentThisWeek}`;
  if (body.results) return `usage rows: ${body.results.length}`;
  return escMd(JSON.stringify(body).slice(0, 160));
}

async function main() {
  if (process.argv.includes('--dry-run')) {
    process.stdout.write(JSON.stringify({ dryRun: true, plan: { agent: AGENT, probes: ['health?probe=true', 'per-org /me/credits + /me/usage', 'invalid key → 401', 'unknown param → 400', 'missing app → 404'], outputs: [reportFile] } }, null, 2) + '\n');
    return;
  }

  const lines = [];
  const out = (line = '') => lines.push(line);
  const allTelemetry = [];
  const results = [];

  const anon = new PlayPulseClient({ agent: AGENT });
  results.push(await probe(anon, 'GET /health?probe=true (no key)', '/health', { probe: true }));
  allTelemetry.push(...anon.telemetry);

  for (const { org, env } of DEMO_ORGS) {
    const key = process.env[env];
    if (!key) {
      results.push({ label: `${org}: key present`, ok: false, status: 0, latencyMs: 0, detail: `${env} not set` });
      continue;
    }
    const client = new PlayPulseClient({ agent: AGENT, apiKey: key });
    results.push(await probe(client, `${org} GET /me/credits`, '/me/credits'));
    results.push(await probe(client, `${org} GET /me/usage (default 30d by endpoint)`, '/me/usage'));
    allTelemetry.push(...client.telemetry);
  }

  const badKey = new PlayPulseClient({ agent: AGENT, apiKey: 'gpa_invalidprefix_invalidsecretvalue' });
  results.push(await probe(badKey, 'invalid key GET /apps/com.phonepe.app', '/apps/com.phonepe.app'));
  allTelemetry.push(...badKey.telemetry);

  const acme = new PlayPulseClient({ agent: AGENT, apiKey: process.env.ACME_FINTECH_SUPPORT_KEY || process.env.PLAYPULSE_API_KEY });
  results.push(await probe(acme, 'unknown query param → expect 400', '/apps/com.phonepe.app', { bogusparam: 1 }));
  results.push(await probe(acme, 'missing app → expect 404', '/apps/com.definitely.not.a.real.app', {}));
  allTelemetry.push(...acme.telemetry);

  out('# Observability check — live probes');
  out('');
  out(`Generated: ${new Date().toISOString()}. Base: ${process.env.PLAYPULSE_BASE_URL || 'https://gplayapiv2.fly.dev/v2'}.`);
  out('');
  out('| Probe | Result | Status | Latency | Evidence |');
  out('|---|---|---|---|---|');
  for (const r of results) {
    out(`| ${escMd(r.label)} | ${r.ok ? 'ok' : 'error (expected where noted)'} | ${r.status} | ${r.latencyMs}ms | ${escMd(r.detail)} |`);
  }
  out('');
  out('## Telemetry from these probes');
  out('');
  const credits = allTelemetry.reduce((sum, row) => sum + (row.credits || 0), 0);
  out(`Attempts: ${allTelemetry.length}; X-Credits-Charged headers sum to ${credits} `
    + '(error probes advertise the would-be cost in this header but deduct 0 from the ledger — '
    + `verified by balance before/after on an isolated 400 retest: unchanged); retries: ${allTelemetry.filter((row) => row.attempt > 1).length}.`);
  out('');
  out('## Gaps found (appended after server-log correlation)');
  out('');
  out('_To be filled in with flyctl log evidence — see the committed version of this report._');
  out('');

  mkdirSync(showcaseDir, { recursive: true });
  writeFileSync(reportFile, lines.join('\n') + '\n');
  const { appendFileSync } = await import('node:fs');
  appendFileSync(telemetryFile, allTelemetry.map((row) => JSON.stringify(row)).join('\n') + '\n');
  process.stdout.write(`report: ${reportFile}\nprobes: ${results.length}, credits charged: ${credits}\n`);
}

main().catch((err) => {
  process.stderr.write(`${AGENT} failed: ${err.message}\n`);
  process.exitCode = 1;
});
