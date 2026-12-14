'use strict';

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { bootConfigIssues, storageOffWarning } from '../lib/bootConfig.js';

test('#294 bootConfigIssues accepts a clean storage-off optional deployment', () => {
  assert.deepEqual(bootConfigIssues({ env: {}, storageEnabled: false }), []);
  assert.deepEqual(bootConfigIssues({ env: { GPLAY_AUTH_MODE: 'optional' }, storageEnabled: false }), []);
  assert.deepEqual(bootConfigIssues({ env: { GPLAY_AUTH_MODE: 'off' }, storageEnabled: false }), []);
  assert.deepEqual(storageOffWarning({ GPLAY_AUTH_MODE: 'optional' }), {
    storage: 'off',
    authMode: 'optional',
    message: 'Storage disabled: /v2 authentication and credit metering are off'
  });
});

test('#294 bootConfigIssues rejects invalid auth mode regardless of storage', () => {
  for (const storageEnabled of [true, false]) {
    const issues = bootConfigIssues({ env: { GPLAY_AUTH_MODE: 'bogus' }, storageEnabled });
    assert.equal(issues.length, 1);
    assert.match(issues[0], /GPLAY_AUTH_MODE/);
  }
});

test('#294 bootConfigIssues refuses required auth without storage', () => {
  const issues = bootConfigIssues({ env: { GPLAY_AUTH_MODE: 'required' }, storageEnabled: false });
  assert.equal(issues.length, 1);
  assert.match(issues[0], /GPLAY_AUTH_MODE=required requires storage/);
  assert.deepEqual(bootConfigIssues({ env: { GPLAY_AUTH_MODE: 'required' }, storageEnabled: true }), []);
});

test('#294 bootConfigIssues rejects weak WorkOS cookie password and short admin token', () => {
  const weakWorkos = bootConfigIssues({
    env: { WORKOS_COOKIE_PASSWORD: 'too-short' },
    storageEnabled: false
  });
  assert.equal(weakWorkos.length, 1);
  assert.match(weakWorkos[0], /WORKOS_COOKIE_PASSWORD/);

  const shortAdmin = bootConfigIssues({
    env: { GPLAY_ADMIN_TOKEN: 'short' },
    storageEnabled: false
  });
  assert.equal(shortAdmin.length, 1);
  assert.match(shortAdmin[0], /GPLAY_ADMIN_TOKEN/);

  assert.deepEqual(bootConfigIssues({
    env: {
      WORKOS_COOKIE_PASSWORD: 'x'.repeat(32),
      GPLAY_ADMIN_TOKEN: 'y'.repeat(16)
    },
    storageEnabled: false
  }), []);
});
