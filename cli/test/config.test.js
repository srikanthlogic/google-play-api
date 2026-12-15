'use strict';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_BASE_URL,
  DEFAULT_TIMEOUT_MS,
  clearCredentials,
  configDir,
  configFile,
  normalizeBaseUrl,
  parseDuration,
  readConfig,
  resolveApiKey,
  resolveBaseUrl,
  resolveSettings,
  resolveTimeout,
  writeConfig
} from '../src/config.js';

function tempConfig(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'playpulse-config-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return {
    home,
    env: { XDG_CONFIG_HOME: path.join(home, 'config') },
    options: { homedir: home, env: { XDG_CONFIG_HOME: path.join(home, 'config') } }
  };
}

test('normalizeBaseUrl accepts an origin or /v2 base and never doubles /v2', () => {
  assert.equal(normalizeBaseUrl('https://gplayapiv2.fly.dev'), 'https://gplayapiv2.fly.dev/v2');
  assert.equal(normalizeBaseUrl('https://gplayapiv2.fly.dev/'), 'https://gplayapiv2.fly.dev/v2');
  assert.equal(normalizeBaseUrl('https://gplayapiv2.fly.dev/v2'), 'https://gplayapiv2.fly.dev/v2');
  assert.equal(normalizeBaseUrl('https://gplayapiv2.fly.dev/v2/'), 'https://gplayapiv2.fly.dev/v2');
  assert.equal(normalizeBaseUrl('http://localhost:3000'), 'http://localhost:3000/v2');
  assert.equal(normalizeBaseUrl('http://localhost:3000/v2?x=1#frag'), 'http://localhost:3000/v2');
});

test('normalizeBaseUrl rejects unsupported URLs', () => {
  assert.throws(() => normalizeBaseUrl(''), /must not be empty/);
  assert.throws(() => normalizeBaseUrl('not a url'), /Invalid base URL/);
  assert.throws(() => normalizeBaseUrl('ftp://example.com'), /http or https/);
  assert.throws(() => normalizeBaseUrl('https://example.com/api'), /origin .* or end with \/v2/);
  assert.throws(() => normalizeBaseUrl('https://user:pass@example.com'), /must not contain credentials/);
});

test('config path follows XDG_CONFIG_HOME and falls back to ~/.config', () => {
  assert.equal(
    configFile({ env: { XDG_CONFIG_HOME: '/tmp/xdg' }, homedir: '/home/user' }),
    path.join('/tmp/xdg', 'playpulse', 'config.json')
  );
  assert.equal(
    configFile({ env: {}, homedir: '/home/user' }),
    path.join('/home/user', '.config', 'playpulse', 'config.json')
  );
  assert.equal(
    configDir({ env: { XDG_CONFIG_HOME: '  ' }, homedir: '/home/user' }),
    path.join('/home/user', '.config', 'playpulse')
  );
});

test('readConfig returns an empty object when no file exists', (t) => {
  const { options } = tempConfig(t);
  assert.deepEqual(readConfig(options), {});
});

test('writeConfig uses 0600 for the file and 0700 for the directory', (t) => {
  const { options } = tempConfig(t);
  const file = writeConfig({ apiKey: 'gpa_abcd1234_secret', baseUrl: 'https://example.test/v2' }, options);

  assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(readConfig(options), {
    apiKey: 'gpa_abcd1234_secret',
    baseUrl: 'https://example.test/v2'
  });
});

test('clearCredentials removes the key but keeps a custom base URL', (t) => {
  const { options } = tempConfig(t);
  writeConfig({ apiKey: 'gpa_abcd1234_secret', baseUrl: 'http://localhost:3000/v2' }, options);

  assert.deepEqual(clearCredentials(options), {
    removed: true,
    config: { baseUrl: 'http://localhost:3000/v2' }
  });
  assert.deepEqual(readConfig(options), { baseUrl: 'http://localhost:3000/v2' });
});

test('clearCredentials deletes a config file that only held the key', (t) => {
  const { options } = tempConfig(t);
  const file = writeConfig({ apiKey: 'gpa_abcd1234_secret' }, options);

  assert.equal(clearCredentials(options).removed, true);
  assert.equal(fs.existsSync(file), false);
  assert.deepEqual(clearCredentials(options), { removed: false, config: {} });
});

test('corrupt config is an error that does not echo file contents', (t) => {
  const { options } = tempConfig(t);
  const file = configFile(options);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{"apiKey": "gpa_secret_should_not_leak"');

  assert.throws(
    () => readConfig(options),
    (error) => /not valid JSON/.test(error.message) && !error.message.includes('gpa_secret_should_not_leak')
  );
  assert.equal(clearCredentials(options).removed, true);
  assert.equal(fs.existsSync(file), false);
});

test('base URL precedence is flag > env > config > production default', () => {
  const env = { PLAYPULSE_BASE_URL: 'http://env.test' };
  const config = { baseUrl: 'http://config.test/v2' };

  assert.equal(resolveBaseUrl({ flag: 'http://flag.test', env, config }), 'http://flag.test/v2');
  assert.equal(resolveBaseUrl({ env, config }), 'http://env.test/v2');
  assert.equal(resolveBaseUrl({ env: {}, config }), 'http://config.test/v2');
  assert.equal(resolveBaseUrl({ env: {}, config: {} }), DEFAULT_BASE_URL);
});

test('API key precedence is flag > PLAYPULSE_API_KEY > GPLAY_API_KEY > config', () => {
  const env = {
    PLAYPULSE_API_KEY: 'gpa_playpulse_value',
    GPLAY_API_KEY: 'gpa_legacy_value'
  };
  const config = { apiKey: 'gpa_config_value' };

  assert.deepEqual(
    resolveApiKey({ flag: 'gpa_flag_value', env, config }),
    { apiKey: 'gpa_flag_value', apiKeySource: 'flag' }
  );
  assert.deepEqual(
    resolveApiKey({ env, config }),
    { apiKey: 'gpa_playpulse_value', apiKeySource: 'PLAYPULSE_API_KEY' }
  );
  assert.deepEqual(
    resolveApiKey({ env: { GPLAY_API_KEY: 'gpa_legacy_value' }, config }),
    { apiKey: 'gpa_legacy_value', apiKeySource: 'GPLAY_API_KEY' }
  );
  assert.deepEqual(
    resolveApiKey({ env: {}, config }),
    { apiKey: 'gpa_config_value', apiKeySource: 'config' }
  );
  assert.deepEqual(resolveApiKey({ env: {}, config: {} }), { apiKey: undefined, apiKeySource: 'none' });
  assert.deepEqual(
    resolveApiKey({ flag: '  gpa_trimmed_value  ', env: {}, config: {} }),
    { apiKey: 'gpa_trimmed_value', apiKeySource: 'flag' }
  );
  assert.throws(() => resolveApiKey({ flag: '-', env: {}, config: {} }), /only supported by `playpulse login`/);
});

test('timeout precedence and duration parsing', () => {
  assert.equal(DEFAULT_TIMEOUT_MS, 30000);
  assert.equal(parseDuration('30'), 30000);
  assert.equal(parseDuration('30s'), 30000);
  assert.equal(parseDuration('500ms'), 500);
  assert.equal(parseDuration('2m'), 120000);
  assert.throws(() => parseDuration('0'), /between 1ms/);
  assert.throws(() => parseDuration('abc'), /Invalid timeout/);

  const env = { PLAYPULSE_TIMEOUT_MS: '1500' };
  const config = { timeoutMs: 2000 };
  assert.equal(resolveTimeout({ flag: '250ms', env, config }), 250);
  assert.equal(resolveTimeout({ env, config }), 1500);
  assert.equal(resolveTimeout({ env: {}, config }), 2000);
  assert.equal(resolveTimeout({ env: {}, config: {} }), DEFAULT_TIMEOUT_MS);
  assert.throws(() => resolveTimeout({ env: { PLAYPULSE_TIMEOUT_MS: 'soon' }, config: {} }), /whole number/);
});

test('resolveSettings reads the config file and reports its path', (t) => {
  const { options } = tempConfig(t);
  writeConfig({ apiKey: 'gpa_abcd1234_secret', baseUrl: 'http://localhost:3000/v2', timeoutMs: 5000 }, options);

  const settings = resolveSettings({ values: {}, ...options });
  assert.equal(settings.baseUrl, 'http://localhost:3000/v2');
  assert.equal(settings.apiKey, 'gpa_abcd1234_secret');
  assert.equal(settings.apiKeySource, 'config');
  assert.equal(settings.timeoutMs, 5000);
  assert.equal(settings.configPath, configFile(options));

  const overridden = resolveSettings({ values: { 'base-url': 'http://flag.test', timeout: '1s' }, ...options });
  assert.equal(overridden.baseUrl, 'http://flag.test/v2');
  assert.equal(overridden.timeoutMs, 1000);
});
