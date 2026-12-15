'use strict';

import os from 'node:os';
import { parseHeaders, parseInvocation } from './args.js';
import { DEFAULT_BASE_URL, normalizeBaseUrl, parseDuration, resolveSettings } from './config.js';
import { CliError, UsageError, errorPayload, formatErrorLine } from './errors.js';
import { EXIT_CODES } from './exitCodes.js';
import { commandHelp, findCommandByPath, globalHelp, unknownCommandMessage } from './help.js';
import { HttpClient } from './http.js';
import { createOutput, isColorEnabled } from './output.js';
import { COMMANDS } from './registry.js';
import { VERSION } from './version.js';

function detectJson(argv) {
  return argv.includes('--json');
}

function safeBaseUrl(getSettings) {
  try {
    return getSettings().baseUrl;
  } catch {
    return DEFAULT_BASE_URL;
  }
}

/**
 * Render a failure on stderr. In JSON mode the error is a JSON object so
 * stdout stays a pure API payload; human mode prints status, problem fields,
 * links, and recovery guidance.
 */
export function reportFailure(error, { json, stderr, color = false, baseUrl } = {}) {
  if (json) {
    stderr.write(`${JSON.stringify({ error: errorPayload(error, { baseUrl }) }, null, 2)}\n`);
  } else {
    stderr.write(`${formatErrorLine(error, { color, baseUrl })}\n`);
  }
  return error instanceof CliError ? error.exitCode : EXIT_CODES.ERROR;
}

/**
 * Execute the CLI. Returns the process exit code and never calls process.exit
 * so tests can drive every command in-process.
 */
export async function run(argv = process.argv.slice(2), io = {}) {
  const env = io.env ?? process.env;
  const homedir = io.homedir ?? os.homedir();
  const stdin = io.stdin ?? process.stdin;
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;
  const fetchImpl = io.fetch ?? globalThis.fetch;
  const commands = io.commands ?? COMMANDS;

  let invocation;
  try {
    invocation = parseInvocation(argv, commands);
  } catch (error) {
    return reportFailure(error, { json: detectJson(argv), stderr, color: false });
  }

  const { command, values, args } = invocation;
  const json = Boolean(values.json);
  const quiet = Boolean(values.quiet);
  const color = !values['no-color'] && isColorEnabled(stdout, env);
  const out = createOutput({ stdout, stderr, json, quiet, color });

  if (values.version) {
    out.result({ version: VERSION }, VERSION);
    return 0;
  }

  if (values.help) {
    if (command) {
      stdout.write(`${commandHelp(command, commands)}\n`);
      return 0;
    }
    const target = args.length ? findCommandByPath(commands, args) : undefined;
    stdout.write(`${target ? commandHelp(target, commands) : globalHelp(commands)}\n`);
    return 0;
  }

  if (command?.group) {
    stdout.write(`${commandHelp(command, commands)}\n`);
    return 0;
  }

  if (!command) {
    if (args.length === 0) {
      stdout.write(`${globalHelp(commands)}\n`);
      return 0;
    }
    return reportFailure(
      new UsageError(unknownCommandMessage(args.join(' '), commands)),
      { json, stderr, color }
    );
  }

  let headers;
  try {
    if (values['base-url'] !== undefined) normalizeBaseUrl(values['base-url']);
    if (values.timeout !== undefined) parseDuration(values.timeout);
    headers = parseHeaders(values.header);
  } catch (error) {
    return reportFailure(error, { json, stderr, color });
  }

  let settingsCache;
  const getSettings = () => {
    if (!settingsCache) settingsCache = resolveSettings({ values, env, homedir });
    return settingsCache;
  };
  const getClient = () => {
    const settings = getSettings();
    return new HttpClient({ ...settings, headers, fetchImpl });
  };

  try {
    return await command.run({
      values,
      args,
      env,
      homedir,
      stdin,
      stdout,
      stderr,
      out,
      commands,
      headers,
      json,
      quiet,
      getSettings,
      getClient
    });
  } catch (error) {
    return reportFailure(error, {
      json,
      stderr,
      color,
      baseUrl: safeBaseUrl(getSettings)
    });
  }
}
