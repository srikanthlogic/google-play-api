'use strict';

/**
 * Sample customer set 2: Orbital Market Intelligence (demo org:
 * orbital-market-intelligence)
 *
 * Builds an app-market map from scratch: chart lists across 8 countries,
 * a similar-apps graph expansion, full details for the top hundreds of
 * apps, streamed review exports for the biggest players, and developer
 * catalogue cursor walks. Deliverable: a static dashboard page + CSV
 * dataset in the showcase output. Budget-guarded (~2,000 credits).
 *
 * Env: ORBITAL_MARKET_INTELLIGENCE_KEY (or PLAYPULSE_API_KEY)
 * Run: node examples/agents/set2/orbital-market-map.mjs [--dry-run]
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PlayPulseClient, CreditsExhaustedError, HttpError, keywordThemes, escMd } from '../client.mjs';

const AGENT = 'orbital-market-map';
const ORG = 'orbital-market-intelligence';
const here = dirname(fileURLToPath(import.meta.url));
const showcaseDir = process.env.AGENT_OUTPUT_DIR || join(here, '..', '..', 'showcase');
const telemetryFile = join(showcaseDir, 'telemetry.jsonl');

const COUNTRIES = ['IN', 'US', 'GB', 'DE', 'JP', 'BR', 'AU', 'CA'];
const LIST_COMBOS = [
  ['TOP_FREE', 'FINANCE'], ['TOP_FREE', 'SHOPPING']
];
const DETAILS_CAP = Number(process.env.ORBITAL_DETAILS_CAP || 150);
const SIMILAR_SEED = 20;
const SIMILAR_DETAILS_CAP = 100;
const EXPORT_TOP = 12;
const PAGING_TOP = 8;
const PAGING_PAGES_EACH = 10;

async function pool(items, concurrency, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return results;
}

function parseInstalls(s) {
  const n = parseInt(String(s || '').replace(/[^0-9]/g, ''), 10);
  return Number.isFinite(n) ? n : 0;
}

function scoreStats(rows) {
  const counts = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  let sum = 0;
  for (const row of rows) {
    const s = Number(row.score);
    if (counts[s] !== undefined) counts[s]++;
    if (Number.isFinite(s)) sum += s;
  }
  const n = rows.length || 1;
  return { n: rows.length, mean: sum / n, pct1: (100 * counts[1]) / n, pct5: (100 * counts[5]) / n };
}

const css = `
body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;background:#f2f4f2;color:#17231f;line-height:1.6;margin:0}
.wrap{max-width:1000px;margin:0 auto;padding:28px 24px 48px}
h1{font-family:Georgia,serif;font-size:32px}h2{font-family:Georgia,serif;margin-top:36px}
code{background:#e7ece9;border:1px solid #d2dbd6;padding:1px 6px;border-radius:5px;color:#0b3530;font-size:13px}
table{width:100%;border-collapse:collapse;background:#fff;font-size:13.5px;margin:14px 0}
th,td{border:1px solid #d2dbd6;padding:8px 10px;text-align:left;vertical-align:top}th{background:#e7ece9}
.bar-row{display:grid;grid-template-columns:220px 1fr 90px;gap:10px;align-items:center;margin:6px 0;font-size:13px}
.bar{height:14px;background:#dde5e0;border-radius:7px;overflow:hidden}.fill{display:block;height:100%;background:#0e7665}
.fill.bad{background:#b3402f}.fill.mid{background:#b9870e}
@media(max-width:640px){table{display:block;overflow-x:auto}.bar-row{grid-template-columns:130px 1fr 70px}}
`;

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  if (dryRun) {
    process.stdout.write(JSON.stringify({
      dryRun: true,
      plan: {
        agent: AGENT, org: ORG,
        calls: [`lists ${LIST_COMBOS.length} combos × ${COUNTRIES.length} countries (num=200)`, `details up to ${DETAILS_CAP}`, `similar ×${SIMILAR_SEED} + details up to ${SIMILAR_DETAILS_CAP}`, `exports top ${EXPORT_TOP}`, `reviews paging top ${PAGING_TOP} × ${PAGING_PAGES_EACH}pp`],
        estimatedCredits: '~2000',
        outputs: ['orbital-market-map.md', 'orbital-market-map.html', 'orbital-market-map.csv']
      }
    }, null, 2) + '\n');
    return;
  }

  const client = new PlayPulseClient({ agent: AGENT, apiKey: process.env.ORBITAL_MARKET_INTELLIGENCE_KEY || process.env.PLAYPULSE_API_KEY });
  const lines = [];
  const out = (l = '') => lines.push(l);
  out('# Orbital Market Intelligence — market map');
  out('');
  out(`Generated: ${new Date().toISOString()} · countries ${COUNTRIES.join(', ')}`);
  out('');

  let apps = new Map();
  try {
    const before = await client.credits();
    out(`Balance before: ${before.balance} (plan ${before.plan})`);
    out('');

    // 1) chart lists across countries/combos -> appearance counts.
    // Per-combo failures are tolerated (upstream lists are flaky under
    // load): a missing combo skews appearances slightly, a dead run doesn't.
    const listFailures = [];
    for (const country of COUNTRIES) {
      for (const [collection, category] of LIST_COMBOS) {
        for (const start of [0]) {
          let body;
          try {
            body = await client.get('/apps', { collection, category, num: 100, start, country, lang: 'en' });
          } catch (err) {
            listFailures.push(`${collection}/${category}/${country}@${start}: ${err.status || err.name}`);
            continue;
          }
          for (const item of body.results || []) {
            if (!item.appId) continue;
            const cur = apps.get(item.appId) || { appId: item.appId, title: item.title, appearances: 0, countries: new Set(), score: item.score, installs: item.installs };
            cur.appearances++;
            cur.countries.add(country);
            apps.set(item.appId, cur);
          }
        }
      }
    }
    client.flushTelemetry(telemetryFile);
    const ranked = [...apps.values()].sort((a, b) => b.appearances - a.appearances || parseInstalls(b.installs) - parseInstalls(a.installs));
    out('## Discovery');
    out('');
    out(`Unique apps across ${COUNTRIES.length} countries × ${LIST_COMBOS.length} chart combos: **${ranked.length}**.`);
    if (listFailures.length) out(`List fetches failed (tolerated): ${listFailures.length} — ${listFailures.slice(0, 6).join('; ')}${listFailures.length > 6 ? '…' : ''}`);
    out('');

    // 2) details for the top slice (concurrent)
    const detailTargets = ranked.slice(0, DETAILS_CAP);
    const details = await pool(detailTargets, 6, async (seed) => {
      try {
        const app = await client.get(`/apps/${seed.appId}`, { country: 'US', lang: 'en' });
        return { ...seed, title: app.title, score: app.score, ratings: app.ratings, installs: app.installs, developerId: app.developerId || app.developer?.devId, genre: app.genre, histogram: app.histogram };
      } catch { return { ...seed, error: true }; }
    });
    client.flushTelemetry(telemetryFile);
    const good = details.filter((d) => !d.error);
    out(`Details fetched: ${good.length} (cap ${DETAILS_CAP}).`);
    out('');

    // 3) similar-graph expansion from the top seeds
    const seen = new Set(good.map((d) => d.appId));
    const candidates = [];
    for (const seed of good.slice(0, SIMILAR_SEED)) {
      try {
        const body = await client.get(`/apps/${seed.appId}/similar`, { country: 'US', lang: 'en' });
        for (const item of body.results || []) {
          if (item.appId && !seen.has(item.appId) && !candidates.includes(item.appId)) candidates.push(item.appId);
        }
      } catch { /* similar is best-effort enrichment */ }
    }
    const extraTargets = candidates.slice(0, SIMILAR_DETAILS_CAP);
    const extra = await pool(extraTargets, 6, async (appId) => {
      try {
        const app = await client.get(`/apps/${appId}`, { country: 'US', lang: 'en' });
        return { appId, title: app.title, score: app.score, ratings: app.ratings, installs: app.installs, developerId: app.developerId || app.developer?.devId, genre: app.genre, histogram: app.histogram, viaSimilar: true };
      } catch { return { appId, error: true }; }
    });
    const allApps = [...good, ...extra.filter((d) => !d.error)];
    out(`Similar-graph expansion: ${candidates.length} candidates, ${extra.filter((d) => !d.error).length} detailed. Total market set: **${allApps.length} apps**.`);
    out('');

    // 4) exports for the biggest by ratings
    const byRatings = [...allApps].sort((a, b) => (b.ratings || 0) - (a.ratings || 0)).slice(0, EXPORT_TOP);
    const exports = [];
    for (const app of byRatings) {
      const rows = [];
      const low = [];
      const { rows: n } = await client.exportReviews(app.appId, { sort: 'newest', country: 'US', lang: 'en' }, (row) => {
        rows.push(row);
        if (Number(row.score) <= 2) low.push(row);
      });
      client.flushTelemetry(telemetryFile);
      exports.push({ appId: app.appId, title: app.title, n, stats: scoreStats(rows), themes: keywordThemes(low) });
    }
    out(`## Export distributions — biggest apps by ratings (newest ${EXPORT_TOP} exports)`);
    out('');
    out('| App | Store score | Ratings | Export n | Mean | %1★ | %5★ |');
    out('|---|---|---|---|---|---|---|');
    for (const e of exports) {
      const meta = allApps.find((a) => a.appId === e.appId);
      out(`| ${escMd(e.title)} | ${meta?.score} | ${meta?.ratings} | ${e.n} | ${e.stats.mean.toFixed(2)} | ${e.stats.pct1.toFixed(1)}% | ${e.stats.pct5.toFixed(1)}% |`);
    }
    out('');

    // 5) developer catalogue cursor walks (top 5 developers by app count in set)
    const devCounts = new Map();
    for (const a of allApps) if (a.developerId) devCounts.set(a.developerId, (devCounts.get(a.developerId) || 0) + 1);
    const topDevs = [...devCounts.entries()].sort((x, y) => y[1] - x[1]).slice(0, 5);
    out('## Developer catalogues (cursor walks, capped at 5 pages each)');
    out('');
    for (const [devId, inSet] of topDevs) {
      let cursor = null;
      let seenCount = 0;
      let pages = 0;
      try {
        while (pages < 5) {
          const body = await client.get(`/developers/${encodeURIComponent(devId)}/apps`, { pageSize: 100, ...(cursor ? { cursor } : {}), country: 'US', lang: 'en' });
          seenCount += (body.results || []).length;
          pages++;
          cursor = body.nextToken;
          if (!cursor) break;
        }
        out(`- \`${devId}\`: ${inSet} in market set; catalogue walk saw ${seenCount} apps in ${pages} page(s).`);
      } catch {
        out(`- \`${devId}\`: catalogue walk unavailable (${inSet} in market set).`);
      }
    }
    out('');

    // 6) low-score paging sample for the top apps
    out(`## Low-score paging sample (top ${PAGING_TOP} by ratings, ${PAGING_PAGES_EACH} pages of 1★ each)`);
    out('');
    const paging = await pool(byRatings.slice(0, PAGING_TOP), 4, async (app) => {
      const rows = [];
      let token = null;
      let pages = 0;
      try {
        while (pages < PAGING_PAGES_EACH) {
          const { rows: page, nextPaginationToken } = await client.listReviews(app.appId, { score: 1, num: 100, sort: 'newest', country: 'US', lang: 'en', ...(token ? { nextPaginationToken: token } : {}) });
          rows.push(...page);
          pages++;
          token = nextPaginationToken;
          if (!token || page.length === 0) break;
        }
      } catch { /* partial sample reported as-is */ }
      return { appId: app.appId, title: app.title, fetched: rows.length, pages, themes: keywordThemes(rows) };
    });
    for (const p of paging) {
      out(`- **${escMd(p.title)}**: ${p.fetched} 1★ reviews in ${p.pages} page(s); themes: ${p.themes.slice(0, 5).map((t) => `\`${escMd(t.term)}\` ×${t.count}`).join(', ') || '—'}`);
    }
    out('');

    const after = await client.credits();
    out('## Credits');
    out('');
    out(`Balance before: ${before.balance} → after: ${after.balance}; spent this run ≈ ${before.balance - after.balance} credits (plan ${after.plan}).`);
    out(`Market set size: ${allApps.length} apps with details.`);

    // artifacts
    mkdirSync(showcaseDir, { recursive: true });
    writeFileSync(join(showcaseDir, 'orbital-market-map.md'), lines.join('\n') + '\n');
    const csv = ['appId,title,score,ratings,installs,genre,developerId,appearances'];
    for (const a of allApps) csv.push([a.appId, `"${String(a.title || '').replace(/"/g, '""')}"`, a.score ?? '', a.ratings ?? '', parseInstalls(a.installs), `"${String(a.genre || '').replace(/"/g, '""')}"`, a.developerId || '', a.appearances || 0].join(','));
    writeFileSync(join(showcaseDir, 'orbital-market-map.csv'), csv.join('\n') + '\n');

    const maxPct1 = Math.max(...exports.map((e) => e.stats.pct1), 1);
    const bars = exports.slice(0, 15).map((e) => `<div class="bar-row"><span>${escMd(e.title)}</span><span class="bar"><span class="fill bad" style="width:${Math.round((e.stats.pct1 / maxPct1) * 100)}%"></span></span><span>${e.stats.pct1.toFixed(1)}% 1★</span></div>`).join('\n');
    const topTable = [...allApps].sort((a, b) => (b.ratings || 0) - (a.ratings || 0)).slice(0, 20)
      .map((a) => `<tr><td>${escMd(a.title)}<br><code>${a.appId}</code></td><td>${a.score ?? ''}</td><td>${(a.ratings || 0).toLocaleString()}</td><td>${escMd(a.installs || '')}</td><td>${escMd(a.developerId || '')}</td></tr>`).join('\n');
    const html = `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>Orbital Market Intelligence — app market map</title><style>${css}</style></head><body><div class="wrap">
<h1>Orbital Market Intelligence — app market map</h1>
<p>Built live from the PlayPulse API: ${allApps.length} apps detailed across ${COUNTRIES.length} countries, ${exports.reduce((s, e) => s + e.n, 0).toLocaleString()} exported reviews analysed. Generated ${new Date().toISOString()}.</p>
<h2>Unhappiness index (% 1-star in newest exports, top 15 by ratings)</h2>${bars}
<h2>Biggest apps in the map (by lifetime ratings)</h2>
<table><thead><tr><th>App</th><th>Score</th><th>Ratings</th><th>Installs</th><th>Developer</th></tr></thead><tbody>${topTable}</tbody></table>
<p>Full dataset: <code>orbital-market-map.csv</code> in this repo · methodology in <code>orbital-market-map.md</code> · per-call telemetry in <code>telemetry.jsonl</code>.</p>
</div></body></html>`;
    writeFileSync(join(showcaseDir, 'orbital-market-map.html'), html);
  } catch (err) {
    client.flushTelemetry(telemetryFile);
    if (err instanceof CreditsExhaustedError) {
      out('## Stopped: insufficient credits');
      out('');
      out('Budget guard hit (402 contract): stopped without retrying.');
      mkdirSync(showcaseDir, { recursive: true });
      writeFileSync(join(showcaseDir, 'orbital-market-map.md'), lines.join('\n') + '\n');
      process.stderr.write(`${AGENT}: ${err.message}\n`);
      process.exitCode = 2;
      return;
    }
    if (err instanceof HttpError) {
      out(`## Failed: HTTP ${err.status} ${err.code || ''} — ${escMd(err.message)}`);
      mkdirSync(showcaseDir, { recursive: true });
      writeFileSync(join(showcaseDir, 'orbital-market-map.md'), lines.join('\n') + '\n');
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
