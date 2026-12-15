'use strict';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { jsonResponse, problemResponse, recordingFetch, runCli } from './helpers.js';

const KEY = 'gpa_current_key_1234';
const CREATED = {
  id: 'key-id',
  key: 'gpa_newprefix_newsecretvalue',
  prefix: 'abcd234567',
  last4: 'alue',
  name: 'ci',
  status: 'active',
  createdAt: '2026-12-15T10:00:00.000Z'
};
const INVOICE = {
  id: 'inv_1',
  orgId: 'org_1',
  credits: 500,
  asset: 'XLM',
  status: 'pending',
  amountStroops: '12340000',
  amountXlm: '1.2340000',
  address: 'GADDRESS',
  memo: 'pp_exact_memo',
  payTo: { address: 'GADDRESS', memo: 'pp_exact_memo', amountXlm: '1.2340000', asset: 'XLM' },
  txHash: null,
  createdAt: '2026-12-15T10:00:00.000Z',
  expiresAt: '2026-12-15T10:15:00.000Z',
  paidAt: null,
  reused: false
};

function workspace(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'playpulse-account-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, env: { XDG_CONFIG_HOME: path.join(root, 'config'), PLAYPULSE_API_KEY: KEY }, homedir: root };
}

async function request(t, argv, body, options = {}) {
  const { env, homedir } = workspace(t);
  const fetch = recordingFetch(options.response ?? jsonResponse(body));
  const result = await runCli(argv, { env, homedir, fetch, stdin: options.stdin });
  assert.equal(result.code, options.code ?? 0, result.stderr);
  if (options.response) return { result, fetch };
  assert.equal(fetch.calls.length, 1);
  const [call] = fetch.calls;
  const url = new URL(call.url);
  return {
    result,
    call,
    url,
    query: Object.fromEntries(url.searchParams),
    headers: call.init.headers,
    body: call.init.body === undefined ? undefined : JSON.parse(call.init.body)
  };
}

test('me credits reads the summary and renders the plan', async (t) => {
  const { result, call, url, headers } = await request(t, ['me', 'credits'], {
    orgId: 'org_1',
    plan: 'pro',
    balance: 1234,
    weeklyCredits: 500,
    balanceCap: 2000,
    spentThisWeek: 120,
    keyCount: 2
  });
  assert.equal(call.init.method, 'GET');
  assert.equal(url.pathname, '/v2/me/credits');
  assert.equal(headers.get('authorization'), `Bearer ${KEY}`);
  assert.match(result.stdout, /pro/);
  assert.match(result.stdout, /1234 credits/);
  assert.match(result.stdout, /Spent this week\s+120 credits/);
  assert.match(result.stdout, /Active keys\s+2/);
  assert.equal(result.stderr, '');
});

test('me credits --json emits only the API object', async (t) => {
  const payload = { orgId: 'o', plan: 'free', balance: 0, weeklyCredits: 10, balanceCap: 20, spentThisWeek: 1, keyCount: 0 };
  const { result } = await request(t, ['me', 'credits', '--json'], payload);
  assert.deepEqual(JSON.parse(result.stdout), payload);
  assert.equal(result.stderr, '');
});

test('me usage passes the range and grouping and renders a table', async (t) => {
  const { url, query, result } = await request(
    t,
    ['me', 'usage', '--from', '2026-01-01', '--to', '2026-01-31', '--group-by', 'day'],
    { from: '2026-01-01', to: '2026-01-31', groupBy: 'day', rows: [{ bucket: '2026-01-02', calls: 3, credits: 4 }] }
  );
  assert.equal(url.pathname, '/v2/me/usage');
  assert.deepEqual(query, { from: '2026-01-01', to: '2026-01-31', groupBy: 'day' });
  assert.match(result.stdout, /2026-01-01 → 2026-01-31 \(by day\)/);
  assert.match(result.stdout, /2026-01-02\s+3\s+4/);
});

test('me usage validates dates, ranges, and the grouping locally', async (t) => {
  const { env, homedir } = workspace(t);
  const cases = [
    ['me', 'usage', '--from', '2026-1-1'],
    ['me', 'usage', '--to', 'tomorrow'],
    ['me', 'usage', '--from', '2026-02-01', '--to', '2026-01-01'],
    ['me', 'usage', '--group-by', 'country']
  ];
  for (const argv of cases) {
    const fetch = recordingFetch(jsonResponse({}));
    const result = await runCli(argv, { env, homedir, fetch });
    assert.equal(result.code, 2, `${argv.join(' ')}: ${result.stderr}`);
    assert.equal(fetch.calls.length, 0);
  }
});

test('me keys list shows prefix, status, and grace window', async (t) => {
  const { url, result } = await request(t, ['me', 'keys', 'list'], {
    keys: [
      {
        id: 'k1', name: 'ci', prefix: 'abcd234567', last4: 'alue', plan: 'pro',
        status: 'expired', createdAt: '2026-01-01T00:00:00.000Z',
        rotatedFrom: null, graceUntil: '2026-01-02T00:00:00.000Z'
      }
    ]
  });
  assert.equal(url.pathname, '/v2/me/keys');
  assert.match(result.stdout, /abcd234567/);
  assert.match(result.stdout, /expired/);
  assert.match(result.stdout, /2026-01-02 00:00:00/);
});

test('me keys create posts JSON, sends an idempotency key, and reveals once', async (t) => {
  const { result, call, url, headers, body } = await request(
    t,
    ['me', 'keys', 'create', '--name', 'ci'],
    CREATED
  );
  assert.equal(call.init.method, 'POST');
  assert.equal(url.pathname, '/v2/me/keys');
  assert.equal(headers.get('content-type'), 'application/json');
  assert.ok(headers.get('idempotency-key'));
  assert.deepEqual(body, { name: 'ci' });
  assert.match(result.stdout, /gpa_newprefix_newsecretvalue/);
  assert.match(result.stdout, /shown only once/);
  assert.equal(result.stderr, '');
});

test('me keys create --json keeps stdout pure and never prints the secret on stderr', async (t) => {
  const { result } = await request(t, ['me', 'keys', 'create', '--json'], CREATED);
  assert.deepEqual(JSON.parse(result.stdout), CREATED);
  assert.doesNotMatch(result.stderr, /gpa_newprefix_newsecretvalue/);
  assert.match(result.stderr, /shown only once/);
});

test('me keys create without --name sends an empty JSON body', async (t) => {
  const { body, headers } = await request(t, ['me', 'keys', 'create'], CREATED);
  assert.deepEqual(body, {});
  assert.equal(headers.get('content-type'), 'application/json');
});

test('me keys create surfaces quota failures without leaking the key', async (t) => {
  const { result, fetch } = await request(t, ['me', 'keys', 'create'], undefined, {
    response: problemResponse(402, { code: 'CREDITS_EXHAUSTED', title: 'No credits', detail: 'Top up first' }),
    code: 4
  });
  assert.equal(fetch.calls.length, 1);
  assert.doesNotMatch(result.stderr, /gpa_newprefix_newsecretvalue/);
  assert.match(result.stderr, /No credits/);
});

test('me keys revoke requires --yes outside a TTY and never calls the API otherwise', async (t) => {
  const { env, homedir } = workspace(t);
  const fetch = recordingFetch(jsonResponse({}));
  const result = await runCli(['me', 'keys', 'revoke', 'abcd234567'], { env, homedir, fetch });
  assert.equal(result.code, 2);
  assert.equal(fetch.calls.length, 0);
  assert.match(result.stderr, /--yes/);
});

test('me keys revoke --yes deletes the prefix', async (t) => {
  const { call, url, result } = await request(t, ['me', 'keys', 'revoke', 'abcd234567', '--yes'], {
    id: 'k1', name: 'ci', prefix: 'abcd234567', last4: 'alue', status: 'revoked',
    revokedAt: '2026-12-15T10:00:00.000Z'
  });
  assert.equal(call.init.method, 'DELETE');
  assert.equal(url.pathname, '/v2/me/keys/abcd234567');
  assert.match(result.stdout, /revoked/);
});

test('me keys revoke confirms interactively on a TTY', async (t) => {
  const { env, homedir } = workspace(t);
  const stdin = Readable.from(['y\n']);
  stdin.isTTY = true;
  const fetch = recordingFetch(jsonResponse({
    id: 'k1', name: 'ci', prefix: 'abcd234567', last4: 'alue', status: 'revoked',
    revokedAt: '2026-12-15T10:00:00.000Z'
  }));
  const result = await runCli(['me', 'keys', 'revoke', 'abcd234567'], { env, homedir, fetch, stdin });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(fetch.calls.length, 1);
  assert.match(result.stderr, /\[y\/N\]/);
});

test('me keys revoke validates the prefix before any request', async (t) => {
  const { env, homedir } = workspace(t);
  const fetch = recordingFetch(jsonResponse({}));
  const result = await runCli(['me', 'keys', 'revoke', 'NOT-A-PREFIX'], { env, homedir, fetch });
  assert.equal(result.code, 2);
  assert.equal(fetch.calls.length, 0);
});

test('me keys rotate defaults to a 24 hour grace and reveals the replacement', async (t) => {
  const rotated = {
    ...CREATED,
    rotatedFrom: 'old-id',
    graceUntil: '2026-12-16T10:00:00.000Z'
  };
  const { call, url, body, result } = await request(
    t,
    ['me', 'keys', 'rotate', 'abcd234567'],
    rotated
  );
  assert.equal(call.init.method, 'POST');
  assert.equal(url.pathname, '/v2/me/keys/abcd234567/rotate');
  assert.deepEqual(body, { graceHours: 24 });
  assert.ok(call.init.headers.get('idempotency-key'));
  assert.match(result.stdout, /gpa_newprefix_newsecretvalue/);
  assert.match(result.stdout, /2026-12-16T10:00:00.000Z/);
});

test('me keys rotate honors and bounds --grace-hours', async (t) => {
  const { body } = await request(t, ['me', 'keys', 'rotate', 'abcd234567', '--grace-hours', '0'], {
    ...CREATED,
    rotatedFrom: 'old-id',
    graceUntil: '2026-12-15T10:00:00.000Z'
  });
  assert.deepEqual(body, { graceHours: 0 });

  const { env, homedir } = workspace(t);
  for (const value of ['-1', '169', 'soon']) {
    const fetch = recordingFetch(jsonResponse({}));
    const result = await runCli(['me', 'keys', 'rotate', 'abcd234567', '--grace-hours', value], {
      env, homedir, fetch
    });
    assert.equal(result.code, 2, `${value}: ${result.stderr}`);
    assert.equal(fetch.calls.length, 0);
  }
});

test('me topup prints the exact address, memo, and string amount', async (t) => {
  const { call, url, body, result } = await request(t, ['me', 'topup', '--credits', '500'], INVOICE);
  assert.equal(call.init.method, 'POST');
  assert.equal(url.pathname, '/v2/me/topup');
  assert.ok(call.init.headers.get('idempotency-key'));
  assert.deepEqual(body, { credits: 500 });
  assert.match(result.stdout, /GADDRESS/);
  assert.match(result.stdout, /pp_exact_memo/);
  assert.match(result.stdout, /1\.2340000 XLM/);
  assert.match(result.stdout, /EXACTLY this memo/);
  assert.match(result.stdout, /2026-12-15T10:15:00.000Z/);
});

test('me topup 503 is reported honestly with a recovery hint', async (t) => {
  const { result } = await request(t, ['me', 'topup', '--credits', '500'], undefined, {
    response: problemResponse(503, {
      code: 'TOPUPS_NOT_CONFIGURED',
      title: 'Crypto top-ups are not enabled',
      detail: 'Crypto top-ups are not enabled on this deployment'
    }),
    code: 6
  });
  assert.match(result.stderr, /TOPUPS_NOT_CONFIGURED|not enabled/);
  assert.match(result.stderr, /Crypto top-ups are not enabled/);
});

test('me topup validates a positive integer and maps 402 to exit 4', async (t) => {
  const { env, homedir } = workspace(t);
  for (const value of ['0', '-5', '2.5', 'many']) {
    const fetch = recordingFetch(jsonResponse({}));
    const result = await runCli(['me', 'topup', '--credits', value], { env, homedir, fetch });
    assert.equal(result.code, 2, `${value}: ${result.stderr}`);
    assert.equal(fetch.calls.length, 0);
  }

  const { result } = await request(t, ['me', 'topup', '--credits', '500'], undefined, {
    response: problemResponse(402, { code: 'CREDITS_EXHAUSTED', title: 'No credits' }),
    code: 4
  });
  assert.match(result.stderr, /No credits/);
});

test('me invoices preserves XLM strings and renders timestamps', async (t) => {
  const { url, result } = await request(t, ['me', 'invoices'], { invoices: [INVOICE] });
  assert.equal(url.pathname, '/v2/me/invoices');
  assert.match(result.stdout, /1\.2340000 XLM/);
  assert.match(result.stdout, /pp_exact_memo/);
  assert.match(result.stdout, /2026-12-15 10:00:00/);
});

test('me commands exit 3 on a missing or rejected key', async (t) => {
  const { result } = await request(t, ['me', 'credits'], undefined, {
    response: problemResponse(401, { code: 'UNAUTHORIZED', title: 'Unauthorized', detail: 'API key required' }),
    code: 3
  });
  assert.match(result.stderr, /playpulse login/);
});

test('me --help lists every account subcommand', async (t) => {
  const { env, homedir } = workspace(t);
  const result = await runCli(['me', '--help'], { env, homedir });
  assert.equal(result.code, 0);
  for (const name of ['credits', 'usage', 'keys', 'topup', 'invoices']) {
    assert.match(result.stdout, new RegExp(`\\n  ${name}\\s`));
  }
  assert.match(result.stdout, /playpulse me topup --credits 500/);
});

test('me keys --help lists its subcommands', async (t) => {
  const { env, homedir } = workspace(t);
  for (const argv of [['me', 'keys', '--help'], ['help', 'me', 'keys']]) {
    const result = await runCli(argv, { env, homedir });
    assert.equal(result.code, 0);
    for (const name of ['list', 'create', 'revoke', 'rotate']) {
      assert.match(result.stdout, new RegExp(`\\n  ${name}\\s`));
    }
  }
});
