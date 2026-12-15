'use strict';

/**
 * Stable exit codes for `playpulse`.
 *
 * Scripts and CI depend on these values. Keep the table in sync with
 * `--help`, `cli/README.md`, and `test/exitCodes.test.js`.
 */
export const EXIT_CODES = Object.freeze({
  OK: 0,
  ERROR: 1,
  USAGE: 2,
  AUTH: 3,
  CREDITS: 4,
  RATE_LIMIT: 5,
  NETWORK: 6
});

export const EXIT_CODE_HELP = Object.freeze([
  [EXIT_CODES.OK, 'success'],
  [EXIT_CODES.ERROR, 'unexpected error or unclassified API failure'],
  [EXIT_CODES.USAGE, 'usage or validation error'],
  [EXIT_CODES.AUTH, 'authentication or authorization failure (401/403)'],
  [EXIT_CODES.CREDITS, 'insufficient credits or quota (402)'],
  [EXIT_CODES.RATE_LIMIT, 'rate limited (429)'],
  [EXIT_CODES.NETWORK, 'network, upstream availability, or timeout failure']
]);

/**
 * Map an HTTP status to the CLI exit code.
 *
 * 400/422 are local/remote validation problems, 401/403 authentication,
 * 402 credits, 429 rate limiting, and 408/502/503/504 network or upstream
 * availability. Everything else (including 404 and unclassified 5xx) is a
 * generic failure, so callers can still branch on the documented set.
 *
 * @param {number} status
 * @returns {number}
 */
export function exitCodeForStatus(status) {
  const code = Number(status);
  if (!Number.isInteger(code)) return EXIT_CODES.ERROR;
  if (code === 400 || code === 422) return EXIT_CODES.USAGE;
  if (code === 401 || code === 403) return EXIT_CODES.AUTH;
  if (code === 402) return EXIT_CODES.CREDITS;
  if (code === 429) return EXIT_CODES.RATE_LIMIT;
  if ([408, 502, 503, 504].includes(code)) return EXIT_CODES.NETWORK;
  return EXIT_CODES.ERROR;
}
