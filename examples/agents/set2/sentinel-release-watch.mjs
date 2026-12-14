'use strict';

/**
 * Sample customer set 2: Sentinel DevStudio (demo org: sentinel-devstudio)
 *
 * Release-watch over an 8-app portfolio: exhaustively pages the newest
 * 1-star and 2-star reviews per app (token-chained, checkpointed to a
 * state file so a multi-thousand-credit run can resume), then breaks
 * complaints down by app version — the view that shows whether one
 * release regressed. Reply coverage is sampled on the first pages.
 * Budget: SENTINEL_MAX_PAGES_TOTAL pages (1 credit each), default 2400.
 *
 * Env: SENTINEL_DEVSTUDIO_KEY (or PLAYPULSE_API_KEY)
 * Run: node examples/agents/set2/sentinel-release-watch.mjs [--dry-run]
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PlayPulseClient, CreditsExhaustedError, HttpError, keywordThemes, escMd } from '../client.mjs';

const AGENT = 'sentinel-release-watch';
const ORG = 'sentinel-devstudio';
const APPS = [
  ['com.phonepe.app', 'IN'], ['com.flipkart.android', 'IN'], ['com.practo.fabric', 'IN'],
  ['com.spotify.music', 'US'], ['com.whatsapp', 'US'], ['com.instagram.android', 'US'],
  ['com.application.zomato', 'IN'], ['com.netflix.mediaclient', 'US']
];
const MAX_PAGES_TOTAL = Number(process.env.SENTINEL_MAX_PAGES_TOTAL || 2400);
const PAGE_SIZE = 100;
const CONCURRENCY = 2;
const here = dirname(fileURLToPath(import.meta.url));
const showcaseDir = process.env.AGENT_OUTPUT_DIR || join(here, '..', '..', 'showcase');
const telemetryFile = join(showcaseDir, 'telemetry.jsonl');
const stateFile = process.env.SENTINEL_STATE_FILE || '/tmp/set2-state/sentinel.json';

function loadState() {
  try { return JSON.parse(readFileSync(stateFile, 'utf8')); } catch { return { jobs: {}, pagesUsed: 0 }; }
}
function saveState(state) {
  mkdirSync(dirname(stateFile), { recursive: true });
  writeFileSync(stateFile, JSON.stringify(state));
}

const css = `
body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;background:#f2f4f2;color:#17231f;line-height:1.6;margin:0}
.wrap{max-width:1000px;margin:0 auto;padding:28px 24px 48px}
h1{font-family:Georgia,serif;font-size:32px}h2{font-family:Georgia,serif;margin-top:36px}
code{background:#e7ece9;border:1px solid #d2dbd6;padding:1px 6px;border-radius:5px;color:#0b3530;font-size:13px}
table{width:100%;border-collapse:collapse;background:#fff;font-size:13.5px;margin:14px 0}
th,td{border:1px solid #d2dbd6;padding:8px 10px;text-align:left;vertical-align:top}th{background:#e7ece9}
@media(max-width:640px){table{display:block;overflow-x:auto}}
`;

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  if (dryRun) {
    process.stdout.write(JSON.stringify({
      dryRun: true,
      plan: { agent: AGENT, org: ORG, apps: APPS.map(([a]) => a), scores: [1, 2], pageSize: PAGE_SIZE, maxPagesTotal: MAX_PAGES_TOTAL, concurrency: CONCURRENCY, stateFile, outputs: ['sentinel-release-watch.md', 'sentinel-release-watch.html'] }
    }, null, 2) + '\n');
    return;
  }

  const client = new PlayPulseClient({ agent: AGENT, apiKey: process.env.SENTINEL_DEVSTUDIO_KEY || process.env.PLAYPULSE_API_KEY });
  const state = loadState();
  state.jobs = state.jobs || {};
  let pagesUsed = state.pagesUsed || 0;
  const lines = [];
  const out = (l = '') => lines.push(l);
  out('# Sentinel DevStudio — release watch (exhaustive low-star paging)');
  out('');
  out(`Generated: ${new Date().toISOString()} · budget ${MAX_PAGES_TOTAL} pages · page size ${PAGE_SIZE} · concurrency ${CONCURRENCY}`);
  out('');

  try {
    const before = await client.credits();
    out(`Balance before: ${before.balance} (plan ${before.plan})`);
    out('');

    const jobs = [];
    for (const [appId, country] of APPS) {
      for (const score of [1, 2]) jobs.push({ appId, country, score, key: `${appId}|${score}` });
    }

    let cursor = 0;
    async function worker() {
      while (cursor < jobs.length) {
        const job = jobs[cursor++];
        const st = state.jobs[job.key] || { token: null, done: false, fetched: 0, pages: 0, versionCounts: {}, sampleReplyN: 0, sampleReplyCovered: 0, texts: [] };
        state.jobs[job.key] = st;
        try {
          while (!st.done && pagesUsed < MAX_PAGES_TOTAL) {
            const params = { score: job.score, num: PAGE_SIZE, sort: 'newest', country: job.country, lang: 'en' };
            if (st.pages < 3) params.replies = true;
            if (st.token) params.nextPaginationToken = st.token;
            const { rows, nextPaginationToken } = await client.listReviews(job.appId, params);
            pagesUsed++;
            st.pages++;
            if (st.pages <= 3) {
              st.sampleReplyN += rows.length;
              st.sampleReplyCovered += rows.filter((r) => r.replyText || r.developerReply || r.reply).length;
            }
            for (const row of rows) {
              st.fetched++;
              const v = row.version || '(unknown)';
              st.versionCounts[v] = (st.versionCounts[v] || 0) + 1;
              if (st.texts.length < 4000) st.texts.push({ text: row.text });
            }
            st.token = nextPaginationToken;
            if (!st.token || rows.length === 0) st.done = true;
            if (st.pages % 10 === 0) state.pagesUsed = pagesUsed; saveState(state);
          }
        } catch (err) {
          if (err instanceof CreditsExhaustedError) throw err;
          st.error = `${err.status || err.name}: ${err.message}`;
        }
        state.pagesUsed = pagesUsed; saveState(state);
      }
    }
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    state.pagesUsed = pagesUsed; saveState(state);

    out(`Pages fetched this session (cumulative across resumes): ${pagesUsed}`);
    out('');
    out('| App | Score | Reviews mined | Pages | Top versions | Reply coverage (sample) |');
    out('|---|---|---|---|---|---|');
    const perApp = new Map();
    for (const job of jobs) {
      const st = state.jobs[job.key];
      const topVersions = Object.entries(st.versionCounts || {}).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([v, n]) => `${v} ×${n}`).join(', ');
      const coverage = st.sampleReplyN ? `${st.sampleReplyCovered}/${st.sampleReplyN}` : '—';
      out(`| ${job.appId} | ${job.score}★ | ${st.fetched} | ${st.pages} | ${escMd(topVersions)} | ${coverage} |`);
      const rec = perApp.get(job.appId) || { appId: job.appId, country: job.country, texts: [], fetched: 0, versions: {} };
      rec.texts.push(...(st.texts || []));
      rec.fetched += st.fetched || 0;
      Object.assign(rec.versions, st.versionCounts || {});
      perApp.set(job.appId, rec);
    }
    out('');
    out('## Complaint themes per app (all mined low-star text)');
    out('');
    for (const rec of perApp.values()) {
      const themes = keywordThemes(rec.texts, 8);
      out(`### ${rec.appId} (n=${rec.fetched})`);
      out('');
      out(themes.length ? themes.map((t) => `\`${escMd(t.term)}\` ×${t.count}`).join(', ') : '—');
      out('');
    }
    out('## How to read this');
    out('');
    out('- Version concentration: if one version dominates the low-star counts, that release is the regression candidate — check its date against the review dates in the app\'s raw data (state file).');
    out('- Reply coverage is sampled from the first 3 pages per score (replies=true); full-coverage paging would slow the run for a vanity metric.');
    out('- This run is resumable: state (tokens + aggregates) lives outside the repo, so a second run continues paging instead of re-spending credits.');
    out('');
    const after = await client.credits();
    out('## Credits');
    out('');
    out(`Balance before: ${before.balance} → after: ${after.balance}; pages this session are metered 1 credit/page (see telemetry).`);

    mkdirSync(showcaseDir, { recursive: true });
    writeFileSync(join(showcaseDir, 'sentinel-release-watch.md'), lines.join('\n') + '\n');
    const rowsHtml = [...perApp.values()].map((rec) => {
      const themes = keywordThemes(rec.texts, 6).map((t) => `${escMd(t.term)} ×${t.count}`).join(', ');
      return `<tr><td><code>${rec.appId}</code> (${rec.country})</td><td>${rec.fetched}</td><td>${themes}</td></tr>`;
    }).join('\n');
    const html = `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>Sentinel DevStudio — release watch</title><style>${css}</style></head><body><div class="wrap">
<h1>Sentinel DevStudio — release watch</h1>
<p>Exhaustive low-star mining across ${APPS.length} portfolio apps: ${pagesUsed} pages × ${PAGE_SIZE} reviews paged token-by-token through the PlayPulse API (resumable, checkpointed). Generated ${new Date().toISOString()}.</p>
<table><thead><tr><th>App</th><th>Low-star reviews mined</th><th>Dominant complaint themes</th></tr></thead><tbody>${rowsHtml}</tbody></table>
<p>Methodology + per-version breakdowns in <code>sentinel-release-watch.md</code> · per-call telemetry in <code>telemetry.jsonl</code>.</p>
</div></body></html>`;
    writeFileSync(join(showcaseDir, 'sentinel-release-watch.html'), html);
  } catch (err) {
    client.flushTelemetry(telemetryFile);
    state.pagesUsed = pagesUsed; saveState(state);
    if (err instanceof CreditsExhaustedError) {
      out('## Stopped: insufficient credits (state checkpointed for resume)');
      out('');
      out(err.message);
      mkdirSync(showcaseDir, { recursive: true });
      writeFileSync(join(showcaseDir, 'sentinel-release-watch.md'), lines.join('\n') + '\n');
      process.stderr.write(`${AGENT}: ${err.message}\n`);
      process.exitCode = 2;
      return;
    }
    if (err instanceof HttpError) {
      out(`## Failed: HTTP ${err.status} ${err.code || ''} — ${escMd(err.message)} (state checkpointed)`);
      mkdirSync(showcaseDir, { recursive: true });
      writeFileSync(join(showcaseDir, 'sentinel-release-watch.md'), lines.join('\n') + '\n');
      throw err;
    }
    throw err;
  }

  client.flushTelemetry(telemetryFile);
  process.stdout.write(`summary: ${JSON.stringify(client.summary())}\n`);
}

main().catch((err) => {
  process.stderr.write(`${AGENT} failed: ${err.message}\n`);
  process.exitCode = 1;
});
