'use strict';

import { VERSION } from '../version.js';

export async function runVersion({ out }) {
  out.result({ version: VERSION }, VERSION);
  return 0;
}
