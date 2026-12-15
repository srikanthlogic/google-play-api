'use strict';

import {
  normalizeBaseUrl,
  readConfig,
  resolveBaseUrl,
  writeConfig
} from '../config.js';
import { UsageError, maskApiKey } from '../errors.js';
import { readSecret, readStream } from '../prompt.js';

async function extractKey({ values, env, stdin, stderr }) {
  const flag = values['api-key'];
  if (flag === '-') {
    return (await readStream(stdin)).trim();
  }
  if (flag !== undefined) {
    return String(flag).trim();
  }
  for (const value of [env.PLAYPULSE_API_KEY, env.GPLAY_API_KEY]) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  if (!stdin?.isTTY) {
    throw new UsageError('No API key provided. Pass --api-key <key>, use --api-key - to read stdin, or set PLAYPULSE_API_KEY.');
  }
  return (await readSecret({ stdin, stderr })).trim();
}

export async function runLogin({ values, env, homedir, stdin, stderr, out }) {
  const key = await extractKey({ values, env, stdin, stderr });
  if (!key) {
    throw new UsageError('API key must not be empty.');
  }
  if (/\s/.test(key)) {
    throw new UsageError('API key must not contain whitespace.');
  }

  const config = readConfig({ env, homedir });
  const baseUrl = resolveBaseUrl({ flag: values['base-url'], env, config });
  const next = { ...config, apiKey: key };
  if (values['base-url'] !== undefined) {
    next.baseUrl = normalizeBaseUrl(values['base-url']);
  }
  const file = writeConfig(next, { env, homedir });
  const masked = maskApiKey(key);

  out.result(
    { ok: true, configPath: file, baseUrl, apiKey: masked },
    `Saved API key ${masked} for ${baseUrl}`
  );
  out.detail(`Config: ${file} (mode 0600)`);
  return 0;
}
