'use strict';

const ANSI = Object.freeze({
  reset: 0,
  bold: 1,
  dim: 2,
  red: 31,
  green: 32,
  yellow: 33,
  cyan: 36
});

/** Color is only used for a TTY and is disabled by NO_COLOR / TERM=dumb. */
export function isColorEnabled(stream, env = process.env) {
  if (!stream?.isTTY) return false;
  if (env.NO_COLOR !== undefined) return false;
  if (env.TERM === 'dumb') return false;
  return true;
}

export function createStyler(enabled) {
  const paint = (code) => (text) => (enabled ? `\u001b[${code}m${text}\u001b[${ANSI.reset}m` : String(text));
  return {
    bold: paint(ANSI.bold),
    dim: paint(ANSI.dim),
    red: paint(ANSI.red),
    green: paint(ANSI.green),
    yellow: paint(ANSI.yellow),
    cyan: paint(ANSI.cyan)
  };
}

function writeLine(stream, text) {
  const value = String(text ?? '');
  stream.write(value.endsWith('\n') ? value : `${value}\n`);
}

/**
 * Output contract:
 * - `result` is the one machine-readable line: JSON in `--json` mode, a short
 *   human summary otherwise.
 * - `detail` is human-only and suppressed by `--quiet`.
 * - `note` is diagnostics/progress and always goes to stderr.
 * - `error` always writes to stderr.
 *
 * In JSON mode nothing except the API payload ever reaches stdout.
 */
export function createOutput({ stdout, stderr, json = false, quiet = false, color = false }) {
  const style = createStyler(color);
  return {
    json,
    quiet,
    style,
    result(value, text) {
      if (json) {
        writeLine(stdout, JSON.stringify(value, null, 2));
      } else {
        writeLine(stdout, text);
      }
    },
    detail(text) {
      if (!json && !quiet) writeLine(stdout, text);
    },
    note(text) {
      if (!quiet) writeLine(stderr, text);
    },
    error(text) {
      writeLine(stderr, text);
    }
  };
}

/** Basic two-column rendering for human output; JSON mode is untouched. */
export function renderKeyValues(rows, { indent = '  ' } = {}) {
  const width = rows.reduce((max, [key]) => Math.max(max, String(key).length), 0);
  return rows
    .map(([key, value]) => `${indent}${String(key).padEnd(width)}  ${value ?? ''}`)
    .join('\n');
}
