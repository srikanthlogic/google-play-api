'use strict';

import { Readable } from 'node:stream';
import { run } from '../src/cli.js';

export function createSink({ isTTY = false } = {}) {
  let text = '';
  return {
    stream: {
      isTTY,
      write(chunk) {
        text += String(chunk);
        return true;
      }
    },
    read() {
      return text;
    }
  };
}

export async function runCli(argv, options = {}) {
  const stdout = createSink();
  const stderr = createSink();
  const code = await run(argv, {
    env: options.env ?? {},
    homedir: options.homedir,
    stdout: stdout.stream,
    stderr: stderr.stream,
    stdin: options.stdin ?? Readable.from([]),
    fetch: options.fetch,
    commands: options.commands
  });
  return { code, stdout: stdout.read(), stderr: stderr.read() };
}

export function jsonResponse(body, { status = 200, headers = {} } = {}) {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers }
  });
}

export function problemResponse(status, body, { headers = {} } = {}) {
  return new Response(body === undefined ? null : (typeof body === 'string' ? body : JSON.stringify(body)), {
    status,
    headers: { 'content-type': 'application/problem+json', ...headers }
  });
}

export function recordingFetch(response) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init });
    return typeof response === 'function' ? response(url, init) : response;
  };
  fetch.calls = calls;
  return fetch;
}
