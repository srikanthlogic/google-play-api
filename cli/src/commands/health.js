'use strict';

import { pickOptions } from '../options.js';
import { renderHealth } from '../render.js';
import * as validate from '../validation.js';
import { apiData, printPayload } from './common.js';

async function runHealth(context) {
  validate.noExtra(context.args, 0, 'health');
  const payload = await apiData(context, '/health', {
    query: { probe: context.values.probe ? 'true' : undefined }
  });
  return printPayload(context, payload, renderHealth(payload));
}

export const healthCommands = [
  {
    path: ['health'],
    summary: 'Show API and upstream health',
    description: 'Read the integrity snapshot (cache, retries, breaker, egress). --probe performs one live upstream fetch.',
    usage: 'playpulse health [--probe] [--json]',
    examples: ['playpulse health', 'playpulse health --probe --json'],
    options: pickOptions(['probe']),
    route: { method: 'GET', path: '/health', query: ['probe'] },
    run: runHealth
  }
];
