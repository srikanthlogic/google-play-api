'use strict';

import { UsageError } from '../errors.js';
import { EXIT_CODES } from '../exitCodes.js';
import { OPTIONS, pickOptions } from '../options.js';
import { confirm } from '../prompt.js';
import {
  REVEAL_WARNING,
  renderCreatedKey,
  renderCredits,
  renderInvoices,
  renderKeys,
  renderRevokedKey,
  renderRotatedKey,
  renderTopup,
  renderUsage
} from '../render.js';
import * as validate from '../validation.js';
import { apiData, printPayload } from './common.js';

export const meGroup = {
  path: ['me'],
  group: true,
  summary: 'Credits, usage, keys, and XLM top-ups for your account',
  description: 'Read your balance and usage, manage API keys, and create/inspect XLM top-up invoices. Requires an API key or a dashboard session.',
  usage: 'playpulse me <command> [options]',
  examples: [
    'playpulse me credits',
    'playpulse me keys list',
    'playpulse me topup --credits 500'
  ]
};

async function runMeCredits(context) {
  validate.noExtra(context.args, 0, 'me credits');
  const payload = await apiData(context, '/me/credits');
  return printPayload(context, payload, renderCredits(payload));
}

async function runMeUsage(context) {
  const { args, values } = context;
  validate.noExtra(args, 0, 'me usage');
  const from = values.from === undefined ? undefined : validate.calendarDate(values.from, '--from');
  const to = values.to === undefined ? undefined : validate.calendarDate(values.to, '--to');
  if (from && to && from > to) {
    throw new UsageError('--from must be on or before --to.');
  }
  const groupBy = values['group-by'] === undefined
    ? undefined
    : validate.oneOf(values['group-by'], OPTIONS['group-by'].values, '--group-by');
  const payload = await apiData(context, '/me/usage', {
    query: { from, to, groupBy }
  });
  return printPayload(context, payload, renderUsage(payload));
}

async function runMeKeysList(context) {
  validate.noExtra(context.args, 0, 'me keys list');
  const payload = await apiData(context, '/me/keys');
  return printPayload(context, payload, renderKeys(payload));
}

async function runMeKeysCreate(context) {
  const { args, values, out } = context;
  validate.noExtra(args, 0, 'me keys create');
  const name = values.name === undefined ? undefined : validate.nonEmpty(values.name, '--name');
  if (name !== undefined && name.length > 60) {
    throw new UsageError('--name must be at most 60 characters.');
  }
  const payload = await apiData(context, '/me/keys', {
    method: 'POST',
    body: name === undefined ? {} : { name }
  });
  if (context.json) out.error(REVEAL_WARNING);
  return printPayload(context, payload, `${REVEAL_WARNING}\n\n${renderCreatedKey(payload)}`);
}

async function runMeKeysRevoke(context) {
  const { args, values, stdin, stderr, out } = context;
  const prefix = validate.keyPrefix(validate.positional(
    args, 0, 'prefix', 'playpulse me keys revoke <prefix> [--yes]'
  ));
  validate.noExtra(args, 1, 'me keys revoke');
  const confirmed = await confirm({
    stdin,
    stderr,
    yes: Boolean(values.yes),
    message: `Revoke API key ${prefix}? This cannot be undone.`
  });
  if (!confirmed) {
    out.error('Revoke cancelled; the key is unchanged.');
    return EXIT_CODES.ERROR;
  }
  const payload = await apiData(context, `/me/keys/${encodeURIComponent(prefix)}`, { method: 'DELETE' });
  return printPayload(context, payload, renderRevokedKey(payload));
}

async function runMeKeysRotate(context) {
  const { args, values, out } = context;
  const prefix = validate.keyPrefix(validate.positional(
    args, 0, 'prefix', 'playpulse me keys rotate <prefix> [--grace-hours 0-168]'
  ));
  validate.noExtra(args, 1, 'me keys rotate');
  const graceHours = values['grace-hours'] === undefined
    ? 24
    : validate.integer(values['grace-hours'], '--grace-hours', { min: 0, max: 168 });
  const payload = await apiData(context, `/me/keys/${encodeURIComponent(prefix)}/rotate`, {
    method: 'POST',
    body: { graceHours }
  });
  if (context.json) out.error(REVEAL_WARNING);
  return printPayload(context, payload, `${REVEAL_WARNING}\n\n${renderRotatedKey(payload)}`);
}

async function runMeTopup(context) {
  const { args, values } = context;
  validate.noExtra(args, 0, 'me topup');
  if (values.credits === undefined) {
    throw new UsageError('--credits is required. Usage: playpulse me topup --credits <positive integer>');
  }
  const credits = validate.integer(values.credits, '--credits', { min: 1, max: Number.MAX_SAFE_INTEGER });
  const payload = await apiData(context, '/me/topup', {
    method: 'POST',
    body: { credits }
  });
  return printPayload(context, payload, renderTopup(payload));
}

async function runMeInvoices(context) {
  validate.noExtra(context.args, 0, 'me invoices');
  const payload = await apiData(context, '/me/invoices');
  return printPayload(context, payload, renderInvoices(payload));
}

export const meCommands = [
  meGroup,
  {
    path: ['me', 'credits'],
    summary: 'Show plan, balance, and weekly spend',
    description: 'Read balance, weekly allowance and spend, balance cap, and active key count.',
    usage: 'playpulse me credits [--json]',
    examples: ['playpulse me credits', 'playpulse me credits --json'],
    route: { method: 'GET', path: '/me/credits' },
    run: runMeCredits
  },
  {
    path: ['me', 'usage'],
    summary: 'Show usage by endpoint, day, or key',
    description: 'Read usage rollups. The default range is the last 30 days; ranges are at most 366 days.',
    usage: 'playpulse me usage [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--group-by endpoint|day|key]',
    examples: [
      'playpulse me usage',
      'playpulse me usage --from 2026-01-01 --to 2026-01-31 --group-by day'
    ],
    options: pickOptions(['from', 'to', 'group-by']),
    route: { method: 'GET', path: '/me/usage', query: ['from', 'to', 'groupBy'] },
    run: runMeUsage
  },
  {
    path: ['me', 'keys'],
    group: true,
    summary: 'List, create, revoke, or rotate API keys',
    description: 'API keys are identified by prefix. A full secret is returned only by create and rotate.',
    usage: 'playpulse me keys <command> [options]',
    examples: ['playpulse me keys list', 'playpulse me keys create --name ci']
  },
  {
    path: ['me', 'keys', 'list'],
    summary: 'List API keys',
    description: 'Show prefix, name, status (including expired rotation windows), creation time, grace window, and last four characters.',
    usage: 'playpulse me keys list [--json]',
    examples: ['playpulse me keys list'],
    route: { method: 'GET', path: '/me/keys' },
    run: runMeKeysList
  },
  {
    path: ['me', 'keys', 'create'],
    summary: 'Create an API key and reveal it once',
    description: 'Create a key. The full secret is printed once, never stored by the CLI, and cannot be retrieved again.',
    usage: 'playpulse me keys create [--name <name>]',
    examples: ['playpulse me keys create --name ci', 'playpulse me keys create --json > key.json'],
    options: pickOptions(['name']),
    route: { method: 'POST', path: '/me/keys', body: ['name'] },
    run: runMeKeysCreate
  },
  {
    path: ['me', 'keys', 'revoke'],
    summary: 'Revoke an API key',
    description: 'Revoke one of your keys by prefix. Asks for confirmation unless --yes is passed.',
    usage: 'playpulse me keys revoke <prefix> [--yes]',
    examples: ['playpulse me keys revoke abcd234567 --yes'],
    options: pickOptions(['yes']),
    route: { method: 'DELETE', path: '/me/keys/:prefix' },
    run: runMeKeysRevoke
  },
  {
    path: ['me', 'keys', 'rotate'],
    summary: 'Rotate an API key and reveal the replacement once',
    description: 'Create a replacement key and keep the old one active for a grace window (default 24 hours, max 168).',
    usage: 'playpulse me keys rotate <prefix> [--grace-hours 0-168]',
    examples: ['playpulse me keys rotate abcd234567', 'playpulse me keys rotate abcd234567 --grace-hours 48'],
    options: pickOptions(['grace-hours']),
    route: { method: 'POST', path: '/me/keys/:prefix/rotate', body: ['graceHours'] },
    run: runMeKeysRotate
  },
  {
    path: ['me', 'topup'],
    summary: 'Create an XLM top-up invoice',
    description: 'Create (or reuse) a top-up invoice and print the exact address, memo, amount, and expiry. Memo matching is mandatory.',
    usage: 'playpulse me topup --credits <positive integer>',
    examples: ['playpulse me topup --credits 500', 'playpulse me topup --credits 500 --json'],
    options: pickOptions(['credits']),
    route: { method: 'POST', path: '/me/topup', body: ['credits'] },
    run: runMeTopup
  },
  {
    path: ['me', 'invoices'],
    summary: 'List top-up invoices',
    description: 'List invoice status, credits, exact XLM amount, memo, transaction hash, and timestamps.',
    usage: 'playpulse me invoices [--json]',
    examples: ['playpulse me invoices', 'playpulse me invoices --json'],
    route: { method: 'GET', path: '/me/invoices' },
    run: runMeInvoices
  }
];
