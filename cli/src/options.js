'use strict';

/**
 * Reusable flag definitions. `help`/`valueName` are consumed by the help
 * renderer; `type`/`short`/`multiple` are consumed by node:util parseArgs.
 */
export const OPTIONS = Object.freeze({
  country: { type: 'string', valueName: 'code', help: 'ISO 3166-1 alpha-2 country code (default: API default)' },
  lang: { type: 'string', valueName: 'tag', help: 'BCP-47 language tag (default: API default)' },
  fields: { type: 'string', valueName: 'list', help: 'Comma-separated app field names' },
  'page-size': { type: 'string', valueName: 'n', param: 'pageSize', help: 'Results per page (1-100)' },
  category: { type: 'string', valueName: 'key', help: 'Play Store category key (see `playpulse categories`)' },
  collection: { type: 'string', valueName: 'key', help: 'Play Store collection key (see `playpulse collections`)' },
  cursor: { type: 'string', valueName: 'token', help: 'Cursor from a previous response nextToken' },
  all: { type: 'boolean', help: 'Follow nextToken until the last page; progress and cost go to stderr' },
  price: { type: 'string', valueName: 'filter', values: ['all', 'free', 'paid'], help: 'Price filter: all, free, or paid' },
  'full-detail': { type: 'boolean', param: 'fullDetail', help: 'Request full app detail where the API supports it' },
  concurrency: { type: 'string', valueName: 'n', help: 'Batch concurrency (1-20; default 5)' },
  short: { type: 'boolean', help: 'Return unique permission names only' },
  countries: { type: 'string', valueName: 'list', help: 'Comma-separated ISO country codes (max 30)' },
  'no-seed': { type: 'boolean', param: 'seed', help: 'Do not seed a baseline when history is empty' },
  since: { type: 'string', valueName: 'date', help: 'Only changes after this date (YYYY-MM-DD or ISO 8601)' },
  sort: { type: 'string', valueName: 'order', values: ['helpful', 'rated', 'newest'], help: 'Sort order: helpful, rated, or newest' },
  score: { type: 'string', valueName: '1-5', help: 'Filter reviews by star score (1-5)' },
  device: { type: 'string', valueName: 'type', values: ['mobile', 'tablet', 'watch', 'chromebook', 'tv'], help: 'Device filter: mobile, tablet, watch, chromebook, or tv' },
  num: { type: 'string', valueName: 'n', help: 'Number of results (endpoint-specific maximum)' },
  'pagination-token': { type: 'string', valueName: 'token', param: 'nextPaginationToken', help: 'Continue from a previous nextPaginationToken' },
  userdata: { type: 'boolean', help: 'Include user-identifying review fields' },
  replies: { type: 'boolean', help: 'Include developer replies' },
  format: { type: 'string', valueName: 'ndjson|csv', values: ['ndjson', 'csv'], help: 'Export format (default ndjson)' },
  output: { type: 'string', valueName: 'path|-', help: 'Write the export to a file, or - for stdout (default)' },
  start: { type: 'string', valueName: 'n', help: 'Offset into a list-backed endpoint (0-200)' },
  query: { type: 'string', valueName: 'graphql', help: 'GraphQL document, @file, or - for stdin' },
  variables: { type: 'string', valueName: 'json|@file', help: 'GraphQL variables as JSON or @file' },
  probe: { type: 'boolean', help: 'Perform a live upstream probe' },
  name: { type: 'string', valueName: 'name', help: 'Key name (1-60 characters)' },
  yes: { type: 'boolean', help: 'Confirm destructive actions without prompting' },
  'grace-hours': { type: 'string', valueName: '0-168', help: 'Rotation grace window in hours (default 24)' },
  from: { type: 'string', valueName: 'YYYY-MM-DD', help: 'First day of the usage range (UTC)' },
  to: { type: 'string', valueName: 'YYYY-MM-DD', help: 'Last day of the usage range (UTC)' },
  'group-by': { type: 'string', valueName: 'endpoint|day|key', param: 'groupBy', values: ['endpoint', 'day', 'key'], help: 'Usage grouping (default endpoint)' },
  credits: { type: 'string', valueName: 'n', help: 'Credits to purchase (positive integer)' }
});

export function pickOptions(names) {
  const selected = {};
  for (const name of names) {
    if (!OPTIONS[name]) throw new Error(`Unknown option metadata: ${name}`);
    selected[name] = OPTIONS[name];
  }
  return selected;
}
