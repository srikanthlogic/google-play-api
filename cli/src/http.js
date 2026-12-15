'use strict';

import { randomUUID } from 'node:crypto';
import { DEFAULT_TIMEOUT_MS } from './config.js';
import { CliError, ProblemError, parseProblemBody } from './errors.js';
import { EXIT_CODES } from './exitCodes.js';
import { USER_AGENT } from './version.js';

/**
 * Join the API base with an endpoint and append query values. `undefined` and
 * `null` values are omitted; arrays repeat the parameter.
 */
export function buildUrl(baseUrl, endpoint, query) {
  const path = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  const url = new URL(/^https?:\/\//i.test(endpoint) ? endpoint : `${baseUrl}${path}`);
  for (const [name, value] of Object.entries(query ?? {})) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item !== undefined && item !== null) url.searchParams.append(name, String(item));
      }
    } else {
      url.searchParams.set(name, String(value));
    }
  }
  return url.toString();
}

function applyHeaders(target, source) {
  if (!source) return;
  if (typeof source.forEach === 'function') {
    source.forEach((value, name) => target.set(name, value));
    return;
  }
  for (const [name, value] of Object.entries(source)) {
    if (value !== undefined && value !== null) target.set(name, String(value));
  }
}

export function formatDuration(ms) {
  if (ms < 1000) return `${ms}ms`;
  const seconds = ms / 1000;
  return `${Number.isInteger(seconds) ? seconds : seconds.toFixed(1)}s`;
}

function abortMessage(error, { timeoutSignal, timeoutMs }) {
  if (timeoutSignal?.aborted) return `Request timed out after ${formatDuration(timeoutMs)}.`;
  if (error?.name === 'TimeoutError') return `Request timed out after ${formatDuration(timeoutMs)}.`;
  return undefined;
}

function parseSuccessBody(text, contentType) {
  if (!text) return null;
  const wantsJson = String(contentType || '').toLowerCase().includes('json');
  const start = text.trimStart();
  const looksJson = start.startsWith('{') || start.startsWith('[');
  if (wantsJson || looksJson) {
    try {
      return JSON.parse(text);
    } catch {
      throw new CliError('The API returned a response that is not valid JSON.');
    }
  }
  return text;
}

/**
 * Minimal fetch wrapper. It intentionally performs exactly one request: retries
 * are the caller's decision, especially for non-idempotent calls.
 */
export class HttpClient {
  constructor({
    baseUrl,
    apiKey,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    headers,
    fetchImpl = globalThis.fetch,
    userAgent = USER_AGENT
  } = {}) {
    if (typeof fetchImpl !== 'function') {
      throw new CliError('No fetch implementation is available (Node 22 or newer is required).');
    }
    this.baseUrl = baseUrl;
    this.apiKey = apiKey;
    this.timeoutMs = timeoutMs;
    this.headers = headers ?? {};
    this.fetchImpl = fetchImpl;
    this.userAgent = userAgent;
  }

  /**
   * @param {string} endpoint Path beginning with `/` (or an absolute URL).
   * @param {{
   *   method?: string,
   *   query?: object,
   *   headers?: object|Headers,
   *   body?: unknown,
   *   responseType?: 'json'|'text',
   *   idempotencyKey?: string|null,
   *   requestId?: string,
   *   signal?: AbortSignal
   * }} [options]
   */
  async request(endpoint, options = {}) {
    const {
      query,
      body,
      responseType = 'json',
      idempotencyKey,
      requestId,
      signal,
      headers: requestHeaders
    } = options;
    const method = String(options.method || 'GET').toUpperCase();
    const url = buildUrl(this.baseUrl, endpoint, query);

    const headers = new Headers();
    headers.set('Accept', 'application/json');
    headers.set('User-Agent', this.userAgent);
    applyHeaders(headers, this.headers);
    if (this.apiKey) headers.set('Authorization', `Bearer ${this.apiKey}`);

    let payload;
    if (body !== undefined) {
      if (typeof body === 'string' || body instanceof Uint8Array) {
        payload = body;
      } else {
        payload = JSON.stringify(body);
        if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
      }
    }

    const sentRequestId = requestId || headers.get('x-request-id') || randomUUID();
    if (!headers.has('X-Request-Id')) headers.set('X-Request-Id', sentRequestId);

    if (!headers.has('Idempotency-Key') && idempotencyKey !== null) {
      const key = idempotencyKey || (method === 'POST' ? randomUUID() : undefined);
      if (key) headers.set('Idempotency-Key', key);
    }

    applyHeaders(headers, requestHeaders);

    const timeoutSignal = AbortSignal.timeout(this.timeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;

    let response;
    try {
      response = await this.fetchImpl(url, {
        method,
        headers,
        body: payload,
        signal: combined
      });
    } catch (error) {
      const timeout = abortMessage(error, { timeoutSignal, timeoutMs: this.timeoutMs });
      if (timeout) throw new CliError(timeout, { exitCode: EXIT_CODES.NETWORK, cause: error });
      if (signal?.aborted) throw new CliError('Request cancelled.', { exitCode: EXIT_CODES.NETWORK, cause: error });
      throw new CliError(`Network request failed: ${error?.message || error}`, { exitCode: EXIT_CODES.NETWORK, cause: error });
    }

    let text;
    try {
      text = await response.text();
    } catch (error) {
      const timeout = abortMessage(error, { timeoutSignal, timeoutMs: this.timeoutMs });
      if (timeout) throw new CliError(timeout, { exitCode: EXIT_CODES.NETWORK, cause: error });
      throw new CliError(`Could not read the API response: ${error?.message || error}`, { exitCode: EXIT_CODES.NETWORK, cause: error });
    }

    const responseRequestId = response.headers?.get?.('x-request-id') || sentRequestId;
    const creditsHeader = response.headers?.get?.('x-credits-charged');
    const creditsCharged = creditsHeader !== null && creditsHeader !== undefined && /^-?\d+$/.test(creditsHeader)
      ? Number(creditsHeader)
      : null;
    const success = (response.status >= 200 && response.status < 300) || response.status === 304;

    if (!success) {
      const problem = parseProblemBody(text, { status: response.status, headers: response.headers });
      if (!problem.requestId) problem.requestId = responseRequestId;
      throw new ProblemError(problem);
    }

    const data = response.status === 304
      ? null
      : responseType === 'text'
        ? text
        : parseSuccessBody(text, response.headers?.get?.('content-type'));

    return {
      status: response.status,
      headers: response.headers,
      data,
      requestId: responseRequestId,
      creditsCharged
    };
  }
}
