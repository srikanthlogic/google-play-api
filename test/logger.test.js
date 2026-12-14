'use strict';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Writable } from 'node:stream';
import pino from 'pino';

import { REDACT_PATHS } from '../lib/logger.js';

// #259: the log sink must never receive bearer tokens or cookies. The
// production logger is configured with REDACT_PATHS + '[redacted]' censor in
// lib/logger.js; these tests pin the path list and prove pino applies it, so a
// future edit to the redact config fails loudly instead of leaking secrets.

test('#259 REDACT_PATHS covers authorization, x-api-key and cookie headers', () => {
  for (const path of [
    'req.headers.authorization',
    'req.headers.cookie',
    'headers.authorization',
    'headers.cookie'
  ]) {
    assert.ok(REDACT_PATHS.includes(path), `missing redaction path: ${path}`);
  }
  // The bracket form covers the hyphenated header name.
  assert.ok(REDACT_PATHS.some((p) => p.includes('x-api-key')));
});

test('#259 pino redaction (as configured by lib/logger.js) strips bearer tokens', async () => {
  const chunks = [];
  const stream = new Writable({
    write (chunk, _encoding, callback) {
      chunks.push(chunk.toString());
      callback();
    }
  });
  const logger = pino({ level: 'info', redact: { paths: REDACT_PATHS, censor: '[redacted]' } }, stream);

  logger.info({
    req: {
      headers: {
        authorization: 'Bearer gpa_secretprobe123',
        'x-api-key': 'gpa_secretprobe456',
        cookie: 'pp_session=secretprobe789'
      }
    },
    headers: { authorization: 'Bearer gpa_secretprobe123' },
    requestId: 'probe-1'
  }, 'probe');

  // pino writes synchronously to a plain stream; give the tick a chance anyway.
  await new Promise((resolve) => setImmediate(resolve));
  const output = chunks.join('');
  assert.match(output, /"requestId":"probe-1"/, 'line must still carry the correlation id');
  assert.equal(output.includes('gpa_secretprobe123'), false, 'authorization token leaked into the log line');
  assert.equal(output.includes('gpa_secretprobe456'), false, 'x-api-key token leaked into the log line');
  assert.equal(output.includes('secretprobe789'), false, 'cookie value leaked into the log line');
  assert.match(output, /\[redacted\]/);
});
