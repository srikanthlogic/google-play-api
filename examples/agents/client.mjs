'use strict';

/**
 * Shared PlayPulse client for the demo agents.
 *
 * Encodes the agent contract from /llms.txt:
 *  - 402 (insufficient credits) is terminal: throw, never retry-loop.
 *  - 429/504 honour Retry-After with bounded backoff.
 *  - POSTs carry an Idempotency-Key so a retry is charged once.
 *  - 400/401/403/404 are never retried unchanged.
 * Every attempt is recorded as telemetry (status, latency, credits
 * charged from X-Credits-Charged) for the observability showcase.
 */

import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import crypto from 'node:crypto';

export class CreditsExhaustedError extends Error {
  constructor(problem) {
    super(`insufficient credits: ${problem?.detail || 'top up the demo org'}`);
    this.name = 'CreditsExhaustedError';
    this.code = 'INSUFFICIENT_CREDITS';
    this.problem = problem;
  }
}

export class HttpError extends Error {
  constructor(status, problem) {
    super(`HTTP ${status}: ${problem?.detail || problem?.title || 'request failed'}`);
    this.name = 'HttpError';
    this.status = status;
    this.code = problem?.code || null;
    this.problem = problem;
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class PlayPulseClient {
  constructor({ agent, apiKey, baseUrl, maxRetries = 3 } = {}) {
    this.agent = agent || 'demo-agent';
    this.apiKey = apiKey || null;
    this.baseUrl = (baseUrl || process.env.PLAYPULSE_BASE_URL || 'https://gplayapiv2.fly.dev/v2').replace(/\/+$/, '');
    this.maxRetries = maxRetries;
    this.telemetry = [];
    this._flushed = 0;
  }

  record(entry) {
    this.telemetry.push({ ts: new Date().toISOString(), agent: this.agent, ...entry });
  }

  flushTelemetry(file) {
    // Incremental: appends only rows since the last flush, so long agents
    // can flush periodically and a killed run never loses its telemetry.
    if (!file || this.telemetry.length <= this._flushed) return;
    mkdirSync(dirname(file), { recursive: true });
    const lines = this.telemetry.slice(this._flushed).map((row) => JSON.stringify(row)).join('\n') + '\n';
    appendFileSync(file, lines);
    this._flushed = this.telemetry.length;
  }

  summary() {
    const credits = this.telemetry.reduce((sum, row) => sum + (row.credits || 0), 0);
    const latencies = this.telemetry.map((row) => row.latencyMs).sort((a, b) => a - b);
    const pick = (p) => (latencies.length ? latencies[Math.min(latencies.length - 1, Math.floor(p * latencies.length))] : null);
    return {
      attempts: this.telemetry.length,
      creditsCharged: credits,
      errors: this.telemetry.filter((row) => row.status >= 400 || row.status === 0).length,
      retries: this.telemetry.filter((row) => row.attempt > 1).length,
      latencyMs: { p50: pick(0.5), p95: pick(0.95), max: latencies.length ? latencies[latencies.length - 1] : null }
    };
  }

  async request(method, path, { params, body } = {}) {
    const url = new URL(this.baseUrl + path);
    for (const [key, value] of Object.entries(params || {})) {
      if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
    }
    const paramKeys = [...url.searchParams.keys()].join(',');
    const idempotencyKey = method === 'POST' ? crypto.randomUUID() : null;

    for (let attempt = 1; attempt <= this.maxRetries + 1; attempt++) {
      const started = Date.now();
      let res;
      try {
        res = await fetch(url, {
          method,
          headers: {
            accept: 'application/json',
            ...(this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {}),
            ...(body ? { 'content-type': 'application/json' } : {}),
            ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {})
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
          signal: AbortSignal.timeout(45000)
        });
      } catch (err) {
        this.record({ method, path: `${url.pathname}?${paramKeys}`, status: 0, latencyMs: Date.now() - started, credits: null, attempt, error: err.name });
        if (attempt <= this.maxRetries) {
          await sleep(Math.min(500 * 2 ** (attempt - 1), 4000));
          continue;
        }
        throw err;
      }

      const latencyMs = Date.now() - started;
      const creditsHeader = res.headers.get('x-credits-charged');
      const credits = creditsHeader === null ? null : Number(creditsHeader);
      this.record({ method, path: `${url.pathname}?${paramKeys}`, status: res.status, latencyMs, credits, attempt });

      if (res.ok) {
        const text = await res.text();
        return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
      }

      let problem = null;
      try { problem = await res.json(); } catch { problem = null; }

      if (res.status === 402) throw new CreditsExhaustedError(problem);
      const retryAfter = Number(res.headers.get('retry-after') || 0);
      if ((res.status === 429 || res.status === 504) && attempt <= this.maxRetries) {
        const waitMs = Math.min(Math.max(retryAfter * 1000, 500 * 2 ** (attempt - 1)), 10000);
        await sleep(waitMs);
        continue;
      }
      throw new HttpError(res.status, problem);
    }
    throw new Error('unreachable: retry loop exhausted');
  }

  async get(path, params) {
    return (await this.request('GET', path, { params })).body;
  }

  credits() {
    return this.get('/me/credits');
  }

  /** Paged reviews: the wire shape is { results: { data, nextPaginationToken } }. */
  async listReviews(appId, params = {}) {
    const body = await this.get(`/apps/${appId}/reviews`, params);
    const rows = body?.results?.data ?? (Array.isArray(body?.results) ? body.results : []);
    return { rows, nextPaginationToken: body?.results?.nextPaginationToken || null };
  }

  /** Streaming NDJSON export. Memory-light: rows are handed off one at a time. */
  async exportReviews(appId, params = {}, onRow) {
    const url = new URL(`${this.baseUrl}/apps/${appId}/reviews/export`);
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
    }
    const started = Date.now();
    const res = await fetch(url, {
      headers: {
        accept: 'application/x-ndjson',
        ...(this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {})
      },
      signal: AbortSignal.timeout(300000)
    });
    const creditsHeader = res.headers.get('x-credits-charged');
    if (!res.ok) {
      let problem = null;
      try { problem = await res.json(); } catch { problem = null; }
      this.record({ method: 'GET', path: url.pathname, status: res.status, latencyMs: Date.now() - started, credits: creditsHeader ? Number(creditsHeader) : null, attempt: 1 });
      if (res.status === 402) throw new CreditsExhaustedError(problem);
      throw new HttpError(res.status, problem);
    }
    let rows = 0;
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const handleLine = (line) => {
      if (!line.trim()) return;
      const row = JSON.parse(line);
      rows++;
      if (onRow) onRow(row);
    };
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) handleLine(line);
    }
    if (buffer.trim()) handleLine(buffer);
    this.record({ method: 'GET', path: url.pathname, status: res.status, latencyMs: Date.now() - started, credits: creditsHeader ? Number(creditsHeader) : null, attempt: 1, rows });
    return { rows, cap: res.headers.get('x-export-cap') };
  }
}

/* ---------- small shared helpers for the agents ---------- */

// English + Hinglish (Hindi in Latin script) function words. Content words
// that are themselves complaint signals (paisa, kharab, band, ...) stay.
const STOPWORDS = new Set(('a an and are as at be been but by can could did do does dont for from had has have how i im is it its just like me more my not of on or so that the their them then there these they this to too up very was we what when why will with you your app application this that with have really please use using used get got one make' +
  ' hai hain tha thi the mera meri mere aap aapka aapki aapke ka ki ke mein ne ko se aur bhi raha rahi rahe ho nahi kya kab yeh woh isne bahut bohot bilkul kuch kabhi wala wali wale kar karna diya gaya hua upar neeche andar').split(' ').filter(Boolean));

export function keywordThemes(reviews, limit = 10) {
  const counts = new Map();
  const bump = (term) => counts.set(term, (counts.get(term) || 0) + 1);
  for (const review of reviews) {
    const words = String(review.text || '').toLowerCase().match(/[a-z][a-z']+/g) || [];
    const kept = words.filter((w) => w.length > 2 && !STOPWORDS.has(w));
    for (const w of kept) bump(w);
    for (let i = 0; i + 1 < kept.length; i++) bump(`${kept[i]} ${kept[i + 1]}`);
  }
  return [...counts.entries()]
    .filter(([, count]) => count >= 2)
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([term, count]) => ({ term, count }));
}

export function truncate(text, max = 160) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  return clean.length > max ? clean.slice(0, max - 1) + '…' : clean;
}

export function escMd(text) {
  return String(text ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
}

export function topBy(items, key, limit = 5) {
  return [...items].sort((a, b) => (b[key] || 0) - (a[key] || 0)).slice(0, limit);
}
