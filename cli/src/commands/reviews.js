'use strict';

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';

import { CliError } from '../errors.js';
import { EXIT_CODES } from '../exitCodes.js';
import { pickOptions } from '../options.js';
import { renderReviews } from '../render.js';
import * as validate from '../validation.js';
import { apiData, appPath, printPayload } from './common.js';

export const reviewsGroup = {
  path: ['reviews'],
  summary: 'Read app reviews or stream an export',
  description: 'Read reviews for one app, or stream the complete review export as NDJSON or CSV.',
  usage: 'playpulse reviews <appId> [options]',
  examples: [
    'playpulse reviews com.spotify.music --score 1 --num 20',
    'playpulse reviews export com.spotify.music --format csv --output reviews.csv'
  ]
};

function reviewQuery(values) {
  return {
    country: validate.country(values.country),
    lang: validate.lang(values.lang),
    sort: values.sort === undefined ? undefined : validate.oneOf(values.sort, ['helpful', 'rated', 'newest'], '--sort'),
    score: values.score === undefined ? undefined : validate.integer(values.score, '--score', { min: 1, max: 5 }),
    device: values.device === undefined ? undefined : validate.oneOf(values.device, ['mobile', 'tablet', 'watch', 'chromebook', 'tv'], '--device')
  };
}

async function runReviews(context) {
  const { args, values } = context;
  const appId = validate.appId(validate.positional(args, 0, 'appId', 'playpulse reviews <appId> [options]'));
  validate.noExtra(args, 1, 'reviews');
  const query = {
    ...reviewQuery(values),
    num: values.num === undefined ? undefined : validate.integer(values.num, '--num', { min: 1, max: 500 }),
    nextPaginationToken: validate.paginationToken(values['pagination-token']),
    userdata: values.userdata ? 'true' : undefined,
    replies: values.replies ? 'true' : undefined
  };
  const payload = await apiData(context, `${appPath(appId)}/reviews`, { query });
  return printPayload(context, payload, renderReviews(payload));
}

async function runReviewsExport(context) {
  const { args, values, stdout, out } = context;
  const appId = validate.appId(validate.positional(args, 0, 'appId', 'playpulse reviews export <appId> [options]'));
  validate.noExtra(args, 1, 'reviews export');

  const format = values.format === undefined
    ? 'ndjson'
    : validate.oneOf(values.format, ['ndjson', 'csv'], '--format');
  const output = values.output === undefined ? '-' : validate.nonEmpty(values.output, '--output');
  const query = {
    ...reviewQuery(values),
    format,
    userdata: values.userdata ? 'true' : undefined
  };

  const client = context.getClient();
  const response = await client.stream(`${appPath(appId)}/reviews/export`, { query });
  if (response.creditsCharged !== null && response.creditsCharged !== undefined) {
    out.note(`credits charged: ${response.creditsCharged}`);
  }

  if (output === '-') {
    try {
      await pipeline(response.stream, stdout);
    } catch (error) {
      throw new CliError(`Export interrupted: ${error?.message || error}`, {
        exitCode: EXIT_CODES.ERROR,
        cause: error
      });
    }
    return 0;
  }

  const directory = path.dirname(path.resolve(output));
  const temporary = path.join(directory, `.${path.basename(output)}.${process.pid}.part`);
  try {
    await pipeline(response.stream, fs.createWriteStream(temporary));
    await fsp.rename(temporary, path.resolve(output));
  } catch (error) {
    await fsp.rm(temporary, { force: true }).catch(() => {});
    throw new CliError(`Export interrupted; ${output} was not written: ${error?.message || error}`, {
      exitCode: EXIT_CODES.ERROR,
      cause: error
    });
  }
  out.note(`wrote ${output}`);
  return 0;
}

export const reviewsCommands = [
  {
    ...reviewsGroup,
    options: pickOptions(['sort', 'score', 'device', 'num', 'pagination-token', 'userdata', 'replies', 'country', 'lang']),
    route: {
      method: 'GET',
      path: '/apps/:appId/reviews',
      query: ['sort', 'num', 'score', 'device', 'nextPaginationToken', 'country', 'lang', 'userdata', 'replies']
    },
    run: runReviews
  },
  {
    path: ['reviews', 'export'],
    summary: 'Stream all reviews to NDJSON or CSV',
    description: 'Stream the export directly to stdout or a file. Bytes are preserved exactly; the file is replaced atomically on success.',
    usage: 'playpulse reviews export <appId> [--format ndjson|csv] [--output <path|->] [--userdata] [--score 1-5] [--device <type>] [--sort <order>] [--country <code>] [--lang <tag>]',
    examples: [
      'playpulse reviews export com.spotify.music > reviews.ndjson',
      'playpulse reviews export com.spotify.music --format csv --output reviews.csv'
    ],
    options: pickOptions(['format', 'output', 'userdata', 'score', 'device', 'sort', 'country', 'lang']),
    route: {
      method: 'GET',
      path: '/apps/:appId/reviews/export',
      query: ['format', 'sort', 'score', 'device', 'country', 'lang', 'userdata']
    },
    run: runReviewsExport
  }
];
