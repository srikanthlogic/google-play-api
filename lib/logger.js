'use strict';

import pino from 'pino';
import { createRequire } from 'node:module';

const requireResolve = createRequire(import.meta.url);

// Pretty transport only when running outside production AND pino-pretty is
// actually installed — Docker builder stages run generateoas with dev deps
// omitted, and a missing transport target crashes pino at import time (#190).
function prettyTransport () {
  if (process.env.NODE_ENV === 'production') return undefined;
  try {
    requireResolve.resolve('pino-pretty');
    return { target: 'pino-pretty', options: { colorize: true } };
  } catch {
    return undefined;
  }
}

/** Header paths that must never reach log output (keys are bearer secrets). */
export const REDACT_PATHS = Object.freeze([
  'req.headers.authorization',
  'req.headers["x-api-key"]',
  'req.headers.cookie',
  'headers.authorization',
  'headers["x-api-key"]',
  'headers.cookie'
]);

const logger = pino({
  level: process.env.LOG_LEVEL || 'info',
  redact: { paths: REDACT_PATHS, censor: '[redacted]' },
  transport: prettyTransport()
});

export default logger;
