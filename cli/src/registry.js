'use strict';

import { appsCommands } from './commands/apps.js';
import { developersCommands } from './commands/developers.js';
import { graphqlCommands } from './commands/graphql.js';
import { healthCommands } from './commands/health.js';
import { runHelp } from './commands/help.js';
import { runLogin } from './commands/login.js';
import { runLogout } from './commands/logout.js';
import { meCommands } from './commands/me.js';
import { metaCommands } from './commands/meta.js';
import { reviewsCommands } from './commands/reviews.js';
import { runVersion } from './commands/version.js';

export const COMMANDS = Object.freeze([
  ...appsCommands,
  ...reviewsCommands,
  ...developersCommands,
  ...metaCommands,
  ...meCommands,
  ...graphqlCommands,
  ...healthCommands,
  {
    path: ['version'],
    summary: 'Print the CLI version',
    description: 'Print the CLI version. `playpulse --version` is equivalent.',
    usage: 'playpulse version [--json]',
    examples: ['playpulse version', 'playpulse version --json', 'playpulse --version'],
    run: runVersion
  },
  {
    path: ['login'],
    summary: 'Store an API key for future commands',
    description: 'Store an API key in the PlayPulse config file. The key is masked in output and the file is written with mode 0600.',
    usage: 'playpulse login [--api-key <key>|-] [--base-url <url>]',
    examples: [
      'playpulse login --api-key "$GPLAY_API_KEY"',
      'playpulse login --api-key - < key.txt',
      'PLAYPULSE_API_KEY=gpa_... playpulse login'
    ],
    run: runLogin
  },
  {
    path: ['logout'],
    summary: 'Remove the stored API key',
    description: 'Remove the stored API key. A custom base URL in the config file is kept.',
    usage: 'playpulse logout [--json]',
    examples: ['playpulse logout', 'playpulse logout --json'],
    run: runLogout
  },
  {
    path: ['help'],
    summary: 'Show help for the CLI or a command',
    description: 'Show global help or help for a specific command.',
    usage: 'playpulse help [command]',
    examples: ['playpulse help', 'playpulse help login'],
    run: runHelp
  }
]);
