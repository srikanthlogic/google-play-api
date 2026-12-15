'use strict';

import { renderKeyValues } from './output.js';

export function truncate(value, max = 80) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(0, max - 1))}…`;
}

function cell(value) {
  if (value === undefined || value === null) return '';
  if (typeof value === 'object') return truncate(JSON.stringify(value), 60);
  return String(value);
}

export function renderTable(headers, rows, maxWidths = []) {
  if (rows.length === 0) return '(no results)';
  const body = rows.map((row) => headers.map((_, index) => cell(row[index])));
  const widths = headers.map((header, index) => {
    const limit = maxWidths[index] ?? 40;
    const longest = body.reduce((max, row) => Math.max(max, row[index].length), 0);
    return Math.min(limit, Math.max(header.length, longest));
  });
  const line = (values) => values
    .map((value, index) => {
      const text = value.length > widths[index] ? `${value.slice(0, Math.max(0, widths[index] - 1))}…` : value;
      return text.padEnd(widths[index]);
    })
    .join('  ')
    .trimEnd();
  return [
    line(headers),
    line(widths.map((width) => '-'.repeat(width))),
    ...body.map(line)
  ].join('\n');
}

function appRows(apps) {
  return apps.map((app, index) => [
    index + 1,
    app?.appId,
    app?.title,
    app?.developer,
    app?.score,
    app?.installs
  ]);
}

export function renderAppList(apps) {
  return renderTable(
    ['#', 'App ID', 'Title', 'Developer', 'Score', 'Installs'],
    appRows(Array.isArray(apps) ? apps : []),
    [4, 34, 32, 22, 6, 14]
  );
}

export function renderAppDetail(app) {
  const rows = [
    ['App', app?.title],
    ['App ID', app?.appId],
    ['Developer', app?.developer],
    ['Score', app?.score ?? app?.scoreText],
    ['Ratings', app?.ratings],
    ['Installs', app?.installs],
    ['Version', app?.version],
    ['Updated', app?.updated],
    ['Price', app?.free ? 'Free' : (app?.priceText ?? app?.price)],
    ['Content rating', app?.contentRating],
    ['Categories', Array.isArray(app?.categories) ? app.categories.join(', ') : app?.genre],
    ['URL', app?.url]
  ].filter(([, value]) => value !== undefined && value !== null && value !== '');
  return renderKeyValues(rows);
}

export function reviewsFrom(payload) {
  const raw = payload?.results;
  if (Array.isArray(raw)) return { list: raw, next: undefined };
  if (Array.isArray(raw?.data)) return { list: raw.data, next: raw.nextPaginationToken };
  return { list: [], next: undefined };
}

export function renderReviews(payload) {
  const { list, next } = reviewsFrom(payload);
  const table = renderTable(
    ['#', 'Score', 'Date', 'Author', 'Review'],
    list.map((review, index) => [
      index + 1,
      review?.score,
      review?.date ? String(review.date).slice(0, 10) : '',
      review?.userName ?? review?.author,
      truncate(review?.text ?? review?.content, 70)
    ]),
    [4, 6, 10, 22, 70]
  );
  return next ? `${table}\nnextPaginationToken: ${next}` : table;
}

export function renderSuggest(payload) {
  const results = Array.isArray(payload?.results) ? payload.results : [];
  return renderTable(['#', 'Term'], results.map((entry, index) => [index + 1, entry?.term]), [4, 80]);
}

export function renderHistory(payload) {
  const snapshots = Array.isArray(payload?.snapshots) ? payload.snapshots : [];
  const table = renderTable(
    ['At', 'Version', 'Score', 'Ratings', 'Price'],
    snapshots.map((snapshot) => [
      snapshot?.at,
      snapshot?.version,
      snapshot?.score,
      snapshot?.ratings,
      snapshot?.priceText ?? snapshot?.price
    ]),
    [24, 14, 8, 10, 14]
  );
  const coverage = payload?.coverage;
  const lines = [table];
  if (coverage) {
    lines.push(`Coverage: ${coverage.snapshots ?? snapshots.length} snapshots; first ${coverage.firstObservation ?? 'unknown'}; last ${coverage.lastObservation ?? 'unknown'}`);
  }
  return lines.join('\n');
}

export function renderChanges(payload) {
  const changes = Array.isArray(payload?.changes) ? payload.changes : [];
  return renderTable(
    ['Field', 'From', 'To', 'At'],
    changes.map((change) => [
      change?.field,
      change?.from,
      change?.to,
      change?.at
    ]),
    [18, 28, 28, 24]
  );
}

export function renderAvailability(payload) {
  const countries = payload?.countries && typeof payload.countries === 'object' ? payload.countries : {};
  const rows = Object.entries(countries).map(([code, entry]) => [
    code,
    entry?.available === true ? 'yes' : entry?.available === false ? 'no' : '',
    entry?.status,
    entry?.message
  ]);
  return renderTable(['Country', 'Available', 'Status', 'Message'], rows, [8, 10, 14, 60]);
}

export function renderPermissions(payload) {
  const results = Array.isArray(payload?.results) ? payload.results : [];
  if (results.every((entry) => typeof entry === 'string')) {
    return results.join('\n') || '(no permissions)';
  }
  return renderTable(
    ['Type', 'Permission'],
    results.map((entry) => [entry?.type, entry?.permission ?? entry?.group]),
    [26, 80]
  );
}

export function renderDataSafety(payload) {
  const collected = Array.isArray(payload?.collectedData) ? payload.collectedData : [];
  const shared = Array.isArray(payload?.sharedData) ? payload.sharedData : [];
  const lines = [
    `Collected data: ${collected.length}`,
    `Shared data: ${shared.length}`
  ];
  if (payload?.privacyPolicyUrl) lines.push(`Privacy policy: ${payload.privacyPolicyUrl}`);
  const rows = [
    ...collected.map((entry) => ['collected', entry?.data, entry?.purpose, entry?.optional]),
    ...shared.map((entry) => ['shared', entry?.data, entry?.purpose, entry?.optional])
  ];
  lines.push(renderTable(['Kind', 'Data', 'Purpose', 'Optional'], rows, [10, 30, 40, 10]));
  return lines.join('\n');
}

export function renderBatch(payload) {
  const results = Array.isArray(payload?.results) ? payload.results : [];
  return renderTable(
    ['App ID', 'Status', 'Title', 'Error'],
    results.map((entry) => [
      entry?.appId,
      entry?.status,
      entry?.app?.title,
      entry?.error
    ]),
    [34, 10, 32, 50]
  );
}

export function renderDeveloperApps(payload) {
  const apps = Array.isArray(payload?.apps) ? payload.apps : [];
  return [`Developer: ${payload?.devId ?? ''}`, renderAppList(apps)].join('\n');
}

export function renderHealth(payload) {
  const breaker = payload?.breaker;
  const rows = [
    ['Status', payload?.status],
    ['Machine', payload?.machineId],
    ['Uptime', payload?.uptimeSec === undefined ? undefined : `${payload.uptimeSec}s`],
    ['Auth mode', payload?.auth?.mode],
    ['Storage', payload?.auth?.storage],
    ['Breaker', breaker?.state],
    ['Cache hit rate', payload?.cache?.hitRate],
    ['Probe', payload?.probe?.ok === undefined ? undefined : (payload.probe.ok ? 'ok' : 'failed')],
    ['Usage today', payload?.usageToday ? `${payload.usageToday.calls} calls / ${payload.usageToday.credits} credits` : undefined]
  ].filter(([, value]) => value !== undefined && value !== null && value !== '');
  return renderKeyValues(rows);
}

export function renderCategories(payload) {
  const results = Array.isArray(payload) ? payload : [];
  return results.join('\n') || '(no results)';
}

export function renderJson(payload) {
  return JSON.stringify(payload, null, 2);
}
