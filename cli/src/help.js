'use strict';

import { DEFAULT_BASE_URL, DEFAULT_TIMEOUT_MS } from './config.js';
import { EXIT_CODE_HELP } from './exitCodes.js';

export const GLOBAL_OPTION_HELP = Object.freeze([
  ['--base-url <url>', `API base URL, origin or /v2 (default: ${DEFAULT_BASE_URL}; env PLAYPULSE_BASE_URL)`],
  ['--api-key <key>', 'API key; use `-` with login to read stdin (env PLAYPULSE_API_KEY, then GPLAY_API_KEY)'],
  ['--timeout <duration>', `Request timeout, e.g. 30, 500ms, 2m (default: ${DEFAULT_TIMEOUT_MS / 1000}s; env PLAYPULSE_TIMEOUT_MS)`],
  ['--header <name:value>', 'Extra request header (repeatable), e.g. --header \'If-None-Match: "abc"\''],
  ['--json', 'Print only the API payload as JSON on stdout'],
  ['--quiet, -q', 'Minimal human output; diagnostics still go to stderr'],
  ['--no-color', 'Disable color (NO_COLOR is also honoured)'],
  ['--help, -h', 'Show help'],
  ['--version, -V', 'Print the CLI version']
]);

const ENVIRONMENT_HELP = Object.freeze([
  ['PLAYPULSE_BASE_URL', 'API base URL (origin or /v2)'],
  ['PLAYPULSE_API_KEY', 'API key (preferred)'],
  ['GPLAY_API_KEY', 'Existing scripts/docs compatibility alias'],
  ['PLAYPULSE_TIMEOUT_MS', 'Request timeout in milliseconds'],
  ['XDG_CONFIG_HOME', 'Config root (default: ~/.config)'],
  ['NO_COLOR', 'Disable color when set']
]);

function padRows(rows) {
  const width = rows.reduce((max, [left]) => Math.max(max, left.length), 0);
  return rows.map(([left, right]) => `  ${left.padEnd(width)}  ${right}`).join('\n');
}

function exitCodeRows() {
  return EXIT_CODE_HELP.map(([code, description]) => [String(code), description]);
}

export function globalHelp(commands) {
  const commandRows = commands.map((command) => [
    command.path.join(' '),
    command.summary
  ]);
  return [
    'playpulse — Google Play data and account management from the command line',
    '',
    'Usage:',
    '  playpulse <command> [options]',
    '  playpulse help [command]',
    '',
    'Commands:',
    padRows(commandRows),
    '',
    'Global options:',
    padRows(GLOBAL_OPTION_HELP),
    '',
    'Environment:',
    padRows(ENVIRONMENT_HELP),
    '',
    'Exit codes:',
    padRows(exitCodeRows()),
    '',
    'Examples:',
    '  playpulse login --api-key "$GPLAY_API_KEY"',
    '  playpulse version --json',
    '',
    'Run `playpulse help <command>` for command-specific help.'
  ].join('\n');
}

export function commandHelp(command) {
  const lines = [
    `playpulse ${command.path.join(' ')}`,
    '',
    command.description || command.summary,
    '',
    'Usage:',
    `  ${command.usage}`
  ];
  if (command.optionHelp?.length) {
    lines.push('', 'Options:', padRows(command.optionHelp));
  }
  lines.push('', 'Global options:', padRows(GLOBAL_OPTION_HELP));
  if (command.examples?.length) {
    lines.push('', 'Examples:');
    for (const example of command.examples) lines.push(`  ${example}`);
  }
  lines.push('', 'Exit codes:', padRows(exitCodeRows()));
  return lines.join('\n');
}

export function findCommandByPath(commands, parts) {
  return commands.find((command) => command.path.length === parts.length
    && command.path.every((part, index) => part === parts[index]));
}

export function unknownCommandMessage(name, commands) {
  const available = commands.map((command) => command.path.join(' ')).join(', ');
  return `Unknown command '${name}'. Available commands: ${available}. Run \`playpulse --help\` for usage.`;
}
