'use strict';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HttpClient, buildUrl, formatDuration } from '../src/http.js';
import { ProblemError, CliError } from '../src/errors.js';
import { EXIT_CODES } from '../src/exitCodes.js';
import { jsonResponse, problemResponse, recordingFetch } from './helpers.js';

const BASE = 'https://api.test/v2';

function client(fetchImpl, options = {}) {
  return new HttpClient({
    baseUrl: BASE,
    apiKey: 'gpa_abcd1234_secret',
    timeoutMs: 1000,
    fetchImpl,
    ...options
  });
}

test('buildUrl joins the base, path, and query without double /v2', () => {
  assert.equal(buildUrl(BASE, '/apps/com.x'), 'https://api.test/v2/apps/com.x');
  assert.equal(buildUrl(BASE, 'apps/com.x'), 'https://api.test/v2/apps/com.x');
  assert.equal(
    buildUrl(BASE, '/apps/com.x', { country: 'US', lang: undefined, num: null, tag: ['a', 'b'] }),
    'https://api.test/v2/apps/com.x?country=US&tag=a&tag=b'
  );
  assert.equal(formatDuration(500), '500ms');
  assert.equal(formatDuration(30000), '30s');
  assert.equal(formatDuration(1500), '1.5s');
});

test('GET sends JSON accept, user agent, auth, and a request id', async () => {
  const fetch = recordingFetch(jsonResponse({ ok: true }));
  const result = await client(fetch).request('/apps/com.x', { query: { country: 'US' } });

  assert.equal(fetch.calls.length, 1);
  const { url, init } = fetch.calls[0];
  assert.equal(url, 'https://api.test/v2/apps/com.x?country=US');
  assert.equal(init.method, 'GET');
  assert.equal(init.headers.get('accept'), 'application/json');
  assert.match(init.headers.get('user-agent'), /^playpulse-cli\/\d+\.\d+\.\d+$/);
  assert.equal(init.headers.get('authorization'), 'Bearer gpa_abcd1234_secret');
  assert.match(init.headers.get('x-request-id'), /^[0-9a-f-]{36}$/);
  assert.equal(init.headers.get('idempotency-key'), null);
  assert.equal(result.data.ok, true);
  assert.equal(result.requestId, init.headers.get('x-request-id'));
});

test('POST sends JSON body and generates an idempotency key unless supplied', async () => {
  let fetch = recordingFetch(jsonResponse({ ok: true }));
  await client(fetch).request('/me/topup', { method: 'post', body: { credits: 10 } });
  let init = fetch.calls[0].init;
  assert.equal(init.method, 'POST');
  assert.equal(init.headers.get('content-type'), 'application/json');
  assert.equal(init.body, '{"credits":10}');
  assert.match(init.headers.get('idempotency-key'), /^[0-9a-f-]{36}$/);

  fetch = recordingFetch(jsonResponse({ ok: true }));
  await client(fetch).request('/me/topup', { method: 'POST', body: {}, idempotencyKey: 'idem-1' });
  assert.equal(fetch.calls[0].init.headers.get('idempotency-key'), 'idem-1');

  fetch = recordingFetch(jsonResponse({ ok: true }));
  await client(fetch).request('/me/topup', { method: 'POST', idempotencyKey: null });
  assert.equal(fetch.calls[0].init.headers.get('idempotency-key'), null);
});

test('pass-through and caller headers win without dropping defaults', async () => {
  const fetch = recordingFetch(jsonResponse({ ok: true }));
  await client(fetch).request('/apps/com.x', {
    headers: {
      'If-None-Match': '"etag"',
      'X-Request-Id': 'caller-id'
    }
  });
  const init = fetch.calls[0].init;
  assert.equal(init.headers.get('if-none-match'), '"etag"');
  assert.equal(init.headers.get('x-request-id'), 'caller-id');
  assert.equal(init.headers.get('user-agent').startsWith('playpulse-cli/'), true);
});

test('success returns data, request id, and credits charged', async () => {
  const fetch = recordingFetch(jsonResponse({ results: [] }, {
    headers: { 'x-request-id': 'server-id', 'x-credits-charged': '2' }
  }));
  const result = await client(fetch).request('/apps');

  assert.deepEqual(result.data, { results: [] });
  assert.equal(result.status, 200);
  assert.equal(result.requestId, 'server-id');
  assert.equal(result.creditsCharged, 2);
});

test('problem+json is parsed into ProblemError with location and recovery metadata', async () => {
  const fetch = recordingFetch(problemResponse(402, {
    type: 'about:blank#INSUFFICIENT_CREDITS',
    title: 'Insufficient credits',
    status: 402,
    code: 'INSUFFICIENT_CREDITS',
    detail: 'Balance is 0.',
    links: { topup: '/v2/me/topup' }
  }, { headers: { 'x-request-id': 'req-402', 'retry-after': '9' } }));

  await assert.rejects(client(fetch).request('/apps/com.x'), (error) => {
    assert.ok(error instanceof ProblemError);
    assert.equal(error.exitCode, EXIT_CODES.CREDITS);
    assert.equal(error.problem.code, 'INSUFFICIENT_CREDITS');
    assert.equal(error.problem.requestId, 'req-402');
    assert.equal(error.problem.retryAfter, 9);
    assert.deepEqual(error.problem.links, { topup: '/v2/me/topup' });
    return true;
  });
});

test('HTTP status maps to the documented exit code', async () => {
  const cases = [
    [400, EXIT_CODES.USAGE],
    [422, EXIT_CODES.USAGE],
    [401, EXIT_CODES.AUTH],
    [403, EXIT_CODES.AUTH],
    [402, EXIT_CODES.CREDITS],
    [429, EXIT_CODES.RATE_LIMIT],
    [502, EXIT_CODES.NETWORK],
    [503, EXIT_CODES.NETWORK],
    [504, EXIT_CODES.NETWORK],
    [404, EXIT_CODES.ERROR],
    [500, EXIT_CODES.ERROR]
  ];
  for (const [status, exitCode] of cases) {
    const fetch = recordingFetch(problemResponse(status, { title: 'Nope', status }));
    await assert.rejects(client(fetch).request('/x'), (error) => {
      assert.equal(error.exitCode, exitCode, `status ${status}`);
      return true;
    });
  }
});

test('non-JSON gateway errors include a truncated body', async () => {
  const fetch = recordingFetch(new Response('<html><body>Bad gateway</body></html>', {
    status: 502,
    headers: { 'content-type': 'text/html' }
  }));
  await assert.rejects(client(fetch).request('/x'), (error) => {
    assert.equal(error.exitCode, EXIT_CODES.NETWORK);
    assert.equal(error.problem.status, 502);
    assert.match(error.problem.detail, /Bad gateway/);
    return true;
  });
});

test('network failures and timeouts exit 6', async () => {
  const network = async () => {
    throw new TypeError('fetch failed');
  };
  await assert.rejects(client(network).request('/x'), (error) => {
    assert.equal(error.exitCode, EXIT_CODES.NETWORK);
    assert.match(error.message, /Network request failed/);
    return true;
  });

  const hang = (url, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => {
      const error = new Error('The operation was aborted');
      error.name = 'AbortError';
      reject(error);
    });
  });
  await assert.rejects(client(hang, { timeoutMs: 20 }).request('/x'), (error) => {
    assert.equal(error.exitCode, EXIT_CODES.NETWORK);
    assert.match(error.message, /timed out after 20ms/);
    return true;
  });
});

test('non-idempotent failures are not retried', async () => {
  const fetch = recordingFetch(problemResponse(500, { title: 'Server error', status: 500 }));
  await assert.rejects(client(fetch).request('/x', { method: 'POST', body: {} }));
  assert.equal(fetch.calls.length, 1);
});

test('304 and text responses are handled explicitly', async () => {
  const fetch304 = recordingFetch(new Response(null, { status: 304 }));
  const cached = await client(fetch304).request('/x', { headers: { 'If-None-Match': '"etag"' } });
  assert.equal(cached.status, 304);
  assert.equal(cached.data, null);

  const fetchText = recordingFetch(new Response('a,b\n1,2', {
    status: 200,
    headers: { 'content-type': 'text/csv' }
  }));
  const text = await client(fetchText).request('/export', { responseType: 'text' });
  assert.equal(text.data, 'a,b\n1,2');
});

test('invalid JSON on a successful response is a CLI error', async () => {
  const fetch = recordingFetch(new Response('not json', {
    status: 200,
    headers: { 'content-type': 'application/json' }
  }));
  await assert.rejects(client(fetch).request('/x'), (error) => {
    assert.ok(error instanceof CliError);
    assert.equal(error.exitCode, EXIT_CODES.ERROR);
    assert.match(error.message, /not valid JSON/);
    return true;
  });
});
