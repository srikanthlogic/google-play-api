'use strict';

/**
 * Sample customer: MediPal Product (demo org: medipal-product)
 *
 * Rating-drop investigator: lines up the listing history + field-level
 * changes next to the newest low-star reviews, so a product team can see
 * whether a rating slide coincides with a listing/app change. With a
 * cold history (snapshots only accrue when the app is fetched through
 * PlayPulse) the honest output is "insufficient baseline yet" — which
 * this agent says out loud, and seeds the baseline for next time.
 *
 * Env: MEDIPAL_PRODUCT_KEY (or PLAYPULSE_API_KEY), PLAYPULSE_BASE_URL
 * Run: node examples/agents/rating-drop-investigator.mjs [--dry-run]
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PlayPulseClient, CreditsExhaustedError, HttpError, keywordThemes, truncate, escMd } from './client.mjs';

const AGENT = 'rating-drop-investigator';
const ORG = 'medipal-product';
const APP_ID = 'com.practo.fabric';
const COUNTRY = 'IN';
const LANG = 'en';
const here = dirname(fileURLToPath(import.meta.url));
const showcaseDir = join(here, '..', 'showcase');
const telemetryFile = join(showcaseDir, 'telemetry.jsonl');
const reportFile = join(showcaseDir, 'rating-drop-investigator-medipal.md');

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const since = new Date(Date.now() - 90 * 24 * 3600 * 1000).toISOString().slice(0, 10);
  const plan = {
    agent: AGENT, org: ORG, appId: APP_ID, country: COUNTRY, lang: LANG, changesSince: since,
    calls: ['GET /me/credits', `GET /apps/${APP_ID}`, 'GET history (0cr)', 'GET changes (0cr)', 'GET reviews?score=1', 'GET reviews?score=2'],
    estimatedCredits: 3,
    outputs: [reportFile]
  };
  if (dryRun) {
    process.stdout.write(JSON.stringify({ dryRun: true, plan }, null, 2) + '\n');
    return;
  }

  const client = new PlayPulseClient({ agent: AGENT, apiKey: process.env.MEDIPAL_PRODUCT_KEY || process.env.PLAYPULSE_API_KEY });
  const lines = [];
  const out = (line = '') => lines.push(line);
  out(`# Rating-drop investigation — ${ORG}`);
  out('');
  out(`Sample customer agent run against the live PlayPulse API. App: \`${APP_ID}\` (${COUNTRY}/${LANG}).`);
  out(`Generated: ${new Date().toISOString()}`);
  out('');

  try {
    const before = await client.credits();
    const app = await client.get(`/apps/${APP_ID}`, { country: COUNTRY, lang: LANG });
    const history = await client.get(`/apps/${APP_ID}/history`, { country: COUNTRY, lang: LANG });
    const changes = await client.get(`/apps/${APP_ID}/changes`, { since, country: COUNTRY, lang: LANG });
    const snapshots = history?.results || [];
    const changeRows = changes?.results || [];

    out('## Current listing');
    out('');
    out(`- Title: ${escMd(app.title)}`);
    out(`- Score: ${app.score} (${app.ratings} ratings), version ${app.version}, installs ${app.installs}`);
    out(`- Store "updated" timestamp: ${app.updated ? new Date(app.updated).toISOString() : 'unknown'}`);
    out('');

    out('## Listing history (what PlayPulse has observed)');
    out('');
    out(`Snapshots recorded: ${snapshots.length}`);
    if (snapshots.length) {
      out(`Earliest: ${snapshots[0].at} · latest: ${snapshots[snapshots.length - 1].at}`);
    }
    out('');
    if (snapshots.length < 3) {
      out('> **Cold-start finding:** history snapshots only accrue when this app is fetched through PlayPulse, '
        + 'so a first investigation has little or no baseline. This run seeds a snapshot; weekly polling (free with '
        + 'ETag/304) builds the baseline that makes future change-vs-rating correlation possible.');
      out('');
    }

    out(`## Field-level changes since ${since}`);
    out('');
    if (changeRows.length === 0) {
      out('No listing changes recorded in this window (see cold-start note above if the history is short).');
    } else {
      for (const change of changeRows.slice(0, 20)) {
        out(`- ${escMd(JSON.stringify(change).slice(0, 240))}`);
      }
    }
    out('');

    const lowPages = {};
    for (const score of [1, 2]) {
      const { rows } = await client.listReviews(APP_ID, { score, num: 50, sort: 'newest', replies: true, country: COUNTRY, lang: LANG });
      lowPages[score] = rows;
    }
    for (const score of [1, 2]) {
      const rows = lowPages[score];
      out(`## Newest ${score}-star reviews (n=${rows.length})`);
      out('');
      const themes = keywordThemes(rows);
      out(themes.length
        ? 'Dominant complaint terms: ' + themes.map((t) => `\`${escMd(t.term)}\` ×${t.count}`).join(', ')
        : 'No repeated themes at this sample size.');
      out('');
      const dates = rows.map((r) => r.date).filter(Boolean).sort();
      if (dates.length) out(`Date range in page: ${dates[0]} → ${dates[dates.length - 1]}.`);
      out('');
      for (const row of rows.slice(0, 3)) {
        out(`- (${row.date || 'unknown date'}, v${row.version || '?'}) “${escMd(truncate(row.text, 140))}”`);
      }
      out('');
    }

    out('## Verdict');
    out('');
    if (changeRows.length === 0) {
      out('No recorded listing change explains current low-star themes in this window. Treat the themes above as the '
        + 'investigation queue; keep the weekly snapshot poll running so the next drop has a baseline to diff against.');
    } else {
      out('Listing changes and current low-star themes are both listed above — check whether the dominant '
        + 'complaint terms match the changed fields/dates before shipping a fix narrative.');
    }
    out('');
    const after = await client.credits();
    out('## Credits');
    out('');
    out(`Balance before: ${before.balance} → after: ${after.balance} (plan ${after.plan}). History/changes calls cost 0; see telemetry.jsonl.`);
  } catch (err) {
    client.flushTelemetry(telemetryFile);
    if (err instanceof CreditsExhaustedError) {
      out('## Stopped: insufficient credits');
      out('');
      out('The agent stopped without retrying (402 contract) and wrote this partial report instead of looping.');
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
