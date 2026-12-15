'use strict';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CliError,
  ProblemError,
  absoluteLink,
  absoluteLinks,
  errorPayload,
  formatErrorLine,
  maskApiKey,
  parseProblemBody,
  recoveryHint,
  redactSecrets,
  truncateBody
} from '../src/errors.js';
import { EXIT_CODES, exitCodeForStatus } from '../src/exitCodes.js';

test('exit codes are stable and mapped from HTTP status', () => {
  assert.deepEqual(EXIT_CODES, {
    OK: 0,
    ERROR: 1,
    USAGE: 2,
    AUTH: 3,
    CREDITS: 4,
    RATE_LIMIT: 5,
    NETWORK: 6
  });
  assert.equal(exitCodeForStatus(400), EXIT_CODES.USAGE);
  assert.equal(exitCodeForStatus(422), EXIT_CODES.USAGE);
  assert.equal(exitCodeForStatus(401), EXIT_CODES.AUTH);
  assert.equal(exitCodeForStatus(403), EXIT_CODES.AUTH);
  assert.equal(exitCodeForStatus(402), EXIT_CODES.CREDITS);
  assert.equal(exitCodeForStatus(429), EXIT_CODES.RATE_LIMIT);
  assert.equal(exitCodeForStatus(408), EXIT_CODES.NETWORK);
  assert.equal(exitCodeForStatus(502), EXIT_CODES.NETWORK);
  assert.equal(exitCodeForStatus(503), EXIT_CODES.NETWORK);
  assert.equal(exitCodeForStatus(504), EXIT_CODES.NETWORK);
  assert.equal(exitCodeForStatus(404), EXIT_CODES.ERROR);
  assert.equal(exitCodeForStatus(500), EXIT_CODES.ERROR);
});

test('maskApiKey keeps only a short prefix and redactSecrets removes keys', () => {
  const key = 'gpa_abcd1234_supersecretvalue';
  assert.equal(maskApiKey(key), 'gpa_abcd…');
  assert.equal(maskApiKey('short'), 'shor…');
  assert.equal(maskApiKey(''), '(none)');
  assert.equal(redactSecrets(`key=${key}`), 'key=gpa_…');
  assert.equal(redactSecrets(`two ${key} and ${key}`), 'two gpa_… and gpa_…');
  assert.ok(!maskApiKey(key).includes('supersecretvalue'));
});

test('truncateBody collapses whitespace and truncates', () => {
  assert.equal(truncateBody('  a\n\t b  '), 'a b');
  const truncated = truncateBody('x'.repeat(400), 10);
  assert.equal(truncated, `${'x'.repeat(10)}…`);
});

test('parseProblemBody preserves problem fields and headers', () => {
  const headers = new Headers({
    'x-request-id': 'header-request-id',
    'retry-after': '12'
  });
  const problem = parseProblemBody(JSON.stringify({
    type: 'about:blank#INSUFFICIENT_CREDITS',
    title: 'Insufficient credits',
    status: 402,
    detail: 'This request costs 1 credits; balance is 0.',
    code: 'INSUFFICIENT_CREDITS',
    instance: '/v2/apps/x',
    requestId: 'body-request-id',
    retryAfter: 7,
    links: {
      topup: '/v2/me/topup',
      dashboard: '/dashboard',
      ignored: 42
    }
  }), { status: 402, headers });

  assert.deepEqual(problem, {
    type: 'about:blank#INSUFFICIENT_CREDITS',
    title: 'Insufficient credits',
    status: 402,
    detail: 'This request costs 1 credits; balance is 0.',
    code: 'INSUFFICIENT_CREDITS',
    instance: '/v2/apps/x',
    requestId: 'body-request-id',
    retryAfter: 7,
    links: {
      topup: '/v2/me/topup',
      dashboard: '/dashboard'
    }
  });
});

test('parseProblemBody falls back to headers and handles non-JSON bodies', () => {
  const headers = new Headers({ 'retry-after': '45', 'x-request-id': 'req-1' });
  const problem = parseProblemBody('{"title":"Too Many Requests"}', { status: 429, headers });
  assert.equal(problem.status, 429);
  assert.equal(problem.title, 'Too Many Requests');
  assert.equal(problem.code, 'HTTP_429');
  assert.equal(problem.retryAfter, 45);
  assert.equal(problem.requestId, 'req-1');

  const html = parseProblemBody('<html><body>Bad gateway\n please retry</body></html>', {
    status: 502,
    headers: new Headers()
  });
  assert.equal(html.status, 502);
  assert.equal(html.title, 'HTTP 502');
  assert.equal(html.code, 'HTTP_502');
  assert.match(html.detail, /Bad gateway/);
  assert.ok(html.detail.length <= 301);
});

test('ProblemError maps status to an exit code', () => {
  const problem = parseProblemBody(JSON.stringify({
    title: 'Insufficient credits',
    status: 402,
    detail: 'No credits.',
    code: 'INSUFFICIENT_CREDITS'
  }), { status: 402, headers: new Headers() });
  const error = new ProblemError(problem);
  assert.equal(error.exitCode, EXIT_CODES.CREDITS);
  assert.equal(error.message, 'No credits.');
  assert.equal(error.problem.code, 'INSUFFICIENT_CREDITS');
});

test('recovery hints are actionable per problem class', () => {
  assert.match(recoveryHint({ status: 401, code: 'UNAUTHORIZED' }), /playpulse login/);
  assert.match(recoveryHint({ status: 403, code: 'KEY_REVOKED' }), /revoked/);
  assert.match(recoveryHint({ status: 403, code: 'IP_NOT_ALLOWED' }), /allowlisted/);
  assert.match(
    recoveryHint({ status: 402, code: 'INSUFFICIENT_CREDITS', links: { topup: '/v2/me/topup' } }),
    /\/v2\/me\/topup/
  );
  assert.match(
    recoveryHint({ status: 402, code: 'ANONYMOUS_QUOTA_EXHAUSTED', links: { signup: '/auth/login' } }),
    /\/auth\/login/
  );
  assert.match(recoveryHint({ status: 429, code: 'RATE_LIMITED', retryAfter: 30 }), /Retry in 30s/);
  assert.match(recoveryHint({ status: 504, code: 'HTTP_504', retryAfter: 5 }), /Retry in 5s/);
  assert.match(recoveryHint({ status: 502, code: 'HTTP_502' }), /unavailable/);
  assert.equal(recoveryHint({ status: 404, code: 'HTTP_404' }), undefined);
});

test('links are made absolute against the API origin', () => {
  assert.equal(absoluteLink('/dashboard', 'https://gplayapiv2.fly.dev/v2'), 'https://gplayapiv2.fly.dev/dashboard');
  assert.equal(absoluteLink('https://example.test/x', 'https://gplayapiv2.fly.dev/v2'), 'https://example.test/x');
  assert.equal(absoluteLink('/x', 'not a url'), '/x');
  assert.deepEqual(
    absoluteLinks({ topup: '/v2/me/topup', docs: 'https://example.test/docs' }, 'https://api.test/v2'),
    { topup: 'https://api.test/v2/me/topup', docs: 'https://example.test/docs' }
  );
});

test('errorPayload redacts details and includes absolute links and recovery', () => {
  const problem = {
    status: 402,
    code: 'INSUFFICIENT_CREDITS',
    title: 'Insufficient credits',
    detail: 'Key gpa_abcd1234_secret cannot pay.',
    requestId: 'req-9',
    retryAfter: 3,
    links: { topup: '/v2/me/topup' }
  };
  const error = new ProblemError(problem);
  const payload = errorPayload(error, { baseUrl: 'https://api.test/v2' });

  assert.equal(payload.exitCode, EXIT_CODES.CREDITS);
  assert.equal(payload.detail, 'Key gpa_… cannot pay.');
  assert.deepEqual(payload.links, { topup: 'https://api.test/v2/me/topup' });
  assert.match(payload.recovery, /Top up/);

  const generic = errorPayload(new CliError('boom gpa_abcd1234_secret', { exitCode: EXIT_CODES.ERROR }));
  assert.deepEqual(generic, { message: 'boom gpa_…', exitCode: EXIT_CODES.ERROR });
});

test('formatErrorLine renders problem fields, links, and recovery without the key', () => {
  const problem = {
    status: 402,
    code: 'INSUFFICIENT_CREDITS',
    title: 'Insufficient credits',
    detail: 'Balance for gpa_abcd1234_secret is 0.',
    requestId: 'req-9',
    retryAfter: 3,
    links: { topup: '/v2/me/topup' }
  };
  const text = formatErrorLine(new ProblemError(problem), { baseUrl: 'https://api.test/v2' });

  assert.match(text, /^error: 402 Insufficient credits \(INSUFFICIENT_CREDITS\)/);
  assert.match(text, /detail: Balance for gpa_… is 0\./);
  assert.match(text, /request-id: req-9/);
  assert.match(text, /retry-after: 3s/);
  assert.match(text, /topup: https:\/\/api\.test\/v2\/me\/topup/);
  assert.match(text, /recovery: /);
  assert.ok(!text.includes('gpa_abcd1234_secret'));
});
