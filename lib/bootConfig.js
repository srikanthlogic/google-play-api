'use strict';

import { authMode, authModeIssue } from './middleware/auth.js';
import { workosCookiePasswordIssue } from './workos.js';
import { adminTokenIssue } from './admin.js';
import { xlmPriceIssue } from './billing/price.js';

/**
 * #294: pure boot-configuration validation, kept out of server.js so it can
 * be unit-tested without importing the server (which boots/listens on load).
 *
 * Returns human-readable fatal issues. An empty array means the configuration
 * may proceed. Storage-off is allowed for `optional`/`off` auth (warning, not
 * fatal), but `required` auth without storage is refused because /v2 auth
 * would silently stand down.
 */
export function bootConfigIssues({ env = process.env, storageEnabled = false } = {}) {
  const issues = [];
  const modeIssue = authModeIssue(env);
  if (modeIssue) issues.push(modeIssue);

  const workosIssue = workosCookiePasswordIssue(env);
  if (workosIssue) issues.push(workosIssue);

  const adminIssue = adminTokenIssue(env);
  if (adminIssue) issues.push(adminIssue);

  // An unreadable XLM rate is a boot failure, not a wrong invoice later (#5).
  const priceIssue = xlmPriceIssue(env);
  if (priceIssue) issues.push(priceIssue);

  if (!storageEnabled && !modeIssue && authMode(env) === 'required') {
    issues.push('GPLAY_AUTH_MODE=required requires storage; refusing to boot without a database because /v2 auth would silently stand down');
  }
  return issues;
}

/** Structured fields for the loud storage-off boot warning. */
export function storageOffWarning(env = process.env) {
  return {
    storage: 'off',
    authMode: authMode(env),
    message: 'Storage disabled: /v2 authentication and credit metering are off'
  };
}
