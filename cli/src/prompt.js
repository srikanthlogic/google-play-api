'use strict';

import readline from 'node:readline/promises';
import { UsageError } from './errors.js';

/** Read all of a stream as UTF-8. */
export async function readStream(stream) {
  stream.setEncoding?.('utf8');
  let text = '';
  for await (const chunk of stream) {
    text += chunk;
  }
  return text;
}

/**
 * Ask a yes/no question. Non-interactive stdin is refused so a script can
 * never destroy a credential because a prompt silently read EOF.
 */
export async function confirm({ stdin, stderr, message, yes = false }) {
  if (yes) return true;
  if (!stdin?.isTTY) {
    throw new UsageError(`${message} Re-run with --yes to confirm in a non-interactive session.`);
  }
  const rl = readline.createInterface({ input: stdin, output: stderr });
  try {
    const answer = await rl.question(`${message} [y/N] `);
    return /^y(?:es)?$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}

/**
 * Read a secret. Piped stdin works without echo; a TTY prompt is written to
 * stderr and input is not echoed. `readStream` is used when `--api-key -`.
 */
export async function readSecret({ stdin, stderr, prompt = 'API key: ' }) {
  if (!stdin?.isTTY || typeof stdin.setRawMode !== 'function') {
    return (await readStream(stdin)).trim();
  }

  stderr.write(prompt);
  return new Promise((resolve, reject) => {
    const wasRaw = Boolean(stdin.isRaw);
    let value = '';
    let settled = false;

    const cleanup = () => {
      stdin.off('data', onData);
      try {
        stdin.setRawMode(wasRaw);
      } catch {
        // ignore terminals that cannot restore raw mode
      }
      stdin.pause?.();
    };

    const finish = (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      stderr.write('\n');
      if (error) reject(error);
      else resolve(value);
    };

    const onData = (chunk) => {
      for (const char of String(chunk)) {
        if (char === '\r' || char === '\n') {
          finish();
          return;
        }
        if (char === '\u0003' || char === '\u0004') {
          finish(new UsageError('Login cancelled.'));
          return;
        }
        if (char === '\u007f' || char === '\b') {
          value = [...value].slice(0, -1).join('');
          continue;
        }
        // Ignore escape sequences (arrow keys, paste markers) and control codes.
        if (char >= ' ') value += char;
      }
    };

    stdin.setRawMode(true);
    stdin.resume?.();
    stdin.setEncoding('utf8');
    stdin.on('data', onData);
  });
}
