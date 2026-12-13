'use strict';

/**
 * Sample customer: Acme Fintech Support (demo org: acme-fintech-support)
 *
 * Sentiment watchdog for a payments app: pulls the newest 1- and 2-star
 * reviews, clusters complaint themes from the review text itself, checks
 * developer-reply coverage, and writes a support queue report.
 * The API returns text + scores; any sentiment interpretation is done
 * locally by this agent (keyword themes), not by the API.
 *
 * Env: ACME_FINTECH_SUPPORT_KEY (or PLAYPULSE_API_KEY), PLAYPULSE_BASE_URL
 * Run: node examples/agents/sentiment-watch.mjs [--dry-run]
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PlayPulseClient, CreditsExhaustedError, HttpError, keywordThemes, truncate, escMd, topBy } from './client.mjs';

const AGENT = 'sentiment-watch';
const ORG = 'acme-fintech-support';
const APP_ID = 'com.phonepe.app';
const COUNTRY = 'IN';
const LANG = 'en';
const here = dirname(fileURLToPath(import.meta.url));
const showcaseDir = join(here, '..', 'showcase');
const telemetryFile = join(showcaseDir, 'telemetry.jsonl');
const reportFile = join(showcaseDir, 'sentiment-watch-acme.md');

function histogramRows(histogram) {
  const rows = [];
  if (Array.isArray(histogram)) {
    histogram.forEach((count, i) => rows.push({ stars: i + 1, count: Number(count) || 0 }));
  } else if (histogram && typeof histogram === 'object') {
    for (const [stars, count] of Object.entries(histogram)) rows.push({ stars: Number(stars), count: Number(count) || 0 });
  }
  return rows.filter((row) => Number.isFinite(row.stars)).sort((a, b) => b.stars - a.stars);
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const plan = {
    agent: AGENT, org: ORG, appId: APP_ID, country: COUNTRY, lang: LANG,
    calls: ['GET /me/credits', `GET /apps/${APP_ID} (histogram)`, 'GET reviews?score=1', 'GET reviews?score=2'],
    estimatedCredits: 3,
    outputs: [reportFile]
  };
  if (dryRun) {
    process.stdout.write(JSON.stringify({ dryRun: true, plan }, null, 2) + '\n');
    return;
  }

  const client = new PlayPulseClient({ agent: AGENT, apiKey: process.env.ACME_FINTECH_SUPPORT_KEY || process.env.PLAYPULSE_API_KEY });
  const lines = [];
  const out = (line = '') => lines.push(line);
  out(`# Sentiment watch — ${ORG}`);
  out('');
  out(`Sample customer agent run against the live PlayPulse API. App: \`${APP_ID}\` (${COUNTRY}/${LANG}).`);
  out(`Generated: ${new Date().toISOString()}`);
  out('');

  try {
    const before = await client.credits();
    const app = await client.get(`/apps/${APP_ID}`, { country: COUNTRY, lang: LANG });
    out('## App snapshot');
    out('');
    out(`- Title: ${escMd(app.title)}`);
    out(`- Score: ${app.score} (${app.ratings} ratings), installs ${app.installs}, version ${app.version}`);
    const hist = histogramRows(app.histogram);
    if (hist.length) {
      out('- Store histogram (all ratings): ' + hist.map((r) => `${r.stars}★ ${r.count.toLocaleString()}`).join(' · '));
    }
    out('');

    const pages = {};
    for (const score of [1, 2]) {
      const { rows } = await client.listReviews(APP_ID, { score, num: 50, sort: 'newest', replies: true, country: COUNTRY, lang: LANG });
      pages[score] = rows;
    }

    for (const score of [1, 2]) {
      const rows = pages[score];
      out(`## ${score}-star reviews (newest page, n=${rows.length})`);
      out('');
      const themes = keywordThemes(rows);
      out(themes.length
        ? 'Top complaint themes (from review text): ' + themes.map((t) => `\`${escMd(t.term)}\` ×${t.count}`).join(', ')
        : 'No repeated themes at this sample size.');
      out('');
      const versions = new Map();
      for (const row of rows) if (row.version) versions.set(row.version, (versions.get(row.version) || 0) + 1);
      if (versions.size) {
        out('By app version: ' + [...versions.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([v, n]) => `${v} ×${n}`).join(', '));
        out('');
      }
      const replied = rows.filter((r) => r.replyText || r.developerReply || r.reply);
      out(`Developer-reply coverage: ${replied.length}/${rows.length} reviews in this page carry a reply.`);
      out('');
      out('Highest thumbs-up reports (support queue; usernames omitted):');
      out('');
      for (const row of topBy(rows, 'thumbsUp', 5)) {
        out(`- (${row.date || 'unknown date'}, 👍${row.thumbsUp || 0}, v${row.version || '?'}) “${escMd(truncate(row.text))}”`);
      }
      out('');
    }
    out('## Suggested next actions');
    out('');
    out('- Triage the 👍-ranked 1-star reports first: highest visibility to other users.');
    out('- Check whether top themes cluster on one app version above; if so, pin the regression release.');
    out('- Reply publicly to unanswered 1-star reviews — reply coverage is the cheapest rating lever.');
    out('');
    const after = await client.credits();
    out('## Credits');
    out('');
    out(`Balance before: ${before.balance} → after: ${after.balance} (plan ${after.plan}). This run's agent-side telemetry is in telemetry.jsonl.`);
  } catch (err) {
    client.flushTelemetry(telemetryFile);
    if (err instanceof CreditsExhaustedError) {
      out('## Stopped: insufficient credits');
      out('');
      out('The agent stopped without retrying (402 contract) and wrote this partial report instead of looping.');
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
