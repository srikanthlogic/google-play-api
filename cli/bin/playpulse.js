#!/usr/bin/env node
'use strict';

import { run } from '../src/cli.js';

try {
  process.exitCode = await run(process.argv.slice(2));
} catch (error) {
  // run() handles expected failures; this guards against bugs so a broken CLI
  // still exits non-zero instead of printing a stack trace to stdout.
  console.error(`error: ${error?.message || error}`);
  process.exitCode = 1;
}
