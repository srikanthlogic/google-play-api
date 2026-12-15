'use strict';

import { UsageError } from '../errors.js';
import {
  commandHelp,
  findCommandByPath,
  globalHelp,
  unknownCommandMessage
} from '../help.js';

export async function runHelp({ args, commands, stdout }) {
  if (args.length === 0) {
    stdout.write(`${globalHelp(commands)}\n`);
    return 0;
  }
  const target = findCommandByPath(commands, args);
  if (!target) {
    throw new UsageError(unknownCommandMessage(args.join(' '), commands));
  }
  stdout.write(`${commandHelp(target, commands)}\n`);
  return 0;
}
