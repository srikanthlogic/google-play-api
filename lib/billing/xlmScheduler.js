'use strict';

/**
 * D6a (#217): schedule the one-shot XLM reconciler from `scripts/xlm-watch.mjs`.
 *
 * The reconciler is deliberately executed as a child process: importing it into
 * this web process would run its top-level main(), close the shared store and
 * call process.exit on failure. Here a single unref'd interval runs it, with a
 * synchronous in-flight guard so a slow poll can never overlap the next tick.
 *
 * Scheduling is opt-in via XLM_WATCH_INTERVAL_MS (milliseconds, positive
 * integer). Unset means no timer at all, so importing lib/index.js never starts
 * a worker the operator did not ask for. Wallet custody, Fly secrets and the
 * production price are operator actions documented in docs/billing.html.
 */

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

import logger from '../logger.js';

const DEFAULT_XLM_WATCH_INTERVAL_MS = 5 * 60 * 1000;
const WATCH_OUTPUT_BUFFER = 10 * 1024 * 1024;

/** Absolute path so the worker does not depend on the process's cwd. */
export const WATCH_SCRIPT_PATH = fileURLToPath(new URL('../../scripts/xlm-watch.mjs', import.meta.url));

const execFileAsync = promisify(execFile);

/**
 * Run one watcher pass and return its JSON summary. `exec` is injectable so
 * tests never spawn a real child. Spawn/non-zero-exit/timeout errors from
 * execFile already carry stdout/stderr; a malformed summary gets them attached
 * so the caller can log the same detail for every failure mode.
 */
export async function runXlmWatch({
  intervalMs = DEFAULT_XLM_WATCH_INTERVAL_MS,
  exec = execFileAsync,
  script = WATCH_SCRIPT_PATH,
  nodeBinary = process.execPath,
  env = process.env
} = {}) {
  const { stdout, stderr } = await exec(nodeBinary, [script], {
    env,
    timeout: intervalMs,
    maxBuffer: WATCH_OUTPUT_BUFFER
  });

  let summary;
  try {
    summary = JSON.parse(stdout);
  } catch (err) {
    err.stdout = stdout;
    err.stderr = stderr;
    throw err;
  }
  return summary;
}

/** A completed run is always visible; attention cases are separate errors. */
export function reportXlmSummary(summary, log = logger) {
  const view = summary && typeof summary === 'object' ? summary : {};
  const credited = Array.isArray(view.credited) ? view.credited : [];
  const unknown = Array.isArray(view.unknown) ? view.unknown : [];
  const short = Array.isArray(view.short) ? view.short : [];

  log.info({
    event: 'xlm_watch_complete',
    address: view.address,
    scanned: view.scanned,
    credited: credited.length,
    expired: view.expired,
    dryRun: view.dryRun
  }, 'XLM watcher completed');

  // A payment with no/mismatched memo or below the invoice amount means a
  // customer paid and got nothing. Silence here is the dangerous outcome, so
  // each kind is its own ERROR event an operator can alert on.
  if (unknown.length > 0) {
    log.error({
      event: 'xlm_payment_attention',
      kind: 'unknown',
      count: unknown.length,
      items: unknown
    }, 'XLM payments need attention: unmatched memo');
  }
  if (short.length > 0) {
    log.error({
      event: 'xlm_payment_attention',
      kind: 'short',
      count: short.length,
      items: short
    }, 'XLM payments need attention: underpayment');
  }
}

function reportXlmFailure(err, log) {
  log.error({
    event: 'xlm_watch_failure',
    err: err?.message || String(err),
    code: err?.code,
    stdout: err?.stdout,
    stderr: err?.stderr
  }, 'XLM watcher run failed');
}

/**
 * Start one interval. `timers`, `run` and `log` are injectable for tests. The
 * returned stop() clears the exact handle; unref() keeps short-lived processes
 * (e.g. the OpenAPI generator) from being held open by the worker.
 */
export function startXlmWatcher({
  intervalMs = DEFAULT_XLM_WATCH_INTERVAL_MS,
  run = runXlmWatch,
  timers = globalThis,
  log = logger
} = {}) {
  if (!Number.isInteger(intervalMs) || intervalMs <= 0) {
    throw new Error('XLM watch interval must be a positive integer number of milliseconds');
  }

  let inFlight = false;
  const tick = () => {
    if (inFlight) return;
    inFlight = true;

    let pending;
    try {
      pending = run();
    } catch (err) {
      inFlight = false;
      try {
        reportXlmFailure(err, log);
      } catch { /* a failing logger must never take the worker down */ }
      return;
    }

    Promise.resolve(pending)
      .then((summary) => reportXlmSummary(summary, log))
      .catch((err) => reportXlmFailure(err, log))
      .finally(() => { inFlight = false; })
      .catch(() => {}); // a failing logger must never take the worker down
  };

  const handle = timers.setInterval(tick, intervalMs);
  if (handle && typeof handle.unref === 'function') handle.unref();

  return function stop () {
    timers.clearInterval(handle);
  };
}

/**
 * Module-evaluation entry point used by lib/index.js. Unset, empty and `0`
 * disable the worker silently; any other invalid value logs a configuration
 * error but never crashes module import.
 */
export function startXlmWatcherFromEnv(deps = {}) {
  const raw = process.env.XLM_WATCH_INTERVAL_MS;
  const text = raw === undefined ? '' : String(raw).trim();
  if (text === '' || text === '0') return undefined;

  const intervalMs = Number(text);
  if (!Number.isInteger(intervalMs) || intervalMs <= 0) {
    (deps.log || logger).error({
      event: 'xlm_watch_config_error',
      value: raw
    }, 'Invalid XLM_WATCH_INTERVAL_MS; XLM watcher disabled');
    return undefined;
  }

  return startXlmWatcher(Object.assign({}, deps, { intervalMs }));
}

export default { runXlmWatch, reportXlmSummary, startXlmWatcher, startXlmWatcherFromEnv, WATCH_SCRIPT_PATH };
