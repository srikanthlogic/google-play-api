'use strict';

import { UsageError } from '../errors.js';
import { OPTIONS, pickOptions } from '../options.js';
import {
  renderAppDetail,
  renderAppList,
  renderAvailability,
  renderBatch,
  renderChanges,
  renderDataSafety,
  renderHistory,
  renderPermissions,
  renderSuggest
} from '../render.js';
import * as validate from '../validation.js';
import { apiData, apiRequest, appPath, printPayload } from './common.js';

export const appsGroup = {
  path: ['apps'],
  group: true,
  summary: 'Read app details, search results, reviews, and history',
  description: 'Read Google Play app details, search, suggestions, similar apps, batches, permissions, data safety, availability, and history.',
  usage: 'playpulse apps <command> [options]',
  examples: [
    'playpulse apps get com.spotify.music --country US',
    'playpulse apps search "podcast app" --page-size 10',
    'playpulse apps history com.spotify.music'
  ]
};

async function runAppsGet(context) {
  const { args, values } = context;
  const appId = validate.appId(validate.positional(args, 0, 'appId', 'playpulse apps get <appId> [options]'));
  validate.noExtra(args, 1, 'apps get');
  const payload = await apiData(context, appPath(appId), {
    query: {
      country: validate.country(values.country),
      lang: validate.lang(values.lang),
      fields: validate.fields(values.fields)
    }
  });
  return printPayload(context, payload, renderAppDetail(payload));
}

async function runAppsSearch(context) {
  const { args, values } = context;
  const term = validate.nonEmpty(validate.positional(args, 0, 'query', 'playpulse apps search <query> [options]'), 'query');
  validate.noExtra(args, 1, 'apps search');

  const base = {
    q: term,
    pageSize: values['page-size'] === undefined ? undefined : validate.integer(values['page-size'], '--page-size', { min: 1, max: 100 }),
    price: values.price === undefined ? undefined : validate.oneOf(values.price, OPTIONS.price.values, '--price'),
    fullDetail: values['full-detail'] ? 'true' : undefined,
    country: validate.country(values.country),
    lang: validate.lang(values.lang)
  };

  if (!values.all) {
    const payload = await apiData(context, '/apps/search', {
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
    const response = await apiRequest(context, '/apps/search', { query: { ...base, cursor } });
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
  const payload = { results, nextToken: null };
  context.out.note(`--all complete: ${results.length} results across ${pages} pages`);
  return printPayload(context, payload, renderAppList(results));
}

async function runAppsSuggest(context) {
  const { args, values } = context;
  const term = validate.nonEmpty(validate.positional(args, 0, 'query', 'playpulse apps suggest <query> [options]'), 'query');
  validate.noExtra(args, 1, 'apps suggest');
  const payload = await apiData(context, '/suggest', {
    query: {
      q: term,
      country: validate.country(values.country),
      lang: validate.lang(values.lang)
    }
  });
  return printPayload(context, payload, renderSuggest(payload));
}

async function runAppsSimilar(context) {
  const { args, values } = context;
  const appId = validate.appId(validate.positional(args, 0, 'appId', 'playpulse apps similar <appId> [options]'));
  validate.noExtra(args, 1, 'apps similar');
  const payload = await apiData(context, `${appPath(appId)}/similar`, {
    query: {
      country: validate.country(values.country),
      lang: validate.lang(values.lang),
      fullDetail: values['full-detail'] ? 'true' : undefined
    }
  });
  return printPayload(context, payload, renderAppList(payload?.results));
}

async function runAppsBatch(context) {
  const { args, values } = context;
  if (args.length === 0) {
    throw new UsageError('Missing appId(s). Usage: playpulse apps batch <appId...> [options]');
  }
  const appIds = [...new Set(args.map((id) => validate.appId(id)))];
  if (appIds.length > 20) {
    throw new UsageError(`apps batch supports at most 20 app IDs (got ${appIds.length}).`);
  }
  const body = { appIds };
  if (values.concurrency !== undefined) {
    body.concurrency = validate.integer(values.concurrency, '--concurrency', { min: 1, max: 20 });
  }
  const payload = await apiData(context, '/apps/batch', {
    method: 'POST',
    query: {
      country: validate.country(values.country),
      lang: validate.lang(values.lang),
      fields: validate.fields(values.fields)
    },
    body
  });
  return printPayload(context, payload, renderBatch(payload));
}

async function runAppsPermissions(context) {
  const { args, values } = context;
  const appId = validate.appId(validate.positional(args, 0, 'appId', 'playpulse apps permissions <appId> [options]'));
  validate.noExtra(args, 1, 'apps permissions');
  const payload = await apiData(context, `${appPath(appId)}/permissions`, {
    query: {
      country: validate.country(values.country),
      lang: validate.lang(values.lang),
      short: values.short ? 'true' : undefined
    }
  });
  return printPayload(context, payload, renderPermissions(payload));
}

async function runAppsDataSafety(context) {
  const { args, values } = context;
  const appId = validate.appId(validate.positional(args, 0, 'appId', 'playpulse apps datasafety <appId> [options]'));
  validate.noExtra(args, 1, 'apps datasafety');
  const payload = await apiData(context, `${appPath(appId)}/datasafety`, {
    query: {
      country: validate.country(values.country),
      lang: validate.lang(values.lang)
    }
  });
  return printPayload(context, payload, renderDataSafety(payload));
}

async function runAppsAvailability(context) {
  const { args, values } = context;
  const appId = validate.appId(validate.positional(args, 0, 'appId', 'playpulse apps availability <appId> --countries US,DE'));
  validate.noExtra(args, 1, 'apps availability');
  if (values.countries === undefined) {
    throw new UsageError('--countries is required. Usage: playpulse apps availability <appId> --countries US,DE');
  }
  const payload = await apiData(context, `${appPath(appId)}/availability`, {
    query: { countries: validate.countries(values.countries, 30) }
  });
  return printPayload(context, payload, renderAvailability(payload));
}

async function runAppsHistory(context) {
  const { args, values } = context;
  const appId = validate.appId(validate.positional(args, 0, 'appId', 'playpulse apps history <appId> [options]'));
  validate.noExtra(args, 1, 'apps history');
  const payload = await apiData(context, `${appPath(appId)}/history`, {
    query: {
      country: validate.country(values.country),
      lang: validate.lang(values.lang),
      seed: validate.seedQuery(values)
    }
  });
  return printPayload(context, payload, renderHistory(payload));
}

async function runAppsChanges(context) {
  const { args, values } = context;
  const appId = validate.appId(validate.positional(args, 0, 'appId', 'playpulse apps changes <appId> --since YYYY-MM-DD'));
  validate.noExtra(args, 1, 'apps changes');
  if (values.since === undefined) {
    throw new UsageError('--since is required. Usage: playpulse apps changes <appId> --since YYYY-MM-DD');
  }
  const payload = await apiData(context, `${appPath(appId)}/changes`, {
    query: {
      since: validate.isoDate(values.since, '--since'),
      country: validate.country(values.country),
      lang: validate.lang(values.lang),
      seed: validate.seedQuery(values)
    }
  });
  return printPayload(context, payload, renderChanges(payload));
}

export const appsCommands = [
  {
    ...appsGroup
  },
  {
    path: ['apps', 'get'],
    summary: 'Get app details',
    description: 'Get one app listing with rating, installs, version, price, and storefront URL.',
    usage: 'playpulse apps get <appId> [--country <code>] [--lang <tag>] [--fields <list>]',
    examples: ['playpulse apps get com.spotify.music', 'playpulse apps get com.spotify.music --fields appId,title,score'],
    options: pickOptions(['country', 'lang', 'fields']),
    route: { method: 'GET', path: '/apps/:appId', query: ['country', 'lang', 'fields'] },
    run: runAppsGet
  },
  {
    path: ['apps', 'search'],
    summary: 'Search the Play Store with a cursor',
    description: 'Search apps through the cursor endpoint. --all follows nextToken to the last page; progress and cost go to stderr.',
    usage: 'playpulse apps search <query> [--page-size <n>] [--cursor <token>] [--all] [--price all|free|paid] [--full-detail] [--country <code>] [--lang <tag>]',
    examples: ['playpulse apps search "podcast app"', 'playpulse apps search "podcast app" --all --json'],
    options: pickOptions(['page-size', 'cursor', 'all', 'price', 'full-detail', 'country', 'lang']),
    route: { method: 'GET', path: '/apps/search', query: ['q', 'pageSize', 'cursor', 'price', 'fullDetail', 'country', 'lang'] },
    run: runAppsSearch
  },
  {
    path: ['apps', 'suggest'],
    summary: 'Suggest search terms',
    description: 'Complete a partial search term.',
    usage: 'playpulse apps suggest <query> [--country <code>] [--lang <tag>]',
    examples: ['playpulse apps suggest "spot"'],
    options: pickOptions(['country', 'lang']),
    route: { method: 'GET', path: '/suggest', query: ['q', 'country', 'lang'] },
    run: runAppsSuggest
  },
  {
    path: ['apps', 'similar'],
    summary: 'List similar apps',
    description: 'List apps similar to one app.',
    usage: 'playpulse apps similar <appId> [--full-detail] [--country <code>] [--lang <tag>]',
    examples: ['playpulse apps similar com.spotify.music'],
    options: pickOptions(['full-detail', 'country', 'lang']),
    route: { method: 'GET', path: '/apps/:appId/similar', query: ['country', 'lang', 'fullDetail'] },
    run: runAppsSimilar
  },
  {
    path: ['apps', 'batch'],
    summary: 'Get details for up to 20 apps',
    description: 'Fetch app details in one request. Duplicate IDs are removed; the API accepts at most 20.',
    usage: 'playpulse apps batch <appId...> [--concurrency <n>] [--fields <list>] [--country <code>] [--lang <tag>]',
    examples: ['playpulse apps batch com.spotify.music com.duolingo --concurrency 5'],
    options: pickOptions(['concurrency', 'fields', 'country', 'lang']),
    route: { method: 'POST', path: '/apps/batch', body: ['appIds', 'concurrency'], query: ['fields', 'country', 'lang'] },
    run: runAppsBatch
  },
  {
    path: ['apps', 'permissions'],
    summary: 'Get app permissions',
    description: 'List permissions requested by an app. --short returns unique common permission names.',
    usage: 'playpulse apps permissions <appId> [--short] [--country <code>] [--lang <tag>]',
    examples: ['playpulse apps permissions com.spotify.music --short'],
    options: pickOptions(['short', 'country', 'lang']),
    route: { method: 'GET', path: '/apps/:appId/permissions', query: ['country', 'lang', 'short'] },
    run: runAppsPermissions
  },
  {
    path: ['apps', 'datasafety'],
    summary: 'Get the data safety section',
    description: 'Show collected/shared data and security practices.',
    usage: 'playpulse apps datasafety <appId> [--country <code>] [--lang <tag>]',
    examples: ['playpulse apps datasafety com.spotify.music'],
    options: pickOptions(['country', 'lang']),
    route: { method: 'GET', path: '/apps/:appId/datasafety', query: ['country', 'lang'] },
    run: runAppsDataSafety
  },
  {
    path: ['apps', 'availability'],
    summary: 'Check country availability',
    description: 'Probe up to 30 country storefronts for one app.',
    usage: 'playpulse apps availability <appId> --countries US,DE',
    examples: ['playpulse apps availability com.spotify.music --countries US,DE,GB'],
    options: pickOptions(['countries']),
    route: { method: 'GET', path: '/apps/:appId/availability', query: ['countries'] },
    run: runAppsAvailability
  },
  {
    path: ['apps', 'history'],
    summary: 'Read the app snapshot timeline',
    description: 'Read stored snapshots for an app. A baseline is seeded when no history exists unless --no-seed is passed.',
    usage: 'playpulse apps history <appId> [--no-seed] [--country <code>] [--lang <tag>]',
    examples: ['playpulse apps history com.spotify.music --json'],
    options: pickOptions(['no-seed', 'country', 'lang']),
    route: { method: 'GET', path: '/apps/:appId/history', query: ['country', 'lang', 'seed'] },
    run: runAppsHistory
  },
  {
    path: ['apps', 'changes'],
    summary: 'Read field-level changes since a date',
    description: 'Show tracked field changes since --since. A baseline is seeded when no history exists unless --no-seed is passed.',
    usage: 'playpulse apps changes <appId> --since YYYY-MM-DD [--no-seed] [--country <code>] [--lang <tag>]',
    examples: ['playpulse apps changes com.spotify.music --since 2026-01-01'],
    options: pickOptions(['since', 'no-seed', 'country', 'lang']),
    route: { method: 'GET', path: '/apps/:appId/changes', query: ['since', 'country', 'lang', 'seed'] },
    run: runAppsChanges
  }
];
