'use strict';

import { EXIT_CODES, exitCodeForStatus } from './exitCodes.js';

/** Collapse whitespace and truncate a body for display. */
export function truncateBody(body, limit = 300) {
  const text = String(body ?? '').replace(/\s+/g, ' ').trim();
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}…`;
}

/** Replace anything that looks like a PlayPulse API key. */
export function redactSecrets(text) {
  return String(text ?? '').replace(/\bgpa_[A-Za-z0-9]+_[A-Za-z0-9]+\b/g, 'gpa_…');
}

/**
 * Show only an unmistakable prefix of a key. The full key is never returned.
 * @param {string} key
 */
export function maskApiKey(key) {
  if (!key) return '(none)';
  const prefix = key.startsWith('gpa_') ? 'gpa_' : '';
  const rest = key.slice(prefix.length);
  const keep = Math.max(0, Math.min(4, rest.length - 1));
  return `${prefix}${rest.slice(0, keep)}…`;
}

export class CliError extends Error {
  /**
   * @param {string} message
   * @param {{ exitCode?: number, cause?: unknown, problem?: object }} [options]
   */
  constructor(message, { exitCode = EXIT_CODES.ERROR, cause, problem } = {}) {
    super(message, cause ? { cause } : undefined);
    this.name = 'CliError';
    this.exitCode = exitCode;
    if (problem) this.problem = problem;
  }
}

export class UsageError extends CliError {
  constructor(message, options = {}) {
    super(message, { ...options, exitCode: EXIT_CODES.USAGE });
    this.name = 'UsageError';
  }
}

export class ConfigError extends CliError {
  constructor(message, options = {}) {
    super(message, { ...options, exitCode: EXIT_CODES.ERROR });
    this.name = 'ConfigError';
  }
}

export class ProblemError extends CliError {
  /**
   * @param {object} problem Parsed RFC 9457 problem document.
   */
  constructor(problem) {
    const detail = problem.detail || problem.title || `HTTP ${problem.status}`;
    super(detail, {
      exitCode: exitCodeForStatus(problem.status),
      problem
    });
    this.name = 'ProblemError';
  }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parseRetryAfterHeader(value) {
  if (value === null || value === undefined || value === '') return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds);
  const date = Date.parse(value);
  if (!Number.isNaN(date)) {
    return Math.max(0, Math.ceil((date - Date.now()) / 1000));
  }
  return undefined;
}

/**
 * Parse an RFC 9457 problem document. Non-JSON bodies (for example an HTML
 * gateway error page) become a synthetic problem with a truncated detail so
 * the CLI can still print status and a useful recovery hint.
 *
 * @param {string} body
 * @param {{ status: number, headers: Headers }} response
 * @returns {object}
 */
export function parseProblemBody(body, { status, headers }) {
  let parsed;
  if (body) {
    try {
      parsed = JSON.parse(body);
    } catch {
      parsed = undefined;
    }
  }
  const object = isPlainObject(parsed) ? parsed : {};
  const problem = {};

  if (typeof object.type === 'string') problem.type = object.type;
  problem.title = typeof object.title === 'string' && object.title
    ? object.title
    : `HTTP ${status}`;
  problem.status = Number.isInteger(object.status) && object.status >= 400 ? object.status : status;
  const detail = typeof object.detail === 'string' ? object.detail : '';
  if (detail) {
    problem.detail = detail;
  } else if (!isPlainObject(parsed) && body) {
    problem.detail = truncateBody(body);
  }
  if (typeof object.code === 'string' && object.code) {
    problem.code = object.code;
  } else {
    problem.code = `HTTP_${status}`;
  }
  if (typeof object.instance === 'string') problem.instance = object.instance;

  const requestId = object.requestId || headers?.get?.('x-request-id');
  if (requestId) problem.requestId = String(requestId);

  const retryAfter = object.retryAfter ?? parseRetryAfterHeader(headers?.get?.('retry-after'));
  if (retryAfter !== undefined && retryAfter !== null && Number.isFinite(Number(retryAfter))) {
    problem.retryAfter = Number(retryAfter);
  }

  if (isPlainObject(object.links)) {
    const links = {};
    for (const [name, value] of Object.entries(object.links)) {
      if (typeof value === 'string' && value) links[name] = value;
    }
    if (Object.keys(links).length > 0) problem.links = links;
  }

  return problem;
}

/** Turn a relative problem link into a URL based on the API origin. */
export function absoluteLink(link, baseUrl) {
  if (!link) return link;
  if (/^https?:\/\//i.test(link)) return link;
  try {
    const origin = new URL(baseUrl).origin;
    return new URL(link, origin).toString();
  } catch {
    return link;
  }
}

export function absoluteLinks(links, baseUrl) {
  if (!links) return undefined;
  const result = {};
  for (const [name, link] of Object.entries(links)) {
    result[name] = absoluteLink(link, baseUrl);
  }
  return result;
}

function firstLink(problem, ...names) {
  for (const name of names) {
    const link = problem.links?.[name];
    if (link) return link;
  }
  return undefined;
}

/**
 * Actionable recovery guidance for a problem response. Kept deliberately
 * short: the detail field carries the server's explanation.
 *
 * @param {object} problem
 * @returns {string|undefined}
 */
export function recoveryHint(problem) {
  const code = problem.code;
  const retry = problem.retryAfter;
  const retryText = Number.isFinite(retry) ? ` Retry in ${retry}s.` : '';

  if (problem.status === 401) {
    return 'Authentication failed. Run `playpulse login --api-key <key>` or set PLAYPULSE_API_KEY.';
  }
  if (problem.status === 403) {
    if (code === 'KEY_REVOKED') {
      return 'This API key was revoked. Create a new key in the dashboard (`playpulse me keys create`) and run `playpulse login` again.';
    }
    if (code === 'IP_NOT_ALLOWED') {
      return 'This key is restricted to allowlisted IP addresses. Run from an allowed network or create a key without an IP allowlist.';
    }
    return 'The API key is not allowed to perform this request. Check the key status in the dashboard.';
  }
  if (problem.status === 402) {
    if (code === 'ANONYMOUS_QUOTA_EXHAUSTED') {
      const signup = firstLink(problem, 'signup');
      return `The anonymous daily allowance is exhausted. Create a free account${signup ? ` at ${signup}` : ''} or sign in with an API key using \`playpulse login\`.`;
    }
    const topup = firstLink(problem, 'topup');
    return `Your credit balance cannot cover this request. Top up${topup ? ` at ${topup}` : ' in the dashboard'} or check your plan.`;
  }
  if (problem.status === 404 && code === 'KEY_NOT_FOUND') {
    return 'No key with that prefix belongs to this account. Run `playpulse me keys list` to see the prefixes you can revoke or rotate.';
  }
  if (problem.status === 409 && code === 'KEY_NOT_ACTIVE') {
    return 'That key is already revoked or expired. Run `playpulse me keys list` to find an active key.';
  }
  if (problem.status === 409 && code === 'KEY_CEILING') {
    return 'This plan has no room for another active key. Revoke or rotate an existing key first.';
  }
  if (problem.status === 503 && code === 'TOPUPS_NOT_CONFIGURED') {
    return 'Crypto top-ups are not enabled on this deployment yet. Ask the operator to configure the XLM receiving address, or use another payment path.';
  }
  if (problem.status === 429) {
    return `Rate limit reached.${retryText || ' Wait for the Retry-After window before retrying.'}`;
  }
  if (problem.status === 504) {
    return `The upstream service timed out.${retryText || ' Retry shortly.'}`;
  }
  if (problem.status === 502 || problem.status === 503) {
    return 'The API or the Google Play upstream is temporarily unavailable. Retry shortly.';
  }
  if (problem.status === 400 || problem.status === 422) {
    return 'Check the command flags and values, then retry.';
  }
  return undefined;
}

/**
 * Normalize any thrown value into the JSON object emitted on stderr in
 * `--json` mode. The API payload is never touched; this only describes errors.
 */
export function errorPayload(error, { baseUrl } = {}) {
  const exitCode = error instanceof CliError ? error.exitCode : EXIT_CODES.ERROR;
  if (error instanceof ProblemError) {
    const problem = error.problem;
    const payload = {
      status: problem.status,
      code: problem.code,
      title: problem.title
    };
    if (problem.detail) payload.detail = redactSecrets(problem.detail);
    if (problem.requestId) payload.requestId = problem.requestId;
    if (problem.retryAfter !== undefined) payload.retryAfter = problem.retryAfter;
    const links = absoluteLinks(problem.links, baseUrl);
    if (links) payload.links = links;
    const recovery = recoveryHint(problem);
    if (recovery) payload.recovery = recovery;
    payload.exitCode = exitCode;
    return payload;
  }
  return {
    message: redactSecrets(error instanceof Error ? error.message : String(error)),
    exitCode
  };
}

export function formatErrorLine(error, { color = false, baseUrl } = {}) {
  const paint = (code, text) => (color ? `\u001b[${code}m${text}\u001b[0m` : text);
  if (!(error instanceof ProblemError)) {
    return `${paint(31, 'error')}: ${redactSecrets(error instanceof Error ? error.message : String(error))}`;
  }
  const problem = error.problem;
  const lines = [`${paint(31, 'error')}: ${problem.status} ${problem.title}${problem.code ? ` (${problem.code})` : ''}`];
  if (problem.detail) lines.push(`detail: ${redactSecrets(problem.detail)}`);
  if (problem.requestId) lines.push(`request-id: ${problem.requestId}`);
  if (problem.retryAfter !== undefined) lines.push(`retry-after: ${problem.retryAfter}s`);
  if (problem.links) {
    lines.push('links:');
    for (const [name, link] of Object.entries(problem.links)) {
      lines.push(`  ${name}: ${absoluteLink(link, baseUrl)}`);
    }
  }
  const recovery = recoveryHint(problem);
  if (recovery) lines.push(`recovery: ${recovery}`);
  return lines.join('\n');
}
