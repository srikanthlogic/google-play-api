#!/usr/bin/env node
'use strict';

import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

if (process.argv.includes('--version') || process.argv[2] === 'version') {
  console.log(pkg.version);
  process.exit(0);
}

console.log(`playpulse ${pkg.version}`);
console.log('CLI commands land in the 0.0.5 CLI tickets.');
