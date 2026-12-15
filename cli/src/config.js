'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ConfigError, UsageError, redactSecrets } from './errors.js';

export const DEFAULT_BASE_URL = 'https://gplayapiv2.fly.dev/v2';
export const DEFAULT_TIMEOUT_MS = 30000;
const MAX_TIMEOUT_MS = 24 * 60 * 60 * 1000;

const CONFIG_FILE_MODE = 0o600;
const CONFIG_DIR_MODE = 0o700;

/**
 * Accept either an API origin (`https://host`) or the documented `/v2` base
 * (`https://host/v2`) and return exactly one `/v2`-suffixed base with no
 * trailing slash.
 *
 * @param {string} raw
 * @returns {string}
 */
export function normalizeBaseUrl(raw) {
  const input = String(raw ?? '').trim();
  if (!input) {
    throw new UsageError('Base URL must not be empty.');
  }
  let url;
  try {
    url = new URL(input);
  } catch {
    throw new UsageError(`Invalid base URL: ${redactSecrets(input)}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new UsageError('Base URL must use http or https.');
  }
  if (url.username || url.password) {
    throw new UsageError('Base URL must not contain credentials.');
  }

  const pathname = url.pathname.replace(/\/+$/, '');
  if (pathname !== '' && pathname !== '/v2') {
    throw new UsageError('Base URL must be an origin (for example https://gplayapiv2.fly.dev) or end with /v2.');
  }
  url.pathname = pathname === '' ? '/v2' : pathname;
  url.search = '';
  url.hash = '';
  return url.toString();
}

/** @returns {{ env: NodeJS.ProcessEnv, homedir: string }} */
function configOptions({ env = process.env, homedir = os.homedir() } = {}) {
  return { env, homedir };
}

export function configDir(options = {}) {
  const { env, homedir } = configOptions(options);
  const xdg = typeof env.XDG_CONFIG_HOME === 'string' ? env.XDG_CONFIG_HOME.trim() : '';
  const base = xdg || path.join(homedir || os.homedir(), '.config');
  return path.join(base, 'playpulse');
}

export function configFile(options = {}) {
  return path.join(configDir(options), 'config.json');
}

function validateConfig(value, file) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ConfigError(`Config file must contain a JSON object: ${file}`);
  }
  if (value.apiKey !== undefined && typeof value.apiKey !== 'string') {
    throw new ConfigError(`Config file apiKey must be a string: ${file}`);
  }
  if (value.baseUrl !== undefined && typeof value.baseUrl !== 'string') {
    throw new ConfigError(`Config file baseUrl must be a string: ${file}`);
  }
  if (value.timeoutMs !== undefined
    && (!Number.isInteger(value.timeoutMs) || value.timeoutMs <= 0 || value.timeoutMs > MAX_TIMEOUT_MS)) {
    throw new ConfigError(`Config file timeoutMs must be a positive integer: ${file}`);
  }
  return value;
}

/**
 * Read the config file. A missing file is not an error. Corrupt JSON is a
 * ConfigError that names the path but never echoes file contents (they may
 * contain a key).
 */
export function readConfig(options = {}) {
  const file = configFile(options);
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw new ConfigError(`Could not read config file ${file}: ${error.message}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ConfigError(`Config file is not valid JSON: ${file}`);
  }
  return { ...validateConfig(parsed, file) };
}

/** Write the config atomically with 0600 file / 0700 directory permissions. */
export function writeConfig(config, options = {}) {
  const file = configFile(options);
  const dir = path.dirname(file);
  validateConfig(config, file);
  try {
    fs.mkdirSync(dir, { recursive: true, mode: CONFIG_DIR_MODE });
    fs.chmodSync(dir, CONFIG_DIR_MODE);
  } catch (error) {
    throw new ConfigError(`Could not create config directory ${dir}: ${error.message}`);
  }

  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmp, `${JSON.stringify(config, null, 2)}\n`, { mode: CONFIG_FILE_MODE });
    fs.chmodSync(tmp, CONFIG_FILE_MODE);
    fs.renameSync(tmp, file);
    fs.chmodSync(file, CONFIG_FILE_MODE);
  } catch (error) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // best effort cleanup
    }
    throw new ConfigError(`Could not write config file ${file}: ${error.message}`);
  }
  return file;
}

/**
 * Remove the stored API key while keeping unrelated preferences (for example
 * a custom base URL). A corrupt config file is deleted rather than blocking
 * logout.
 */
export function clearCredentials(options = {}) {
  const file = configFile(options);
  if (!fs.existsSync(file)) {
    return { removed: false, config: {} };
  }
  let config;
  try {
    config = readConfig(options);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    fs.rmSync(file, { force: true });
    return { removed: true, config: {} };
  }
  if (config.apiKey === undefined) {
    return { removed: false, config };
  }
  delete config.apiKey;
  if (Object.keys(config).length === 0) {
    fs.rmSync(file, { force: true });
  } else {
    writeConfig(config, options);
  }
  return { removed: true, config };
}

/** Parse `30`, `30s`, `500ms`, or `2m` into milliseconds. */
export function parseDuration(raw) {
  const input = String(raw ?? '').trim();
  const match = /^(\d+(?:\.\d+)?)(ms|s|m)?$/i.exec(input);
  if (!match) {
    throw new UsageError(`Invalid timeout '${redactSecrets(input)}'. Use seconds (30) or a duration such as 500ms, 30s, or 2m.`);
  }
  const amount = Number(match[1]);
  const unit = (match[2] || 's').toLowerCase();
  const multiplier = unit === 'ms' ? 1 : unit === 'm' ? 60000 : 1000;
  const ms = Math.round(amount * multiplier);
  if (!Number.isFinite(ms) || ms <= 0 || ms > MAX_TIMEOUT_MS) {
    throw new UsageError(`Timeout must be between 1ms and ${MAX_TIMEOUT_MS}ms.`);
  }
  return ms;
}

function parseTimeoutEnv(value) {
  const text = String(value).trim();
  if (!/^\d+$/.test(text)) {
    throw new UsageError('PLAYPULSE_TIMEOUT_MS must be a whole number of milliseconds.');
  }
  const ms = Number(text);
  if (ms <= 0 || ms > MAX_TIMEOUT_MS) {
    throw new UsageError(`PLAYPULSE_TIMEOUT_MS must be between 1 and ${MAX_TIMEOUT_MS}.`);
  }
  return ms;
}

export function resolveBaseUrl({ flag, env = process.env, config = {} } = {}) {
  if (flag !== undefined) return normalizeBaseUrl(flag);
  if (typeof env.PLAYPULSE_BASE_URL === 'string' && env.PLAYPULSE_BASE_URL.trim()) {
    return normalizeBaseUrl(env.PLAYPULSE_BASE_URL);
  }
  if (typeof config.baseUrl === 'string' && config.baseUrl.trim()) {
    return normalizeBaseUrl(config.baseUrl);
  }
  return DEFAULT_BASE_URL;
}

export function resolveTimeout({ flag, env = process.env, config = {} } = {}) {
  if (flag !== undefined) return parseDuration(flag);
  if (typeof env.PLAYPULSE_TIMEOUT_MS === 'string' && env.PLAYPULSE_TIMEOUT_MS.trim()) {
    return parseTimeoutEnv(env.PLAYPULSE_TIMEOUT_MS);
  }
  if (Number.isInteger(config.timeoutMs) && config.timeoutMs > 0) {
    return config.timeoutMs;
  }
  return DEFAULT_TIMEOUT_MS;
}

export function resolveApiKey({ flag, env = process.env, config = {} } = {}) {
  const candidates = [
    ['flag', flag],
    ['PLAYPULSE_API_KEY', env.PLAYPULSE_API_KEY],
    ['GPLAY_API_KEY', env.GPLAY_API_KEY],
    ['config', config.apiKey]
  ];
  for (const [source, value] of candidates) {
    if (typeof value !== 'string') continue;
    const key = value.trim();
    if (!key) continue;
    if (key === '-') {
      throw new UsageError('`--api-key -` is only supported by `playpulse login`.');
    }
    return { apiKey: key, apiKeySource: source };
  }
  return { apiKey: undefined, apiKeySource: 'none' };
}

/** Resolve effective settings in documented precedence order. */
export function resolveSettings({ values = {}, env = process.env, homedir = os.homedir() } = {}) {
  const config = readConfig({ env, homedir });
  const baseUrl = resolveBaseUrl({ flag: values['base-url'], env, config });
  const { apiKey, apiKeySource } = resolveApiKey({ flag: values['api-key'], env, config });
  const timeoutMs = resolveTimeout({ flag: values.timeout, env, config });
  return {
    baseUrl,
    apiKey,
    apiKeySource,
    timeoutMs,
    config,
    configPath: configFile({ env, homedir })
  };
}
