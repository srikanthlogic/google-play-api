'use strict';

/**
 * Performance baseline probe for the PlayPulse API.
 *
 *   PLAYPULSE_API_KEY=gpa_... node scripts/perf-probe.mjs [--out results.md]
 *   PLAYPULSE_BASE_URL=http://localhost:3000/v2 node scripts/perf-probe.mjs
 *
 * Measures cold/warm latency (X-Cache split), concurrency scaling, batch
 * concurrency sweep, and export throughput (TTFB + rows/sec). Costs a few
 * dozen credits against a keyed org; free endpoints where noted. Output is
 * a markdown table plus JSON lines to stdout for before/after diffing.
 */

const BASE = (process.env.PLAYPULSE_BASE_URL || 'https://gplayapiv2.fly.dev/v2').replace(/\/+$/, '');
const KEY = process.env.PLAYPULSE_API_KEY || '';

async function timed(label, fn) {
  const started = Date.now();
  try {
    const { status, headers } = await fn();
    return { label, ms: Date.now() - started, status, cache: headers?.get('x-cache') || '-', credits: headers?.get('x-credits-charged') ?? '-' };
  } catch (err) {
    return { label, ms: Date.now() - started, status: 0, cache: '-', credits: '-', error: err.name };
  }
}

async function get(path) {
  const res = await fetch(BASE + path, {
    headers: { accept: 'application/json', ...(KEY ? { authorization: `Bearer ${KEY}` } : {}) },
    signal: AbortSignal.timeout(120000)
  });
  await res.arrayBuffer();
  return res;
}

async function post(path, body) {
  const res = await fetch(BASE + path, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json', ...(KEY ? { authorization: `Bearer ${KEY}` } : {}) },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(180000)
  });
  await res.arrayBuffer();
  return res;
}

async function exportProbe(appId, maxRows) {
  const started = Date.now();
  const res = await fetch(`${BASE}/apps/${appId}/reviews/export?sort=newest`, {
    headers: { accept: 'application/x-ndjson', ...(KEY ? { authorization: `Bearer ${KEY}` } : {}) },
    signal: AbortSignal.timeout(300000)
  });
  const ttfb = Date.now() - started;
  let rows = 0;
  let bytes = 0;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  while (rows < maxRows) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.length;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop();
    rows += lines.filter((l) => l.trim()).length;
  }
  await reader.cancel().catch(() => {});
  const totalMs = Date.now() - started;
  return {
    label: `export ${appId} (first ${maxRows} rows)`,
    ms: totalMs,
    status: res.status,
    cache: '-',
    credits: res.headers.get('x-credits-charged') ?? '-',
    ttfbMs: ttfb,
    rows,
    bytes,
    rowsPerSec: Math.round((rows / totalMs) * 1000)
  };
}

async function main() {
  const results = [];
  const apps = ['com.phonepe.app', 'com.flipkart.android', 'com.practo.fabric', 'com.google.android.apps.nbu.paisa.user', 'com.navimoviesapp'];
  const appIds = ['com.phonepe.app', 'com.flipkart.android', 'com.practo.fabric', 'com.google.android.apps.nbu.paisa.user', 'com.naviapp', 'com.meesho.supply', 'in.startv.hotstar', 'com.amazon.mshop.android', 'com.google.android.gm', 'com.whatsapp'];

  for (const round of ['cold-ish', 'warm']) {
    for (const appId of apps.slice(0, 3)) {
      results.push(await timed(`details ${round} ${appId}`, () => get(`/apps/${appId}?country=IN&lang=en`)));
    }
  }
  results.push(await timed('reviews score=1 num=50', () => get('/apps/com.phonepe.app/reviews?score=1&num=50&country=IN&lang=en')));
  results.push(await timed('reviews score=1 num=50 (warm)', () => get('/apps/com.phonepe.app/reviews?score=1&num=50&country=IN&lang=en')));
  results.push(await timed('search spot', () => get('/apps/search?q=spotify&pageSize=20')));
  results.push(await timed('list TOP_FREE FINANCE', () => get('/apps?collection=TOP_FREE&category=FINANCE&num=30&country=IN')));
  results.push(await timed('similar phonepe', () => get('/apps/com.phonepe.app/similar?country=IN')));

  // concurrency: 20 distinct detail calls at once
  {
    const started = Date.now();
    const settled = await Promise.allSettled(appIds.concat(appIds).map((id) => get(`/apps/${id}?country=US&lang=en`)));
    const ms = Date.now() - started;
    const ok = settled.filter((s) => s.status === 'fulfilled' && s.value.status === 200).length;
    results.push({ label: 'concurrency 20× details (2 rounds of 10 apps)', ms, status: ok === 20 ? 200 : 0, cache: '-', credits: '-', note: `${ok}/20 ok` });
  }

  // batch concurrency sweep (explicit values; cost = 20 apps each)
  for (const concurrency of [1, 3, 5, 10]) {
    results.push(await timed(`batch 20 apps concurrency=${concurrency}`, () => post('/apps/batch', { appIds, concurrency })));
  }

  results.push(await exportProbe('com.flipkart.android', 2000));

  const lines = ['# Perf probe results', '', `Base: ${BASE}`, `Generated: ${new Date().toISOString()}`, '', '| Scenario | ms | Status | X-Cache | Credits | Extra |', '|---|---|---|---|---|---|'];
  for (const r of results) {
    const extra = r.error || r.note || (r.rowsPerSec ? `TTFB ${r.ttfbMs}ms, ${r.rows} rows, ${r.rowsPerSec} rows/s` : '');
    lines.push(`| ${r.label} | ${r.ms} | ${r.status} | ${r.cache} | ${r.credits} | ${extra} |`);
  }
  const md = lines.join('\n') + '\n';
  process.stdout.write(md);
  process.stdout.write('\nJSON:\n' + JSON.stringify(results) + '\n');
  const outIdx = process.argv.indexOf('--out');
  if (outIdx >= 0) {
    const { writeFileSync } = await import('node:fs');
    writeFileSync(process.argv[outIdx + 1], md);
  }
}

main().catch((err) => {
  process.stderr.write(`perf-probe failed: ${err.message}\n`);
  process.exitCode = 1;
});
