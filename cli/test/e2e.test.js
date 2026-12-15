'use strict';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * End-to-end smoke: boot the real API with storage/auth off on an ephemeral
 * port and drive the actual `playpulse` binary. Only localhost is contacted;
 * the commands chosen never reach the Google Play upstream.
 */
const CLI_BIN = fileURLToPath(new URL('../bin/playpulse.js', import.meta.url));
const SERVER = fileURLToPath(new URL('../../api/server.js', import.meta.url));
const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function waitFor(url, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
      lastError = new Error(`HTTP ${response.status}`);
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for ${url}: ${lastError?.message}`);
}

function runBinary(args, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI_BIN, ...args], { env });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

function serverEnv(port) {
  const env = { ...process.env, PORT: String(port) };
  // Storage and auth off: no database, no external key, deterministic 401s.
  env.GPLAY_STORE = 'off';
  env.GPLAY_AUTH_MODE = 'off';
  env.GPLAY_REFILL_SCHEDULER = 'off';
  env.GPLAY_KEY_SWEEP = 'off';
  delete env.DATABASE_URL;
  delete env.TEST_DATABASE_URL;
  delete env.PLAYPULSE_API_KEY;
  delete env.GPLAY_API_KEY;
  return env;
}

test('real server + real binary smoke', { timeout: 60000 }, async (t) => {
  assert.ok(fs.existsSync(SERVER), 'api/server.js is missing');

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'playpulse-e2e-'));
  const port = await freePort();
  const server = spawn(process.execPath, [SERVER], {
    cwd: REPO_ROOT,
    env: serverEnv(port),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let serverLog = '';
  server.stdout.on('data', (chunk) => { serverLog += chunk; });
  server.stderr.on('data', (chunk) => { serverLog += chunk; });
  const exited = once(server, 'exit');

  t.after(async () => {
    if (server.exitCode === null) {
      server.kill('SIGTERM');
      await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 5000))]);
      if (server.exitCode === null) server.kill('SIGKILL');
    }
    fs.rmSync(root, { recursive: true, force: true });
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await waitFor(`${baseUrl}/healthz`);
  } catch (error) {
    throw new Error(`${error.message}\nserver log:\n${serverLog}`, { cause: error });
  }

  const env = {
    ...process.env,
    XDG_CONFIG_HOME: path.join(root, 'config'),
    NO_COLOR: '1'
  };
  delete env.PLAYPULSE_API_KEY;
  delete env.GPLAY_API_KEY;

  const version = await runBinary(['--version'], env);
  assert.equal(version.code, 0, version.stderr);
  assert.match(version.stdout.trim(), /^\d+\.\d+\.\d+$/);

  const help = await runBinary(['--help'], env);
  assert.equal(help.code, 0, help.stderr);
  assert.match(help.stdout, /\n\s+apps get\s/);
  assert.match(help.stdout, /\n\s+me credits\s/);

  const health = await runBinary(['health', '--json', '--base-url', baseUrl], env);
  assert.equal(health.code, 0, health.stderr);
  const report = JSON.parse(health.stdout);
  assert.equal(report.status, 'ok');

  const badFlag = await runBinary(['apps', 'get', 'com.a', '--nope'], env);
  assert.equal(badFlag.code, 2);
  assert.equal(badFlag.stdout, '');
  assert.match(badFlag.stderr, /--nope/);

  // /v2/me requires a key even with auth off, so this is a deterministic
  // problem+json response from the real server, with no upstream call.
  const problem = await runBinary(['me', 'credits', '--json', '--base-url', baseUrl], env);
  assert.equal(problem.code, 3, problem.stderr);
  assert.equal(problem.stdout, '');
  const payload = JSON.parse(problem.stderr);
  assert.equal(payload.error.status, 401);
  assert.match(payload.error.recovery, /playpulse login/);
});
