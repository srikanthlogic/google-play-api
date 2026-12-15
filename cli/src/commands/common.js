'use strict';

import fs from 'node:fs/promises';
import { UsageError } from '../errors.js';
import { readStream } from '../prompt.js';

export function appPath(appId) {
  return `/apps/${encodeURIComponent(appId)}`;
}

export function developerPath(devId, suffix = '') {
  return `/developers/${encodeURIComponent(devId)}${suffix}`;
}

/** Perform one API request and report the actual credit spend on stderr. */
export async function apiRequest(context, path, options = {}) {
  const response = await context.getClient().request(path, options);
  if (response.creditsCharged !== null && response.creditsCharged !== undefined) {
    context.out.note(`credits charged: ${response.creditsCharged}`);
  }
  return response;
}

export async function apiData(context, path, options = {}) {
  return (await apiRequest(context, path, options)).data;
}

export function printPayload(context, payload, human) {
  context.out.result(payload, human);
  return 0;
}

/**
 * Resolve `<value>`, `@file`, or `-` (stdin) for GraphQL inputs. A `@file`
 * that cannot be read is a usage error, never a network call.
 */
export async function inputValue(value, { stdin, flag }) {
  const text = String(value ?? '');
  if (text === '-') {
    return (await readStream(stdin)).trim();
  }
  if (text.startsWith('@')) {
    const file = text.slice(1);
    if (!file) throw new UsageError(`${flag} expects a file path after @.`);
    try {
      return (await fs.readFile(file, 'utf8')).trim();
    } catch (error) {
      throw new UsageError(`Could not read ${flag} file ${file}: ${error.message}`);
    }
  }
  return text;
}
