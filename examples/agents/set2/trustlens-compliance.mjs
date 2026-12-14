'use strict';

/**
 * Sample customer set 2: TrustLens Compliance (demo org: trustlens-compliance)
 *
 * Builds a per-country trust matrix for ~60 finance/health apps:
 * availability across 10 storefronts, permissions (short name lists) and
 * data-safety labels in 8 countries, then deep-dives the lowest-trust
 * apps with review exports + 1-star paging. Risk scores are this agent's
 * own heuristic (documented in the report), computed from API data.
 *
 * Env: TRUSTLENS_COMPLIANCE_KEY (or PLAYPULSE_API_KEY)
 * Run: node examples/agents/set2/trustlens-compliance.mjs [--dry-run]
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PlayPulseClient, CreditsExhaustedError, HttpError, keywordThemes, escMd } from '../client.mjs';

const AGENT = 'trustlens-compliance';
const ORG = 'trustlens-compliance';
const COUNTRIES = ['IN', 'US', 'GB', 'DE', 'JP', 'BR'];
const AVAILABILITY_COUNTRIES = [...COUNTRIES, 'AU', 'CA', 'FR', 'SG'];
const PER_COUNTRY_APPS = 20;
const here = dirname(fileURLToPath(import.meta.url));
const showcaseDir = process.env.AGENT_OUTPUT_DIR || join(here, '..', '..', 'showcase');
const telemetryFile = join(showcaseDir, 'telemetry.jsonl');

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

const css = `
body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;background:#f2f4f2;color:#17231f;line-height:1.6;margin:0}
.wrap{max-width:1080px;margin:0 auto;padding:28px 24px 48px}
h1{font-family:Georgia,serif;font-size:32px}h2{font-family:Georgia,serif;margin-top:36px}
code{background:#e7ece9;border:1px solid #d2dbd6;padding:1px 6px;border-radius:5px;color:#0b3530;font-size:13px}
table{width:100%;border-collapse:collapse;background:#fff;font-size:13px;margin:14px 0}
th,td{border:1px solid #d2dbd6;padding:7px 9px;text-align:left}th{background:#e7ece9}
.yes{color:#0e7665;font-weight:700}.no{color:#b3402f}
@media(max-width:640px){table{display:block;overflow-x:auto}}
`;

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  if (dryRun) {
    process.stdout.write(JSON.stringify({
      dryRun: true,
      plan: { agent: AGENT, org: ORG, appsPerCategory: PER_COUNTRY_APPS, countries: COUNTRIES, availabilityCountries: AVAILABILITY_COUNTRIES, estimatedCredits: '~1800', outputs: ['trustlens-compliance.md', 'trustlens-compliance.html', 'trustlens-compliance.csv'] }
    }, null, 2) + '\n');
    return;
  }

  const client = new PlayPulseClient({ agent: AGENT, apiKey: process.env.TRUSTLENS_COMPLIANCE_KEY || process.env.PLAYPULSE_API_KEY });
  const lines = [];
  const out = (l = '') => lines.push(l);
  out('# TrustLens compliance matrix');
  out('');
  out(`Generated: ${new Date().toISOString()} · ${COUNTRIES.length} countries deep-dived, availability across ${AVAILABILITY_COUNTRIES.length}`);
  out('');

  try {
    const before = await client.credits();
    out(`Balance before: ${before.balance} (plan ${before.plan})`);
    out('');

    // Discovery: top-free finance + health apps in the home storefront.
    const discovered = new Map();
    for (const category of ['FINANCE', 'HEALTH_AND_FITNESS']) {
      const body = await client.get('/apps', { collection: 'TOP_FREE', category, num: 100, country: 'IN', lang: 'en' });
      for (const item of (body.results || []).slice(0, PER_COUNTRY_APPS)) {
        if (item.appId && !discovered.has(item.appId)) discovered.set(item.appId, { appId: item.appId, title: item.title, category });
      }
    }
    const apps = [...discovered.values()];
    out(`Discovered ${apps.length} apps to audit.`);
    out('');

    // Per-app: availability (1cr for all countries) + per-country details/permissions/datasafety.
    const audited = await pool(apps, 6, async (app) => {
      const rec = { ...app, availableIn: [], byCountry: {} };
      try {
        const avail = await client.get(`/apps/${app.appId}/availability`, { countries: AVAILABILITY_COUNTRIES.join(','), lang: 'en' });
        // Wire shape: { appId, countries: { IN: { available, status }, ... } }
        rec.availableIn = Object.entries(avail.countries || {})
          .filter(([, v]) => v && v.available)
          .map(([code]) => code);
      } catch {
        // Unknown is not unavailable: mark it so reports never print 0/10
        // for a lookup that simply failed upstream.
        rec.availabilityUnknown = true;
      }
      for (const country of COUNTRIES) {
        if (rec.availableIn.length && !rec.availableIn.includes(country)) {
          rec.byCountry[country] = { available: false };
          continue;
        }
        try {
          const [details, perms, safety] = await Promise.all([
            client.get(`/apps/${app.appId}`, { country, lang: 'en', fields: 'title,score,ratings,developerId,genre' }),
            client.get(`/apps/${app.appId}/permissions`, { country, lang: 'en', short: true }),
            client.get(`/apps/${app.appId}/datasafety`, { country, lang: 'en' })
          ]);
          const permNames = Array.isArray(perms.results) ? perms.results : (perms.results?.permissions || []);
          rec.byCountry[country] = {
            available: true,
            score: details.score,
            permissions: permNames.length,
            topPermissions: permNames.filter((p) => typeof p === 'string').slice(0, 8),
            hasDataSafety: Boolean(safety && Object.keys(safety).length),
            safetyKeys: safety && typeof safety === 'object' ? Object.keys(safety.results || safety).slice(0, 6) : []
          };
        } catch {
          rec.byCountry[country] = { available: true, error: true };
        }
      }
      // Agent's own heuristic (documented, not PlayPulse's): permission load
      // + missing data-safety labels raise risk; storefront absence noted.
      const permAvg = Object.values(rec.byCountry).reduce((s, c) => s + (c.permissions || 0), 0) / Math.max(1, COUNTRIES.length);
      const missingSafety = Object.values(rec.byCountry).filter((c) => c.available && !c.hasDataSafety).length;
      rec.permAvg = Math.round(permAvg * 10) / 10;
      rec.risk = Math.round(permAvg + missingSafety * 5);
      client.flushTelemetry(telemetryFile);
      return rec;
    });

    const ranked = [...audited].sort((a, b) => b.risk - a.risk);
    out('## Risk ranking (agent heuristic: avg permissions + 5 × missing data-safety labels)');
    out('');
    out('| App | Risk | Avg permissions | Available in |');
    out('|---|---|---|---|');
    for (const a of ranked.slice(0, 20)) {
      out(`| ${escMd(a.title)} (\`${a.appId}\`) | ${a.risk} | ${a.permAvg} | ${a.availabilityUnknown ? 'unknown (lookup failed)' : `${a.availableIn.length}/${AVAILABILITY_COUNTRIES.length}`} |`);
    }
    out('');

    // Deep-dive the 15 highest-risk: export + 1-star paging themes.
    out('## Deep-dive: highest-risk apps (export + 1★ paging)');
    out('');
    const deepDives = [];
    for (const app of ranked.slice(0, 15)) {
      const low = [];
      let exportN = 0;
      let exportPct1 = null;
      try {
        const { rows } = await client.exportReviews(app.appId, { sort: 'newest', country: 'IN', lang: 'en' }, (row) => {
          exportN++;
          if (Number(row.score) === 1) low.push(row);
        });
        const all = exportN || 1;
        exportPct1 = Math.round((100 * low.length / all) * 10) / 10;
        void rows;
      } catch { /* reported below as unavailable */ }
      const paged = [];
      try {
        let token = null;
        for (let p = 0; p < 10; p++) {
          const page = await client.listReviews(app.appId, { score: 1, num: 100, sort: 'newest', country: 'IN', lang: 'en', ...(token ? { nextPaginationToken: token } : {}) });
          paged.push(...page.rows);
          token = page.nextPaginationToken;
          if (!token || page.rows.length === 0) break;
        }
      } catch { /* partial */ }
      const themes = keywordThemes(paged.length ? paged : low, 6);
      deepDives.push({ app, exportN, exportPct1, themes, pagedCount: paged.length });
      out(`### ${escMd(app.title)} — risk ${app.risk}`);
      out('');
      out(`Export sample: ${exportN} reviews (${exportPct1 ?? 'n/a'}% 1★). Paged 1★: ${paged.length} reviews. Themes: ${themes.map((t) => `\`${escMd(t.term)}\` ×${t.count}`).join(', ') || '—'}`);
      out('');
      client.flushTelemetry(telemetryFile);
    }

    out('## Method & limits');
    out('');
    out('- Risk score is TrustLens\'s own heuristic over PlayPulse data, not a PlayPulse rating.');
    out('- Permission counts use the short name-list mode; data-safety presence is structural (label returned or not), not a legal assessment.');
    out('- Availability is per-storefront at fetch time; a missing country can mean geo-restriction, not removal.');
    out('');
    const after = await client.credits();
    out('## Credits');
    out('');
    out(`Balance before: ${before.balance} → after: ${after.balance}; spent this run ≈ ${before.balance - after.balance} credits (plan ${after.plan}).`);

    mkdirSync(showcaseDir, { recursive: true });
    writeFileSync(join(showcaseDir, 'trustlens-compliance.md'), lines.join('\n') + '\n');
    const csv = [['appId', 'title', 'category', 'risk', 'permAvg', ...COUNTRIES.map((c) => `avail_${c}`)].join(',')];
    for (const a of audited) {
      csv.push([a.appId, `"${String(a.title || '').replace(/"/g, '""')}"`, a.category, a.risk, a.permAvg, ...COUNTRIES.map((c) => (a.availabilityUnknown ? '' : (a.byCountry[c]?.available ? 1 : 0)))].join(','));
    }
    writeFileSync(join(showcaseDir, 'trustlens-compliance.csv'), csv.join('\n') + '\n');

    const head = COUNTRIES.map((c) => `<th>${c}</th>`).join('');
    const bodyRows = ranked.map((a) => {
      const cells = COUNTRIES.map((c) => {
        const rec = a.byCountry[c];
        if (!rec?.available) return '<td class="no">—</td>';
        return `<td>${rec.permissions ?? '?'}<br><span class="yes">${rec.hasDataSafety ? 'safety✓' : 'no label'}</span></td>`;
      }).join('');
      return `<tr><td>${escMd(a.title)}<br><code>${a.appId}</code></td><td><b>${a.risk}</b></td>${cells}</tr>`;
    }).join('\n');
    const html = `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>TrustLens Compliance — matrix</title><style>${css}</style></head><body><div class="wrap">
<h1>TrustLens — compliance matrix</h1>
<p>${audited.length} finance/health apps × ${COUNTRIES.length} countries: availability, permission counts (short lists) and data-safety presence per storefront. Risk = avg permissions + 5 × missing-label countries (agent heuristic). Generated ${new Date().toISOString()}.</p>
<table><thead><tr><th>App</th><th>Risk</th>${head}</tr></thead><tbody>${bodyRows}</tbody></table>
<p>Cells show permission count + data-safety label presence where the app is available. Deep-dives, method and limits in <code>trustlens-compliance.md</code>; dataset in <code>trustlens-compliance.csv</code>.</p>
</div></body></html>`;
    writeFileSync(join(showcaseDir, 'trustlens-compliance.html'), html);
    void deepDives;
  } catch (err) {
    client.flushTelemetry(telemetryFile);
    if (err instanceof CreditsExhaustedError) {
      out('## Stopped: insufficient credits');
      out('');
      out(err.message);
      mkdirSync(showcaseDir, { recursive: true });
      writeFileSync(join(showcaseDir, 'trustlens-compliance.md'), lines.join('\n') + '\n');
      process.stderr.write(`${AGENT}: ${err.message}\n`);
      process.exitCode = 2;
      return;
    }
    if (err instanceof HttpError) {
      out(`## Failed: HTTP ${err.status} ${err.code || ''} — ${escMd(err.message)}`);
      mkdirSync(showcaseDir, { recursive: true });
      writeFileSync(join(showcaseDir, 'trustlens-compliance.md'), lines.join('\n') + '\n');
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
