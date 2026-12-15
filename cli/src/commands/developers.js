'use strict';

import { UsageError } from '../errors.js';
import { pickOptions } from '../options.js';
import { renderAppList, renderDeveloperApps } from '../render.js';
import * as validate from '../validation.js';
import { apiData, apiRequest, developerPath, printPayload } from './common.js';

export const developersGroup = {
  path: ['developers'],
  group: true,
  summary: 'Read apps published by a developer',
  description: 'Read a developer catalog, either as one page or with a cursor.',
  usage: 'playpulse developers <command> [options]',
  examples: [
    'playpulse developers get "Wikimedia Foundation"',
    'playpulse developers apps "Wikimedia Foundation" --page-size 50'
  ]
};

async function runDevelopersGet(context) {
  const { args, values } = context;
  const devId = validate.devId(validate.positional(
    args, 0, 'devId', 'playpulse developers get <devId> [options]'
  ));
  validate.noExtra(args, 1, 'developers get');
  const payload = await apiData(context, developerPath(devId), {
    query: {
      num: values['page-size'] === undefined
        ? undefined
        : validate.integer(values['page-size'], '--page-size', { min: 1, max: 100 }),
      country: validate.country(values.country),
      lang: validate.lang(values.lang),
      fullDetail: values['full-detail'] ? 'true' : undefined
    }
  });
  return printPayload(context, payload, renderDeveloperApps(payload));
}

async function runDevelopersApps(context) {
  const { args, values } = context;
  const devId = validate.devId(validate.positional(
    args, 0, 'devId', 'playpulse developers apps <devId> [options]'
  ));
  validate.noExtra(args, 1, 'developers apps');
  const base = {
    pageSize: values['page-size'] === undefined
      ? undefined
      : validate.integer(values['page-size'], '--page-size', { min: 1, max: 100 }),
    country: validate.country(values.country),
    lang: validate.lang(values.lang)
  };

  if (!values.all) {
    const payload = await apiData(context, developerPath(devId, '/apps'), {
      query: { ...base, cursor: validate.cursor(values.cursor) }
    });
    const human = [
      renderAppList(payload?.results),
      payload?.nextToken ? `nextToken: ${payload.nextToken}` : ''
    ].filter(Boolean).join('\n');
    return printPayload(context, payload, human);
  }

  let cursor = validate.cursor(values.cursor);
  const results = [];
  let pages = 0;
  let credits = 0;
  for (;;) {
    const response = await apiRequest(context, developerPath(devId, '/apps'), {
      query: { ...base, cursor }
    });
    const payload = response.data;
    const page = Array.isArray(payload?.results) ? payload.results : [];
    results.push(...page);
    pages += 1;
    credits += response.creditsCharged ?? 0;
    context.out.note(`page ${pages}: ${page.length} results, ${credits} credits total`);
    if (!payload?.nextToken) break;
    if (pages >= 100) {
      throw new UsageError('--all stopped after 100 pages. Continue with --cursor and the last nextToken.');
    }
    cursor = payload.nextToken;
  }
  context.out.note(`--all complete: ${results.length} results across ${pages} pages`);
  return printPayload(context, { results, nextToken: null }, renderAppList(results));
}

export const developersCommands = [
  developersGroup,
  {
    path: ['developers', 'get'],
    summary: 'Get apps published by a developer',
    description: 'Fetch one developer page. Apps are URLs rewritten for the API base.',
    usage: 'playpulse developers get <devId> [--page-size <n>] [--full-detail] [--country <code>] [--lang <tag>]',
    examples: [
      'playpulse developers get "Wikimedia Foundation"',
      'playpulse developers get "Wikimedia Foundation" --page-size 20 --json'
    ],
    options: pickOptions(['page-size', 'full-detail', 'country', 'lang']),
    route: {
      method: 'GET',
      path: '/developers/:devId',
      query: ['num', 'country', 'lang', 'fullDetail']
    },
    run: runDevelopersGet
  },
  {
    path: ['developers', 'apps'],
    summary: 'Page through a developer catalog with a cursor',
    description: 'Use the cursor endpoint. --all follows nextToken; progress and cost go to stderr.',
    usage: 'playpulse developers apps <devId> [--page-size <n>] [--cursor <token>] [--all] [--country <code>] [--lang <tag>]',
    examples: [
      'playpulse developers apps "Wikimedia Foundation"',
      'playpulse developers apps "Wikimedia Foundation" --all --json'
    ],
    options: pickOptions(['page-size', 'cursor', 'all', 'country', 'lang']),
    route: {
      method: 'GET',
      path: '/developers/:devId/apps',
      query: ['pageSize', 'cursor', 'country', 'lang']
    },
    run: runDevelopersApps
  }
];
