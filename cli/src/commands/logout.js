'use strict';

import { clearCredentials, configFile } from '../config.js';

export async function runLogout({ env, homedir, out }) {
  const file = configFile({ env, homedir });
  const { removed } = clearCredentials({ env, homedir });
  out.result(
    { ok: true, removed, configPath: file },
    removed
      ? `Logged out. Removed stored credentials from ${file}.`
      : `No stored credentials at ${file}.`
  );
  return 0;
}
