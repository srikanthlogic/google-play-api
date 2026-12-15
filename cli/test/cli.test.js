'use strict';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { VERSION } from '../src/version.js';
import { jsonResponse, problemResponse, recordingFetch, runCli } from './helpers.js';

function workspace(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'playpulse-cli-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const env = { XDG_CONFIG_HOME: path.join(root, 'config') };
  return {
    root,
    env,
    homedir: root,
    configPath: path.join(root, 'config', 'playpulse', 'config.json')
  };
}

test('--version, -V, and version print the package version', async (t) => {
  const { env, homedir } = workspace(t);
  for (const argv of [['--version'], ['-V'], ['version'], ['version', '--quiet']]) {
    const result = await runCli(argv, { env, homedir });
    assert.equal(result.code, 0);
    assert.equal(result.stdout, `${VERSION}\n`);
    assert.equal(result.stderr, '');
  }
});

test('version --json emits only the version object', async (t) => {
  const { env, homedir } = workspace(t);
  const result = await runCli(['version', '--json'], { env, homedir });
  assert.equal(result.code, 0);
  assert.deepEqual(JSON.parse(result.stdout), { version: VERSION });
  assert.equal(result.stderr, '');
});

test('--help lists commands, environment, and the locked exit-code table', async (t) => {
  const { env, homedir } = workspace(t);
  for (const argv of [['--help'], ['-h'], []]) {
    const result = await runCli(argv, { env, homedir });
    assert.equal(result.code, 0);
    assert.match(result.stdout, /Commands:/);
    assert.match(result.stdout, /playpulse login/);
    assert.match(result.stdout, /PLAYPULSE_API_KEY/);
    assert.match(result.stdout, /GPLAY_API_KEY/);
    assert.match(result.stdout, /Exit codes:/);
    for (let code = 0; code <= 6; code += 1) {
      assert.match(result.stdout, new RegExp(`\\n  ${code}  `));
    }
  }
});

test('command help works via help and --help', async (t) => {
  const { env, homedir } = workspace(t);
  for (const argv of [['help', 'login'], ['login', '--help'], ['--help', 'login']]) {
    const result = await runCli(argv, { env, homedir });
    assert.equal(result.code, 0);
    assert.match(result.stdout, /^playpulse login/);
    assert.match(result.stdout, /playpulse login \[--api-key/);
    assert.match(result.stdout, /Exit codes:/);
  }

  const missing = await runCli(['help', 'nope'], { env, homedir });
  assert.equal(missing.code, 2);
  assert.match(missing.stderr, /Unknown command 'nope'/);
});

test('login stores a key with 0600 permissions and never prints it in full', async (t) => {
  const { env, homedir, configPath } = workspace(t);
  const key = 'gpa_abcd1234_supersecretvalue';
  const result = await runCli(['login', '--api-key', key], { env, homedir });

  assert.equal(result.code, 0);
  assert.match(result.stdout, /Saved API key gpa_abcd…/);
  assert.match(result.stdout, /mode 0600/);
  assert.ok(!result.stdout.includes(key));
  assert.equal(result.stderr, '');
  assert.equal(fs.statSync(configPath).mode & 0o777, 0o600);
  assert.equal(JSON.parse(fs.readFileSync(configPath, 'utf8')).apiKey, key);
});

test('login --json keeps stdout pure and masks the key', async (t) => {
  const { env, homedir, configPath } = workspace(t);
  const key = 'gpa_abcd1234_supersecretvalue';
  const result = await runCli(['login', '--api-key', key, '--json'], { env, homedir });

  assert.equal(result.code, 0);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.ok, true);
  assert.equal(payload.apiKey, 'gpa_abcd…');
  assert.equal(payload.baseUrl, 'https://gplayapiv2.fly.dev/v2');
  assert.equal(payload.configPath, configPath);
  assert.ok(!result.stdout.includes(key));
  assert.ok(!result.stderr.includes(key));
  assert.equal(result.stderr, '');
});

test('login --api-key - reads a single key from stdin', async (t) => {
  const { env, homedir, configPath } = workspace(t);
  const result = await runCli(['login', '--api-key', '-'], {
    env,
    homedir,
    stdin: Readable.from(['  gpa_stdin1234_secret  \n'])
  });

  assert.equal(result.code, 0);
  assert.equal(JSON.parse(fs.readFileSync(configPath, 'utf8')).apiKey, 'gpa_stdin1234_secret');
});

test('login can take the key from PLAYPULSE_API_KEY and flags win', async (t) => {
  const { env, homedir, configPath } = workspace(t);
  const fromEnv = await runCli(['login', '--json'], {
    env: { ...env, PLAYPULSE_API_KEY: 'gpa_env1234_secret', GPLAY_API_KEY: 'gpa_legacy1234_secret' },
    homedir
  });
  assert.equal(fromEnv.code, 0);
  assert.equal(JSON.parse(fs.readFileSync(configPath, 'utf8')).apiKey, 'gpa_env1234_secret');
  assert.ok(!fromEnv.stdout.includes('gpa_env1234_secret'));

  await runCli(['login', '--api-key', 'gpa_flag1234_secret'], {
    env: { ...env, PLAYPULSE_API_KEY: 'gpa_env1234_secret' },
    homedir
  });
  assert.equal(JSON.parse(fs.readFileSync(configPath, 'utf8')).apiKey, 'gpa_flag1234_secret');
});

test('login without a key on a non-interactive terminal exits 2', async (t) => {
  const { env, homedir, configPath } = workspace(t);
  const result = await runCli(['login'], { env, homedir });

  assert.equal(result.code, 2);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /No API key provided/);
  assert.equal(fs.existsSync(configPath), false);
});

test('login rejects empty or whitespace keys without echoing them', async (t) => {
  const { env, homedir } = workspace(t);
  const empty = await runCli(['login', '--api-key', '   '], { env, homedir });
  assert.equal(empty.code, 2);
  assert.match(empty.stderr, /must not be empty/);

  const spaced = await runCli(['login', '--api-key', 'gpa_abcd1234_secret value'], { env, homedir });
  assert.equal(spaced.code, 2);
  assert.match(spaced.stderr, /must not contain whitespace/);
  assert.ok(!spaced.stderr.includes('gpa_abcd1234_secret'));
});

test('login persists a normalized base URL and keeps an existing one', async (t) => {
  const { env, homedir, configPath } = workspace(t);
  await runCli(['login', '--api-key', 'gpa_first1234_secret', '--base-url', 'http://localhost:3000'], { env, homedir });
  assert.equal(JSON.parse(fs.readFileSync(configPath, 'utf8')).baseUrl, 'http://localhost:3000/v2');

  await runCli(['login', '--api-key', 'gpa_second1234_secret'], { env, homedir });
  assert.deepEqual(JSON.parse(fs.readFileSync(configPath, 'utf8')), {
    apiKey: 'gpa_second1234_secret',
    baseUrl: 'http://localhost:3000/v2'
  });
});

test('login --quiet prints only the result line', async (t) => {
  const { env, homedir } = workspace(t);
  const result = await runCli(['login', '--api-key', 'gpa_abcd1234_secret', '--quiet'], { env, homedir });
  assert.equal(result.code, 0);
  assert.equal(result.stdout.trim().split('\n').length, 1);
  assert.match(result.stdout, /^Saved API key/);
});

test('logout removes the key and is idempotent', async (t) => {
  const { env, homedir, configPath } = workspace(t);
  await runCli(['login', '--api-key', 'gpa_abcd1234_secret'], { env, homedir });

  const first = await runCli(['logout', '--json'], { env, homedir });
  assert.equal(first.code, 0);
  assert.deepEqual(JSON.parse(first.stdout), { ok: true, removed: true, configPath });
  assert.equal(fs.existsSync(configPath), false);

  const second = await runCli(['logout'], { env, homedir });
  assert.equal(second.code, 0);
  assert.match(second.stdout, /No stored credentials/);
});

test('invalid flags, commands, and headers exit 2 without stdout', async (t) => {
  const { env, homedir } = workspace(t);
  const cases = [
    [['nope'], /Unknown command/],
    [['--bogus'], /Unknown option/],
    [['login', '--api-key', 'gpa_abcd1234_secret', '--header', 'nope'], /Invalid header/],
    [['login', '--api-key', 'gpa_abcd1234_secret', '--base-url', 'https://example.test/api'], /origin .* or end with \/v2/]
  ];
  for (const [argv, pattern] of cases) {
    const result = await runCli(argv, { env, homedir });
    assert.equal(result.code, 2, argv.join(' '));
    assert.equal(result.stdout, '');
    assert.match(result.stderr, pattern);
  }
});

test('errors in --json mode go to stderr and leave stdout empty', async (t) => {
  const { env, homedir } = workspace(t);
  const result = await runCli(['nope', '--json'], { env, homedir });
  assert.equal(result.code, 2);
  assert.equal(result.stdout, '');
  const payload = JSON.parse(result.stderr);
  assert.equal(payload.error.exitCode, 2);
  assert.match(payload.error.message, /Unknown command/);
});

test('color is disabled for non-TTY output and by NO_COLOR', async (t) => {
  const { env, homedir } = workspace(t);
  const plain = await runCli(['login', '--api-key', 'gpa_abcd1234_secret'], { env, homedir });
  assert.ok(!plain.stdout.includes('\u001b['));

  const noColor = await runCli(['login', '--api-key', 'gpa_abcd1234_secret'], {
    env: { ...env, NO_COLOR: '1' },
    homedir
  });
  assert.ok(!noColor.stdout.includes('\u001b['));
});

test('command handlers receive an authenticated client and preserve JSON purity', async (t) => {
  const { env, homedir } = workspace(t);
  const command = {
    path: ['ping'],
    summary: 'Ping the API',
    usage: 'playpulse ping',
    async run({ getClient, out }) {
      const response = await getClient().request('/ping');
      out.result(response.data, 'pong');
      return 0;
    }
  };
  const fetch = recordingFetch(jsonResponse({ pong: true }, { headers: { 'x-credits-charged': '1' } }));
  const result = await runCli(['ping', '--json'], {
    env: { ...env, PLAYPULSE_API_KEY: 'gpa_env1234_secret', PLAYPULSE_BASE_URL: 'http://api.test' },
    homedir,
    fetch,
    commands: [command]
  });

  assert.equal(result.code, 0);
  assert.deepEqual(JSON.parse(result.stdout), { pong: true });
  assert.equal(result.stderr, '');
  assert.equal(fetch.calls.length, 1);
  assert.equal(fetch.calls[0].url, 'http://api.test/v2/ping');
  assert.equal(fetch.calls[0].init.headers.get('authorization'), 'Bearer gpa_env1234_secret');
});

test('a ProblemError from a command maps to its exit code in both modes', async (t) => {
  const { env, homedir } = workspace(t);
  const command = {
    path: ['fail'],
    summary: 'Fail',
    usage: 'playpulse fail',
    async run({ getClient }) {
      await getClient().request('/fail');
      return 0;
    }
  };
  const fetch = recordingFetch(() => problemResponse(402, {
    status: 402,
    title: 'Insufficient credits',
    code: 'INSUFFICIENT_CREDITS',
    detail: 'Balance is 0.',
    links: { topup: '/v2/me/topup' }
  }));
  const makeOptions = () => ({
    env: { ...env, PLAYPULSE_API_KEY: 'gpa_env1234_secret' },
    homedir,
    fetch,
    commands: [command]
  });

  const json = await runCli(['fail', '--json'], makeOptions());
  assert.equal(json.code, 4);
  assert.equal(json.stdout, '');
  const payload = JSON.parse(json.stderr).error;
  assert.equal(payload.status, 402);
  assert.equal(payload.exitCode, 4);
  assert.deepEqual(payload.links, { topup: 'https://gplayapiv2.fly.dev/v2/me/topup' });

  const human = await runCli(['fail'], makeOptions());
  assert.equal(human.code, 4);
  assert.equal(human.stdout, '');
  assert.match(human.stderr, /402 Insufficient credits/);
  assert.match(human.stderr, /recovery: Your credit balance/);
  assert.ok(!human.stderr.includes('gpa_env1234_secret'));
});
