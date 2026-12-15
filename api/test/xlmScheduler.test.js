'use strict';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  WATCH_SCRIPT_PATH,
  reportXlmSummary,
  runXlmWatch,
  startXlmWatcher,
  startXlmWatcherFromEnv
} from '../lib/billing/xlmScheduler.js';

const flush = () => new Promise((resolve) => setImmediate(resolve));
const okSummary = () => ({
  address: 'GDUMMY',
  scanned: 1,
  credited: [{ invoiceId: 'inv_a', txHash: 'tx_ok', credits: 1000 }],
  short: [],
  unknown: [],
  expired: 0,
  dryRun: false
});

function fakeLog () {
  const events = [];
  return {
    events,
    info: (obj, msg) => events.push({ level: 'info', obj, msg }),
    error: (obj, msg) => events.push({ level: 'error', obj, msg })
  };
}

function fakeTimers () {
  let callback;
  let interval;
  let cleared;
  const handle = {
    unrefCalled: false,
    unref () { this.unrefCalled = true; }
  };
  return {
    handle,
    setInterval (cb, ms) { callback = cb; interval = ms; return handle; },
    clearInterval (h) { cleared = h; },
    tick () { return callback(); },
    get interval () { return interval; },
    get scheduled () { return typeof callback === 'function'; },
    get cleared () { return cleared; }
  };
}

async function withEnv (name, value, body) {
  const saved = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
  try {
    return await body();
  } finally {
    if (saved === undefined) delete process.env[name];
    else process.env[name] = saved;
  }
}

test('the watcher script resolves to an absolute path in the repository', () => {
  assert.ok(path.isAbsolute(WATCH_SCRIPT_PATH));
  assert.equal(path.basename(WATCH_SCRIPT_PATH), 'xlm-watch.mjs');
  assert.equal(path.basename(path.dirname(WATCH_SCRIPT_PATH)), 'scripts');
  assert.ok(existsSync(WATCH_SCRIPT_PATH), 'scheduler must point at the real one-shot CLI');
});

test('a valid XLM_WATCH_INTERVAL_MS starts an unref\'d five-minute schedule with no immediate run', async () => {
  await withEnv('XLM_WATCH_INTERVAL_MS', '300000', async () => {
    const timers = fakeTimers();
    const log = fakeLog();
    let calls = 0;
    const run = async () => { calls++; return okSummary(); };

    const stop = startXlmWatcherFromEnv({ timers, log, run });

    assert.equal(typeof stop, 'function');
    assert.equal(timers.scheduled, true);
    assert.equal(timers.interval, 300000);
    assert.equal(timers.handle.unrefCalled, true, 'the timer must not hold the process open');
    assert.equal(calls, 0, 'migrations must finish before the first run');

    timers.tick();
    assert.equal(calls, 1);
    await flush();
    stop();
    assert.equal(timers.cleared, timers.handle);
  });
});

test('unset, empty and zero intervals disable the schedule silently', async () => {
  for (const value of [undefined, '', '   ', '0']) {
    await withEnv('XLM_WATCH_INTERVAL_MS', value, async () => {
      const timers = fakeTimers();
      const log = fakeLog();
      const stop = startXlmWatcherFromEnv({ timers, log, run: okSummary });

      assert.equal(stop, undefined);
      assert.equal(timers.scheduled, false);
      assert.deepEqual(log.events, [], 'a disabled watcher must not log an error');
    });
  }
});

test('invalid intervals log a configuration error and never crash module import', async () => {
  for (const value of ['-1', '1.5', 'abc', '00']) {
    await withEnv('XLM_WATCH_INTERVAL_MS', value, async () => {
      const timers = fakeTimers();
      const log = fakeLog();
      const stop = startXlmWatcherFromEnv({ timers, log, run: okSummary });

      assert.equal(stop, undefined);
      assert.equal(timers.scheduled, false);
      const errors = log.events.filter((e) => e.level === 'error');
      assert.equal(errors.length, 1, `invalid value ${value} must be reported`);
      assert.equal(errors[0].obj.event, 'xlm_watch_config_error');
      assert.equal(errors[0].obj.value, value);
    });
  }
});

test('ticks execute the existing watcher with inherited configuration and parse its summary', async () => {
  const timers = fakeTimers();
  const log = fakeLog();
  const calls = [];
  const summary = okSummary();
  const env = { XLM_ADDRESS: 'GDUMMY', DATABASE_URL: 'postgres://example' };
  const exec = async (file, args, options) => {
    calls.push({ file, args, options });
    return { stdout: `${JSON.stringify(summary)}\n`, stderr: '' };
  };
  const stop = startXlmWatcher({
    intervalMs: 300000,
    timers,
    log,
    run: () => runXlmWatch({ intervalMs: 300000, exec, env })
  });

  timers.tick();
  await flush();

  assert.equal(calls.length, 1);
  assert.equal(calls[0].file, process.execPath);
  assert.deepEqual(calls[0].args, [WATCH_SCRIPT_PATH]);
  assert.equal(calls[0].options.env, env, 'child must inherit the operator configuration');
  assert.equal(calls[0].options.timeout, 300000, 'an hung poll must be bounded by the interval');
  assert.ok(calls[0].options.maxBuffer >= 1024 * 1024);
  assert.equal(calls[0].options.shell, undefined, 'the script path must not go through a shell');
  assert.equal(log.events.filter((e) => e.obj.event === 'xlm_watch_complete').length, 1);
  assert.deepEqual(log.events.filter((e) => e.level === 'error'), []);
  stop();
});

test('unknown and short payments raise separate actionable error alerts with their details', () => {
  const log = fakeLog();
  reportXlmSummary({
    address: 'GDUMMY',
    scanned: 2,
    credited: [{ invoiceId: 'inv_a', txHash: 'tx_ok', credits: 1000 }],
    unknown: [{ txHash: 'tx_no_memo', amount: '2.0000000', why: 'no memo' }],
    short: [{ invoiceId: 'inv_b', txHash: 'tx_short', why: 'paid 1 of 2 XLM' }],
    expired: 1,
    dryRun: false
  }, log);

  const info = log.events.filter((e) => e.level === 'info');
  assert.equal(info.length, 1);
  assert.equal(info[0].obj.event, 'xlm_watch_complete');
  assert.equal(info[0].obj.credited, 1);

  const errors = log.events.filter((e) => e.level === 'error');
  assert.equal(errors.length, 2);
  assert.deepEqual(errors.map((e) => [e.obj.event, e.obj.kind, e.obj.count]), [
    ['xlm_payment_attention', 'unknown', 1],
    ['xlm_payment_attention', 'short', 1]
  ]);
  assert.equal(errors[0].obj.items[0].txHash, 'tx_no_memo');
  assert.equal(errors[0].obj.items[0].why, 'no memo');
  assert.equal(errors[1].obj.items[0].invoiceId, 'inv_b');
  assert.equal(errors[1].obj.items[0].txHash, 'tx_short');
});

test('a clean summary emits only the completion event', () => {
  for (const summary of [okSummary(), { unknown: [], short: [] }]) {
    const log = fakeLog();
    reportXlmSummary(summary, log);
    assert.equal(log.events.length, 1);
    assert.equal(log.events[0].level, 'info');
    assert.equal(log.events[0].obj.event, 'xlm_watch_complete');
  }
});

test('a single attention kind still raises exactly one error', () => {
  for (const [key, kind] of [['unknown', 'unknown'], ['short', 'short']]) {
    const log = fakeLog();
    reportXlmSummary({ [key]: [{ txHash: 'tx1' }] }, log);
    const errors = log.events.filter((e) => e.level === 'error');
    assert.equal(errors.length, 1);
    assert.equal(errors[0].obj.kind, kind);
    assert.equal(errors[0].obj.count, 1);
  }
});

test('non-zero exits and timeouts reject with stdout/stderr retained', async () => {
  const failure = Object.assign(new Error('child failed'), {
    code: 1,
    stdout: '{"partial":true}',
    stderr: 'XLM_ADDRESS is not set'
  });
  await assert.rejects(
    () => runXlmWatch({ exec: async () => { throw failure; } }),
    (err) => {
      assert.equal(err, failure);
      assert.equal(err.stdout, '{"partial":true}');
      assert.equal(err.stderr, 'XLM_ADDRESS is not set');
      return true;
    }
  );

  const timeout = Object.assign(new Error('timed out'), { killed: true, code: null, stdout: '', stderr: '' });
  await assert.rejects(() => runXlmWatch({ exec: async () => { throw timeout; } }), /timed out/);
});

test('malformed watcher JSON rejects with the raw stdout and stderr attached', async () => {
  const exec = async () => ({ stdout: 'not-json', stderr: 'partial output' });
  await assert.rejects(
    () => runXlmWatch({ exec }),
    (err) => {
      assert.equal(err.stdout, 'not-json');
      assert.equal(err.stderr, 'partial output');
      return true;
    }
  );
});

test('a rejected run is logged and the next tick still succeeds', async () => {
  const timers = fakeTimers();
  const log = fakeLog();
  let calls = 0;
  const failure = Object.assign(new Error('spawn failed'), {
    code: 'ENOENT',
    stdout: '',
    stderr: 'missing binary'
  });
  const run = () => {
    calls++;
    if (calls === 1) return Promise.reject(failure);
    return okSummary();
  };
  const stop = startXlmWatcher({ intervalMs: 1000, timers, log, run });

  timers.tick();
  await flush();
  timers.tick();
  await flush();

  assert.equal(calls, 2);
  const failures = log.events.filter((e) => e.obj.event === 'xlm_watch_failure');
  assert.equal(failures.length, 1);
  assert.equal(failures[0].obj.err, 'spawn failed');
  assert.equal(failures[0].obj.code, 'ENOENT');
  assert.equal(failures[0].obj.stderr, 'missing binary');
  assert.equal(log.events.filter((e) => e.obj.event === 'xlm_watch_complete').length, 1);
  stop();
});

test('a synchronous runner throw is logged and the next tick still succeeds', async () => {
  const timers = fakeTimers();
  const log = fakeLog();
  let calls = 0;
  const run = () => {
    calls++;
    if (calls === 1) throw new Error('sync boom');
    return okSummary();
  };
  const stop = startXlmWatcher({ intervalMs: 1000, timers, log, run });

  timers.tick();
  await flush();
  timers.tick();
  await flush();

  assert.equal(calls, 2);
  assert.equal(log.events.filter((e) => e.obj.err === 'sync boom').length, 1);
  assert.equal(log.events.filter((e) => e.obj.event === 'xlm_watch_complete').length, 1);
  stop();
});

test('overlapping ticks cannot double-run and stop clears the exact timer', async () => {
  const timers = fakeTimers();
  const log = fakeLog();
  let release;
  let calls = 0;
  const run = () => {
    calls++;
    return new Promise((resolve) => { release = resolve; });
  };
  const stop = startXlmWatcher({ intervalMs: 1000, timers, log, run });

  timers.tick();
  assert.equal(calls, 1);
  timers.tick();
  assert.equal(calls, 1, 'a tick during an in-flight run must be skipped');

  release(okSummary());
  await flush();
  await flush();
  timers.tick();
  assert.equal(calls, 2, 'ticks resume once the in-flight run settles');
  await flush();

  stop();
  assert.equal(timers.cleared, timers.handle);
});

test('the shared router starts the scheduler exactly once at module evaluation', () => {
  const file = fileURLToPath(new URL('../lib/index.js', import.meta.url));
  const source = readFileSync(file, 'utf8');
  assert.match(source, /import \{ startXlmWatcherFromEnv \} from '\.\/billing\/xlmScheduler\.js';/);
  assert.equal(
    (source.match(/startXlmWatcherFromEnv\(\)/g) || []).length,
    1,
    'the worker must be started once, not per request'
  );
});

test('the operations runbook covers custody, reserve, secrets, price and alerts', () => {
  const file = fileURLToPath(new URL('../../docs/deployment.html', import.meta.url));
  const html = readFileSync(file, 'utf8');
  for (const needle of [
    'Freighter', 'Lobstr', 'we custody', 'recovery phrase',
    '1 XLM base reserve', 'horizon-testnet.stellar.org',
    'flyctl secrets set -a gplayapiv2', 'DATABASE_URL', 'XLM_ADDRESS',
    'XLM_PER_1000_CREDITS', 'XLM_WATCH_INTERVAL_MS=300000',
    '2 is a placeholder, not a production price', '300000 ms',
    'xlm_watch_failure', 'xlm_payment_attention', 'unknown', 'short',
    'xlm_watch_complete', 'npm run watch:xlm'
  ]) {
    assert.ok(html.includes(needle), `the runbook must mention ${needle}`);
  }
});
