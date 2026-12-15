'use strict';

import { UsageError } from '../errors.js';
import { pickOptions } from '../options.js';
import { renderAppList, renderCategories } from '../render.js';
import * as validate from '../validation.js';
import { apiData, printPayload } from './common.js';

async function runCategories(context) {
  validate.noExtra(context.args, 0, 'categories');
  const payload = await apiData(context, '/categories/');
  return printPayload(context, payload, renderCategories(payload));
}

async function runCollections(context) {
  validate.noExtra(context.args, 0, 'collections');
  const payload = await apiData(context, '/collections/');
  return printPayload(context, payload, renderCategories(payload));
}

async function runLists(context) {
  const { args, values } = context;
  validate.noExtra(args, 0, 'lists');
  if (values.category === undefined) {
    throw new UsageError('--category is required. Usage: playpulse lists --category <key> --collection <key>');
  }
  if (values.collection === undefined) {
    throw new UsageError('--collection is required. Usage: playpulse lists --category <key> --collection <key>');
  }
  const payload = await apiData(context, '/lists/', {
    query: {
      category: validate.nonEmpty(values.category, '--category'),
      collection: validate.nonEmpty(values.collection, '--collection'),
      num: values.num === undefined
        ? undefined
        : validate.integer(values.num, '--num', { min: 1, max: 100 }),
      start: values.start === undefined
        ? undefined
        : validate.integer(values.start, '--start', { min: 0, max: 200 }),
      country: validate.country(values.country),
      lang: validate.lang(values.lang),
      fullDetail: values['full-detail'] ? 'true' : undefined
    }
  });
  const human = [
    renderAppList(payload?.results),
    payload?.next ? `next: ${payload.next}` : ''
  ].filter(Boolean).join('\n');
  return printPayload(context, payload, human);
}

export const metaCommands = [
  {
    path: ['categories'],
    summary: 'List Play Store category keys',
    description: 'Print every category key accepted by `--category`.',
    usage: 'playpulse categories [--json]',
    examples: ['playpulse categories', 'playpulse categories --json'],
    run: runCategories
  },
  {
    path: ['collections'],
    summary: 'List Play Store collection keys',
    description: 'Print every collection key accepted by `--collection`.',
    usage: 'playpulse collections [--json]',
    examples: ['playpulse collections'],
    run: runCollections
  },
  {
    path: ['lists'],
    summary: 'List top apps for one category and collection',
    description: 'Read a top chart. Both --category and --collection are required; keys come from `playpulse categories` / `playpulse collections`.',
    usage: 'playpulse lists --category <key> --collection <key> [--num <n>] [--start <n>] [--full-detail] [--country <code>] [--lang <tag>]',
    examples: [
      'playpulse lists --category GAME --collection TOP_FREE',
      'playpulse lists --category FINANCE --collection TOP_GROSSING --num 20 --json'
    ],
    options: pickOptions(['category', 'collection', 'num', 'start', 'full-detail', 'country', 'lang']),
    route: {
      method: 'GET',
      path: '/lists/',
      query: ['category', 'collection', 'num', 'start', 'country', 'lang', 'fullDetail']
    },
    run: runLists
  }
];
