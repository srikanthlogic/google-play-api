'use strict';

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'production';

const { recordIntegrity, resetIntegrity } = await import('../lib/health.js');

const realFetch = globalThis.fetch;
let calls = [];

beforeEach(() => {
  calls = [];
  resetIntegrity();
  delete process.env.TELEGRAM_BOT_TOKEN;
  delete process.env.TELEGRAM_CHAT_ID;
  delete process.env.ALERT_WEBHOOK_URL;
  globalThis.fetch = async (url, opts) => {
    calls.push({ url: String(url), opts });
    return { ok: true, status: 200 };
  };
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

const drift = () => recordIntegrity({ kind: 'schema_drift', endpoint: '/apps/:appId', detail: 'title: Required' });

test('no channel configured: critical events fire nothing', () => {
  drift();
  assert.equal(calls.length, 0);
});

test('ALERT_WEBHOOK_URL receives one JSON POST per critical kind', () => {
  process.env.ALERT_WEBHOOK_URL = 'https://hooks.example.com/alerts';
  drift();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://hooks.example.com/alerts');
  assert.equal(calls[0].opts.method, 'POST');
  const body = JSON.parse(calls[0].opts.body);
  assert.equal(body.kind, 'schema_drift');
  assert.equal(body.endpoint, '/apps/:appId');
  assert.match(body.detail, /title/);
  assert.match(body.text, /schema_drift/);
  assert.ok(Number.isFinite(Date.parse(body.at)));
});

test('alerts are throttled per kind (storms do not spam the channel)', () => {
  process.env.ALERT_WEBHOOK_URL = 'https://hooks.example.com/alerts';
  drift();
  drift();
  drift();
  assert.equal(calls.length, 1);
  // a different critical kind is not throttled by the first
  recordIntegrity({ kind: 'breaker_open', detail: 'tripped' });
  assert.equal(calls.length, 2);
});

test('non-critical kinds never alert', () => {
  process.env.ALERT_WEBHOOK_URL = 'https://hooks.example.com/alerts';
  recordIntegrity({ kind: 'upstream_block', endpoint: 'app' });
  recordIntegrity({ kind: 'something_else', detail: 'x' });
  assert.equal(calls.length, 0);
});

test('Telegram and webhook channels coexist when both are configured', () => {
  process.env.TELEGRAM_BOT_TOKEN = 'tok123';
  process.env.TELEGRAM_CHAT_ID = '42';
  process.env.ALERT_WEBHOOK_URL = 'https://hooks.example.com/alerts';
  drift();
  assert.equal(calls.length, 2);
  const urls = calls.map((c) => c.url);
  assert.ok(urls.some((u) => u.includes('api.telegram.org/bottok123/sendMessage')));
  assert.ok(urls.includes('https://hooks.example.com/alerts'));
  const telegram = JSON.parse(calls.find((c) => c.url.includes('telegram')).opts.body);
  assert.equal(telegram.chat_id, '42');
  assert.match(telegram.text, /schema_drift/);
});

test('a failing webhook delivery is swallowed, never thrown into the recorder', async () => {
  process.env.ALERT_WEBHOOK_URL = 'https://hooks.example.com/alerts';
  globalThis.fetch = async () => { throw new Error('connection refused'); };
  assert.doesNotThrow(() => drift());
  // let the caught rejection settle without surfacing as unhandled
  await new Promise((resolve) => setImmediate(resolve));
});
