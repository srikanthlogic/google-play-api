'use strict';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { readSecret, readStream } from '../src/prompt.js';
import { UsageError } from '../src/errors.js';
import { createSink } from './helpers.js';

function fakeTty() {
  const tty = new EventEmitter();
  tty.isTTY = true;
  tty.isRaw = false;
  tty.modes = [];
  tty.setRawMode = (value) => {
    tty.modes.push(value);
    tty.isRaw = value;
  };
  tty.resume = () => {};
  tty.pause = () => {};
  tty.setEncoding = () => {};
  return tty;
}

test('readStream reads piped stdin', async () => {
  assert.equal(await readStream(Readable.from(['gpa_abc', '_123\n'])), 'gpa_abc_123\n');
});

test('readSecret prompts without echoing and restores terminal mode', async () => {
  const tty = fakeTty();
  const stderr = createSink();
  const secret = readSecret({ stdin: tty, stderr: stderr.stream });

  assert.equal(stderr.read(), 'API key: ');
  tty.emit('data', 'gpa_abc');
  tty.emit('data', '\u007f');
  tty.emit('data', '\r');

  assert.equal(await secret, 'gpa_ab');
  assert.equal(stderr.read(), 'API key: \n');
  assert.equal(tty.isRaw, false);
  assert.deepEqual(tty.modes, [true, false]);
});

test('readSecret supports a custom prompt and cancellation', async () => {
  const tty = fakeTty();
  const stderr = createSink();
  const secret = readSecret({ stdin: tty, stderr: stderr.stream, prompt: 'Token: ' });
  assert.equal(stderr.read(), 'Token: ');

  tty.emit('data', '\u0003');
  await assert.rejects(secret, (error) => {
    assert.ok(error instanceof UsageError);
    assert.match(error.message, /cancelled/);
    return true;
  });
  assert.equal(tty.isRaw, false);
});
