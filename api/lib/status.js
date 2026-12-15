'use strict';

/**
 * G4 (#153): public status surface.
 *
 * Backed by the same C5 health report the operator console uses, but rendered
 * down to what a customer needs: is the API up, is the upstream scraper
 * reachable, and is anything degraded. Internal counters (cache hit rates,
 * machine id, breaker trip counts) never leave the process here.
 *
 * The live probe costs one upstream fetch, so the view is memoised briefly —
 * a status page must not become an upstream load generator.
 */

import { buildHealthReport } from './health.js';

const PROBE_TTL_MS = 15_000;
let cache = { at: 0, view: null };

/** Map a health report to the public status view. Pure and unit-testable. */
export function buildStatusView (report, { now = new Date(), incident } = {}) {
  const probe = report?.probe || null;
  const breakerOpen = report?.breaker?.state === 'open';
  const upstreamDown = probe ? probe.ok === false : false;
  const auth = report?.auth || null;

  const components = [
    { name: 'API', status: 'operational' },
    {
      name: 'Upstream scraper',
      status: upstreamDown ? 'outage' : (breakerOpen ? 'degraded' : 'operational')
    }
  ];
  const storageOff = auth?.storage === 'off';
  if ((report && Object.hasOwn(report, 'usageToday')) || typeof auth?.storage === 'string') {
    const storageOperational = !storageOff && report?.usageToday !== null && report?.usageToday !== undefined;
    components.push({
      name: 'Storage',
      status: storageOperational ? 'operational' : 'degraded'
    });
  }
  if (auth) {
    components.push({
      name: 'Auth',
      status: auth.enforced ? 'operational' : 'degraded'
    });
  }

  // Storage-off and unenforced auth are degraded components, so the page must
  // not claim "All systems operational" while /v2 auth/metering are standing
  // down. Any non-operational component degrades the overall view.
  const degraded = report?.status === 'degraded' || breakerOpen || upstreamDown ||
    components.some((c) => c.status !== 'operational');

  const view = {
    status: degraded ? 'degraded' : 'ok',
    checkedAt: now.toISOString(),
    probe: probe ? { ok: probe.ok === true } : null,
    components,
    incidents: incident ? [{ title: incident, status: 'investigating' }] : []
  };
  if (auth) {
    view.auth = {
      mode: auth.mode,
      storage: auth.storage,
      workosConfigured: auth.workosConfigured,
      adminConfigured: auth.adminConfigured
    };
  }
  return view;
}

const escapeHtml = (value) => String(value)
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

/** Render the public page. Pure so the HTML can be asserted without a server. */
export function renderStatusPage (view) {
  const ok = view.status === 'ok';
  const rows = view.components.map((c) => `
        <tr>
          <th scope="row">${escapeHtml(c.name)}</th>
          <td><span class="dot ${escapeHtml(c.status)}" aria-hidden="true"></span>${escapeHtml(c.status)}</td>
        </tr>`).join('');
  const incidents = view.incidents.length
    ? `<ul>${view.incidents.map((i) => `<li><strong>${escapeHtml(i.title)}</strong> (${escapeHtml(i.status)})</li>`).join('')}</ul>`
    : '<p class="muted">No active incidents.</p>';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="refresh" content="30">
  <title>PlayPulse status — ${ok ? 'operational' : 'degraded'}</title>
  <link rel="stylesheet" href="/docs/css/style.css">
</head>
<body class="status-page">
  <main>
    <h1>PlayPulse status</h1>
    <p class="status-banner ${ok ? 'ok' : 'degraded'}">
      <strong>${ok ? 'All systems operational' : 'Degraded performance'}</strong>
      <span class="muted">checked ${escapeHtml(view.checkedAt)}</span>
    </p>
    <table class="status-table">
      <thead><tr><th scope="col">Component</th><th scope="col">Status</th></tr></thead>
      <tbody>${rows}
      </tbody>
    </table>
    <h2>Incidents</h2>
    ${incidents}
    <p class="muted">Machine-readable: <a href="/status.json">/status.json</a>. This page refreshes every 30 seconds.</p>
  </main>
</body>
</html>`;
}

/**
 * Build the status view, memoising the probe for PROBE_TTL_MS. `force` bypasses
 * the memo (used by tests); `incident` is an optional operator-authored note.
 */
export async function getStatusView ({ force = false, now = new Date(), incident } = {}) {
  if (!force && cache.view && Date.now() - cache.at < PROBE_TTL_MS) {
    return { ...cache.view, checkedAt: now.toISOString() };
  }
  const report = await buildHealthReport({ probe: true });
  const view = buildStatusView(report, { now, incident });
  cache = { at: Date.now(), view };
  return view;
}

/** Test helper: drop the memoised view. */
export function resetStatusCache () {
  cache = { at: 0, view: null };
}

const incidentNote = () => process.env.STATUS_INCIDENT || undefined;

export async function statusJsonHandler (req, res, next) {
  try {
    res.json(await getStatusView({ incident: incidentNote() }));
  } catch (err) {
    next(err);
  }
}

export async function statusPageHandler (req, res, next) {
  try {
    const view = await getStatusView({ incident: incidentNote() });
    res.status(view.status === 'ok' ? 200 : 503)
      .type('text/html; charset=utf-8')
      .send(renderStatusPage(view));
  } catch (err) {
    next(err);
  }
}

export default statusPageHandler;
