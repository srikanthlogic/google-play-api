'use strict';

import { UsageError } from '../errors.js';
import { EXIT_CODES } from '../exitCodes.js';
import { pickOptions } from '../options.js';
import * as validate from '../validation.js';
import { apiData, inputValue } from './common.js';

function graphqlErrors(payload) {
  return Array.isArray(payload?.errors) ? payload.errors : [];
}

function renderErrors(errors, out) {
  for (const error of errors) {
    const path = Array.isArray(error?.path) ? ` (${error.path.join('.')})` : '';
    out.error(`graphql error${path}: ${error?.message ?? JSON.stringify(error)}`);
  }
}

async function runGraphql(context) {
  const { values, args, out, stdin } = context;
  validate.noExtra(args, 0, 'graphql');
  if (values.query === undefined) {
    throw new UsageError('--query is required. Usage: playpulse graphql --query <document|@file|->');
  }
  const query = await inputValue(values.query, { stdin, flag: '--query' });
  if (!query.trim()) throw new UsageError('--query must not be empty.');

  let variables;
  if (values.variables !== undefined) {
    const raw = await inputValue(values.variables, { stdin, flag: '--variables' });
    try {
      variables = JSON.parse(raw);
    } catch {
      throw new UsageError('--variables must be a JSON object (or @file containing one).');
    }
    if (variables === null || typeof variables !== 'object' || Array.isArray(variables)) {
      throw new UsageError('--variables must be a JSON object.');
    }
  }

  const payload = await apiData(context, '/graphql', {
    method: 'POST',
    body: variables === undefined ? { query } : { query, variables }
  });

  out.result(payload, JSON.stringify(payload?.data ?? null, null, 2));
  const errors = graphqlErrors(payload);
  if (errors.length > 0) {
    renderErrors(errors, out);
    return EXIT_CODES.ERROR;
  }
  return 0;
}

export const graphqlCommands = [
  {
    path: ['graphql'],
    summary: 'Run a GraphQL query against /v2/graphql',
    description: 'POST a GraphQL document. Data and errors are printed faithfully; GraphQL errors exit non-zero.',
    usage: 'playpulse graphql --query <document|@file|-> [--variables <json|@file>]',
    examples: [
      'playpulse graphql --query \'{ app(appId: "com.spotify.music") { title score } }\'',
      'playpulse graphql --query @query.graphql --variables \'{"appId":"com.spotify.music"}\' --json'
    ],
    options: pickOptions(['query', 'variables']),
    route: { method: 'POST', path: '/graphql', body: ['query', 'variables'] },
    run: runGraphql
  }
];
