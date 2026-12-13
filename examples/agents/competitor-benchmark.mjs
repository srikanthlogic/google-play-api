'use strict';

/**
 * Sample customer: BrightCart Growth (demo org: brightcart-growth)
 *
 * Competitor benchmark agent: takes one own app, finds similar apps,
 * then streams each app's review export (5 credits flat per app) and
 * computes the score distribution locally — % 1-star, % 5-star, mean —
 * plus the dominant complaint terms among low-star reviews. This is the
 * bulk workflow the export exists for: never page reviews one by one.
 * Reviewer names from export rows are deliberately never written out.
 *
 * Env: BRIGHTCART_GROWTH_KEY (or PLAYPULSE_API_KEY), PLAYPULSE_BASE_URL
 * Run: node examples/agents/competitor-benchmark.mjs [--dry-run]
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PlayPulseClient, CreditsExhaustedError, HttpError, keywordThemes, escMd } from './client.mjs';

const AGENT = 'competitor-benchmark';
const ORG = 'brightcart-growth';
const APP_ID = 'com.flipkart.android';
const COUNTRY = 'IN';
const LANG = 'en';
const COMPETITORS = 3;
const here = dirname(fileURLToPath(import.meta.url));
const showcaseDir = join(here, '..', 'showcase');
const telemetryFile = join(showcaseDir, 'telemetry.jsonl');
const reportFile = join(showcaseDir, 'competitor-benchmark-brightcart.md');

function scoreStats(rows) {
  const counts = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  let sum = 0;
  for (const row of rows) {
    const score = Number(row.score);
    if (counts[score] !== undefined) counts[score]++;
    if (Number.isFinite(score)) sum += score;
  }
  const n = rows.length || 1;
  return {
    n: rows.length,
    mean: sum / n,
    pct1: (100 * counts[1]) / n,
    pct5: (100 * counts[5]) / n,
    counts
  };
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const plan = {
    agent: AGENT, org: ORG, appId: APP_ID, country: COUNTRY, lang: LANG,
    calls: ['GET /me/credits', 'GET /apps/{own}/similar', 'GET /apps/{each} ×4', 'GET /apps/{each}/reviews/export ×4 (5cr each)'],
    estimatedCredits: 26,
    outputs: [reportFile]
  };
  if (dryRun) {
    process.stdout.write(JSON.stringify({ dryRun: true, plan }, null, 2) + '\n');
    return;
  }

  const client = new PlayPulseClient({ agent: AGENT, apiKey: process.env.BRIGHTCART_GROWTH_KEY || process.env.PLAYPULSE_API_KEY });
  const lines = [];
  const out = (line = '') => lines.push(line);
  out(`# Competitor benchmark — ${ORG}`);
  out('');
  out(`Sample customer agent run against the live PlayPulse API. Own app: \`${APP_ID}\` (${COUNTRY}/${LANG}), `
    + `plus the top ${COMPETITORS} similar apps from /similar. Distributions are computed locally from streamed exports.`);
  out(`Generated: ${new Date().toISOString()}`);
  out('');

  try {
    const before = await client.credits();
    const similarBody = await client.get(`/apps/${APP_ID}/similar`, { country: COUNTRY, lang: LANG });
    const similar = (similarBody.results || []).filter((a) => a.appId !== APP_ID).slice(0, COMPETITORS);
    const lineup = [APP_ID, ...similar.map((a) => a.appId)];

    out('## Lineup');
    out('');
    out(lineup.map((id, i) => `${i === 0 ? '**own:**' : 'competitor:'} \`${id}\``).join('  \n'));
    out('');

    const results = [];
    for (const appId of lineup) {
      const app = await client.get(`/apps/${appId}`, { country: COUNTRY, lang: LANG });
      const lowRows = [];
      let statsRows = [];
      const { rows, cap } = await client.exportReviews(appId, { sort: 'newest', country: COUNTRY, lang: LANG }, (row) => {
        statsRows.push(row);
        if (Number(row.score) <= 2) lowRows.push(row);
      });
      const stats = scoreStats(statsRows);
      statsRows = null; // free the big array; lowRows is a small subset
      results.push({ appId, title: app.title, score: app.score, ratings: app.ratings, installs: app.installs, exportRows: rows, cap, stats, themes: keywordThemes(lowRows) });
    }

    out('## Benchmark (export sample: newest reviews, up to the export cap)');
    out('');
    out('| App | Store score | Ratings | Export n | Mean (sample) | % 1★ | % 5★ |');
    out('|---|---|---|---|---|---|---|');
    for (const r of results) {
      out(`| ${escMd(r.title)} (\`${r.appId}\`) | ${r.score} | ${r.ratings} | ${r.exportRows} | ${r.stats.mean.toFixed(2)} | ${r.stats.pct1.toFixed(1)}% | ${r.stats.pct5.toFixed(1)}% |`);
    }
    out('');
    out('## Complaint themes per app (1–2★ export rows)');
    out('');
    for (const r of results) {
      out(`### ${escMd(r.title)}`);
      out('');
      out(r.themes.length
        ? r.themes.map((t) => `\`${escMd(t.term)}\` ×${t.count}`).join(', ')
        : 'No repeated low-star themes at this sample size.');
      out('');
    }
    out('## Reading the table');
    out('');
    out('- Store score is the lifetime average; the export mean is this run\'s newest-reviews sample (cap noted per run in telemetry) — compare like with like across rows, not against the store score.');
    out('- % 1★ is the sharpest single number for "how unhappy are current users"; pair it with the themes row before quoting it in a deck.');
    out('- Total cost of this benchmark: 4 exports × 5 credits + details/similar ≈ 26 credits. Page-by-page reviews would have cost hundreds.');
    out('');
    const after = await client.credits();
    out('## Credits');
    out('');
    out(`Balance before: ${before.balance} → after: ${after.balance} (plan ${after.plan}). Per-call telemetry in telemetry.jsonl.`);
  } catch (err) {
    client.flushTelemetry(telemetryFile);
    if (err instanceof CreditsExhaustedError) {
      out('## Stopped: insufficient credits');
      out('');
      out('The agent stopped without retrying (402 contract) — partial benchmark discarded rather than looping on an empty wallet.');
      out('');
      out(err.message);
      mkdirSync(showcaseDir, { recursive: true });
      writeFileSync(reportFile, lines.join('\n') + '\n');
      process.stderr.write(`${AGENT}: ${err.message}\n`);
      process.exitCode = 2;
      return;
    }
    if (err instanceof HttpError) {
      out('## Failed');
      out('');
      out(`HTTP ${err.status} ${err.code || ''}: ${escMd(err.message)}`);
      mkdirSync(showcaseDir, { recursive: true });
      writeFileSync(reportFile, lines.join('\n') + '\n');
      throw err;
    }
    throw err;
  }

  client.flushTelemetry(telemetryFile);
  mkdirSync(showcaseDir, { recursive: true });
  writeFileSync(reportFile, lines.join('\n') + '\n');
  process.stdout.write(`report: ${reportFile}\nsummary: ${JSON.stringify(client.summary())}\n`);
}

main().catch((err) => {
  process.stderr.write(`${AGENT} failed: ${err.message}\n`);
  process.exitCode = 1;
});
