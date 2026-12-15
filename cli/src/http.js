'use strict';

import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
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

function parseLooseBody(text) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function isSuccess(status) {
  return (status >= 200 && status < 300) || status === 304;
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

  _prepare(endpoint, options = {}) {
    const {
      query,
      body,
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

    const controller = new AbortController();
    const state = { timedOut: false };
    // The timer must stay referenced: an unref'd timer lets the event loop
    // drain before the timeout fires when fetch holds no I/O handle, so the
    // pending request is cancelled instead of failing with a typed timeout.
    const timer = setTimeout(() => {
      state.timedOut = true;
      controller.abort();
    }, this.timeoutMs);

    const combined = signal && AbortSignal.any
      ? AbortSignal.any([signal, controller.signal])
      : controller.signal;

    return {
      url,
      init: { method, headers, body: payload, signal: combined },
      sentRequestId,
      signal,
      state,
      timer
    };
  }

  _fetchError(error, prepared) {
    if (prepared.state.timedOut) {
      return new CliError(`Request timed out after ${formatDuration(this.timeoutMs)}.`, {
        exitCode: EXIT_CODES.NETWORK,
        cause: error
      });
    }
    if (prepared.signal?.aborted) {
      return new CliError('Request cancelled.', { exitCode: EXIT_CODES.NETWORK, cause: error });
    }
    return new CliError(`Network request failed: ${error?.message || error}`, {
      exitCode: EXIT_CODES.NETWORK,
      cause: error
    });
  }

  _meta(response, sentRequestId) {
    const requestId = response.headers?.get?.('x-request-id') || sentRequestId;
    const creditsHeader = response.headers?.get?.('x-credits-charged');
    const creditsCharged = creditsHeader !== null && creditsHeader !== undefined && /^-?\d+$/.test(creditsHeader)
      ? Number(creditsHeader)
      : null;
    return { requestId, creditsCharged };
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
   *   signal?: AbortSignal,
   *   throwOnError?: boolean
   * }} [options]
   */
  async request(endpoint, options = {}) {
    const { responseType = 'json', throwOnError = true } = options;
    const prepared = this._prepare(endpoint, options);
    let response;
    try {
      response = await this.fetchImpl(prepared.url, prepared.init);
    } catch (error) {
      clearTimeout(prepared.timer);
      throw this._fetchError(error, prepared);
    }

    let text;
    try {
      text = await response.text();
    } catch (error) {
      throw this._fetchError(error, prepared);
    } finally {
      clearTimeout(prepared.timer);
    }

    const { requestId, creditsCharged } = this._meta(response, prepared.sentRequestId);
    const success = isSuccess(response.status);

    if (!success && throwOnError) {
      const problem = parseProblemBody(text, { status: response.status, headers: response.headers });
      if (!problem.requestId) problem.requestId = requestId;
      throw new ProblemError(problem);
    }

    const data = response.status === 304
      ? null
      : responseType === 'text'
        ? text
        : success
          ? parseSuccessBody(text, response.headers?.get?.('content-type'))
          : parseLooseBody(text);

    return {
      status: response.status,
      ok: success,
      headers: response.headers,
      data,
      requestId,
      creditsCharged
    };
  }

  /**
   * Start a streaming response (reviews export). The timeout covers the
   * request until headers arrive; the body is intentionally allowed to take
   * longer than the timeout. Non-2xx responses are still parsed as problems.
   */
  async stream(endpoint, options = {}) {
    const prepared = this._prepare(endpoint, options);
    let response;
    try {
      response = await this.fetchImpl(prepared.url, prepared.init);
    } catch (error) {
      clearTimeout(prepared.timer);
      throw this._fetchError(error, prepared);
    }
    clearTimeout(prepared.timer);

    if (!isSuccess(response.status)) {
      let text;
      try {
        text = await response.text();
      } catch (error) {
        throw this._fetchError(error, prepared);
      }
      const problem = parseProblemBody(text, { status: response.status, headers: response.headers });
      if (!problem.requestId) problem.requestId = prepared.sentRequestId;
      throw new ProblemError(problem);
    }

    const { requestId, creditsCharged } = this._meta(response, prepared.sentRequestId);
    const stream = response.body ? Readable.fromWeb(response.body) : Readable.from([]);
    return {
      status: response.status,
      headers: response.headers,
      stream,
      requestId,
      creditsCharged
    };
  }
}
