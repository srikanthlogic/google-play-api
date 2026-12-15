'use strict';

import { parseArgs } from 'node:util';
import { UsageError, redactSecrets } from './errors.js';

export const GLOBAL_OPTIONS = Object.freeze({
  'base-url': { type: 'string' },
  'api-key': { type: 'string' },
  timeout: { type: 'string' },
  header: { type: 'string', multiple: true },
  json: { type: 'boolean' },
  quiet: { type: 'boolean', short: 'q' },
  'no-color': { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'V' }
});

const GLOBAL_VALUE_FLAGS = new Set(
  Object.entries(GLOBAL_OPTIONS)
    .filter(([, definition]) => definition.type === 'string')
    .map(([name]) => name)
);

function splitLongOption(arg) {
  const body = arg.slice(2);
  const equals = body.indexOf('=');
  if (equals === -1) return [body, undefined];
  return [body.slice(0, equals), body.slice(equals + 1)];
}

function nextPositional(argv, start) {
  for (let index = start; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--') return argv[index + 1];
    if (arg.startsWith('--')) {
      const [name, inlineValue] = splitLongOption(arg);
      if (inlineValue === undefined && GLOBAL_VALUE_FLAGS.has(name)) index += 1;
      continue;
    }
    if (arg.startsWith('-') && arg !== '-') continue;
    return arg;
  }
  return undefined;
}

/**
 * Find the command path in argv while skipping global options. Command flags
 * may follow the command; global options may appear anywhere. A group is
 * returned only when no deeper registered command matches.
 */
export function resolveCommand(argv, commands) {
  const positionals = [];
  let groupMatch = null;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--') break;
    if (arg.startsWith('--')) {
      const [name, inlineValue] = splitLongOption(arg);
      if (inlineValue === undefined && GLOBAL_VALUE_FLAGS.has(name)) index += 1;
      continue;
    }
    if (arg.startsWith('-') && arg !== '-') continue;
    positionals.push(arg);

    const exact = commands.find((command) => command.path.length === positionals.length
      && command.path.every((part, position) => part === positionals[position]));
    if (!exact) continue;

    const next = nextPositional(argv, index + 1);
    const child = next && commands.find((command) => command.path.length === exact.path.length + 1
      && exact.path.every((part, position) => command.path[position] === part)
      && command.path[command.path.length - 1] === next);
    if (child) continue;
    if (exact.run) return { command: exact, positionals };
    groupMatch = exact;
  }
  if (groupMatch && positionals.length === groupMatch.path.length) {
    return { command: groupMatch, positionals };
  }
  return { command: null, positionals };
}

function usageFromParseError(error) {
  if (error?.code && String(error.code).startsWith('ERR_PARSE_ARGS')) {
    const message = String(error.message).split('. To specify a positional argument')[0];
    return new UsageError(message);
  }
  return error;
}

/**
 * @param {string[]} argv
 * @param {Array<{path: string[], options?: object}>} commands
 */
export function parseInvocation(argv, commands) {
  const resolved = resolveCommand(argv, commands);
  const options = resolved.command
    ? { ...GLOBAL_OPTIONS, ...(resolved.command.options ?? {}) }
    : GLOBAL_OPTIONS;
  let parsed;
  try {
    parsed = parseArgs({ args: argv, options, allowPositionals: true, strict: true });
  } catch (error) {
    throw usageFromParseError(error);
  }

  if (!resolved.command) {
    return { command: null, values: parsed.values, args: parsed.positionals };
  }
  const positionals = parsed.positionals;
  const matches = resolved.command.path.every((part, index) => positionals[index] === part);
  if (!matches) {
    throw new UsageError(`Unknown command: ${positionals.join(' ') || '(none)'}`);
  }
  return {
    command: resolved.command,
    values: parsed.values,
    args: positionals.slice(resolved.command.path.length)
  };
}

const HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

/** Parse repeatable `--header Name: value` into a plain header map. */
export function parseHeaders(raw) {
  const entries = raw === undefined ? [] : Array.isArray(raw) ? raw : [raw];
  const headers = {};
  for (const entry of entries) {
    const text = String(entry);
    const colon = text.indexOf(':');
    if (colon <= 0) {
      throw new UsageError(`Invalid header '${redactSecrets(text)}'. Use --header 'Name: value'.`);
    }
    const name = text.slice(0, colon).trim();
    const value = text.slice(colon + 1).trim();
    if (!HEADER_NAME.test(name)) {
      throw new UsageError(`Invalid header name '${redactSecrets(name)}'.`);
    }
    headers[name.toLowerCase()] = value;
  }
  return headers;
}

/** Convert parsed flags into the values object used by settings resolution. */
export function globalFlagValues(values) {
  return {
    'base-url': values['base-url'],
    'api-key': values['api-key'],
    timeout: values.timeout
  };
}
