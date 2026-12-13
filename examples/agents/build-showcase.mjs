'use strict';

/**
 * Renders one agent's markdown report into a standalone showcase page
 * (index.html) for that customer's own repo / GitHub Pages site.
 * Self-contained: inline CSS in the PlayPulse theme, no external assets.
 *
 * Usage:
 *   node examples/agents/build-showcase.mjs \
 *     --report examples/showcase/sentiment-watch-acme.md \
 *     --agent sentiment-watch --org acme-fintech-support \
 *     --title "Acme Fintech Support — Sentiment Watch" \
 *     --out /path/to/customer-repo/index.html
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const showcaseDir = join(here, '..', 'showcase');

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : null;
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function inline(s) {
  let out = esc(s);
  out = out.replace(/`([^`]+)`/g, '<code>$1</code>');
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2">$1</a>');
  return out;
}

function mdToHtml(md) {
  const lines = md.split('\n');
  const html = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.startsWith('|')) {
      const rows = [];
      while (i < lines.length && lines[i].startsWith('|')) {
        if (!/^\|[\s|:-]+\|$/.test(lines[i])) {
          rows.push(lines[i].split('|').slice(1, -1).map((c) => c.trim()));
        }
        i++;
      }
      if (rows.length) {
        const [head, ...body] = rows;
        html.push('<table><thead><tr>' + head.map((c) => `<th>${inline(c)}</th>`).join('') + '</tr></thead><tbody>');
        for (const row of body) html.push('<tr>' + row.map((c) => `<td>${inline(c)}</td>`).join('') + '</tr>');
        html.push('</tbody></table>');
      }
      continue;
    }
    if (line.startsWith('- ')) {
      html.push('<ul>');
      while (i < lines.length && lines[i].startsWith('- ')) {
        html.push(`<li>${inline(lines[i].slice(2))}</li>`);
        i++;
      }
      html.push('</ul>');
      continue;
    }
    if (line.startsWith('> ')) {
      html.push(`<blockquote>${inline(line.slice(2))}</blockquote>`);
      i++;
      continue;
    }
    if (/^---+$/.test(line.trim())) { html.push('<hr>'); i++; continue; }
    if (line.startsWith('### ')) { html.push(`<h3>${inline(line.slice(4))}</h3>`); i++; continue; }
    if (line.startsWith('## ')) { html.push(`<h2>${inline(line.slice(3))}</h2>`); i++; continue; }
    if (line.startsWith('# ')) { html.push(`<h1>${inline(line.slice(2))}</h1>`); i++; continue; }
    if (!line.trim()) { i++; continue; }
    const para = [line];
    i++;
    while (i < lines.length && lines[i].trim() && !/^(#|\||- |> |---+$)/.test(lines[i])) {
      para.push(lines[i]);
      i++;
    }
    html.push(`<p>${inline(para.join(' '))}</p>`);
  }
  return html.join('\n');
}

function telemetryStats(agent) {
  let rows = [];
  try {
    rows = readFileSync(join(showcaseDir, 'telemetry.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.agent === agent);
  } catch { rows = []; }
  const credits = rows.reduce((sum, r) => sum + (r.credits || 0), 0);
  const lat = rows.map((r) => r.latencyMs).sort((a, b) => a - b);
  const pick = (p) => (lat.length ? lat[Math.min(lat.length - 1, Math.floor(p * lat.length))] : null);
  return { attempts: rows.length, credits, p50: pick(0.5), p95: pick(0.95), errors: rows.filter((r) => r.status >= 400 || r.status === 0).length };
}

const CSS = `
:root{--paper:#f2f4f2;--ink:#17231f;--muted:#5a6a64;--line:#d2dbd6;--signal:#0e7665;--deep:#0b3530;--card:#fff}
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;background:var(--paper);color:var(--ink);line-height:1.65}
.wrap{max-width:880px;margin:0 auto;padding:0 24px 48px}
header{border-bottom:1px solid var(--line);padding:22px 0 14px;margin-bottom:30px}
.brand{font-family:Georgia,serif;font-size:22px;font-weight:700}.brand span{color:var(--signal)}
.sub{color:var(--muted);font-size:14px;margin-top:2px}
h1{font-family:Georgia,serif;font-size:34px;line-height:1.2;margin:0 0 14px}
h2{font-family:Georgia,serif;font-size:23px;margin:38px 0 10px}
h3{font-size:16px;margin:22px 0 8px}
p{margin:10px 0}code{font-family:ui-monospace,Menlo,monospace;font-size:13px;background:#e7ece9;border:1px solid var(--line);padding:1px 6px;border-radius:5px;color:var(--deep)}
a{color:var(--signal)}
table{width:100%;border-collapse:collapse;margin:16px 0;font-size:14px;background:var(--card)}
th,td{border:1px solid var(--line);padding:9px 12px;text-align:left;vertical-align:top}
th{background:#e7ece9}
ul,ol{margin:10px 0 10px 22px}li{margin:6px 0}
blockquote{border-left:3px solid var(--signal);background:var(--card);padding:12px 16px;margin:16px 0;color:var(--ink)}
hr{border:none;border-top:1px solid var(--line);margin:32px 0}
.stats{display:flex;gap:10px;flex-wrap:wrap;margin:18px 0 6px}
.stat{background:var(--deep);color:#e8f1ed;border-radius:10px;padding:12px 18px;font-size:14px}
.stat b{display:block;font-size:20px;color:#fff}
footer{border-top:1px solid var(--line);margin-top:44px;padding-top:16px;color:var(--muted);font-size:13px}
@media(max-width:640px){table{display:block;overflow-x:auto}h1{font-size:27px}}
`;

function main() {
  const report = arg('report');
  const out = arg('out');
  const title = arg('title') || 'Agent showcase';
  const agent = arg('agent') || '';
  const org = arg('org') || '';
  if (!report || !out) {
    process.stderr.write('usage: build-showcase.mjs --report <md> --out <html> [--agent <name>] [--org <org>] [--title <text>]\n');
    process.exitCode = 2;
    return;
  }
  const md = readFileSync(report, 'utf8');
  const stats = telemetryStats(agent);
  const statsHtml = stats.attempts
    ? `<div class="stats"><div class="stat"><b>${stats.attempts}</b>API attempts</div><div class="stat"><b>${stats.credits}</b>credits spent</div><div class="stat"><b>${stats.p50}ms</b>median latency</div><div class="stat"><b>${stats.p95}ms</b>p95 latency</div><div class="stat"><b>${stats.errors}</b>errors (retries logged)</div></div>`
    : '';
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${esc(title)} — built by a PlayPulse agent</title>
<meta name="description" content="${esc(title)}: a customer agent built on the PlayPulse Google Play sentiment API, with its live run report." />
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='14' fill='%230b3530'/%3E%3Cpolyline points='8,36 22,36 28,20 36,48 42,36 56,36' fill='none' stroke='%2335b08f' stroke-width='5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E" />
<style>${CSS}</style>
</head>
<body>
<div class="wrap">
<header>
<div class="brand">Play<span>Pulse</span></div>
<div class="sub">${esc(title)}${org ? ` · demo customer org <code>${esc(org)}</code>` : ''} · generated by an agent from live Google Play data</div>
</header>
${statsHtml}
<main>
${mdToHtml(md)}
</main>
<footer>
Built with the <a href="https://gplayapiv2.fly.dev/">PlayPulse Google Play sentiment API</a> · agent source in this repository · run telemetry in telemetry.jsonl · PlayPulse is an independent project, not affiliated with Google.
</footer>
</div>
</body>
</html>
`;
  writeFileSync(out, html);
  process.stdout.write(`showcase: ${out}\n`);
}

main();
