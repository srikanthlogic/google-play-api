'use strict';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

import newKey, { hashSecret, SCRYPT_KEYLEN } from '../lib/apiKeyGen.js';

test('newKey returns gpa_<prefix>_<secret> with consistent prefix/last4/hash', () => {
  const { key, prefix, last4, hash } = newKey();
  const match = /^gpa_([a-z2-7]{10})_([a-z2-7]{32})$/.exec(key);
  assert.ok(match, `key shape: ${key}`);
  assert.equal(match[1], prefix);
  assert.equal(match[2].slice(-4), last4);
  assert.equal(key, `gpa_${prefix}_${match[2]}`);
  // hash verifies against the secret, not the full key
  const [scheme, saltHex, hashHex] = hash.split('$');
  assert.equal(scheme, 'scrypt');
  const expected = crypto.scryptSync(match[2], Buffer.from(saltHex, 'hex'), SCRYPT_KEYLEN);
  assert.equal(hashHex, expected.toString('hex'));
});

test('newKey produces distinct keys and salts each call', () => {
  const a = newKey();
  const b = newKey();
  assert.notEqual(a.key, b.key);
  assert.notEqual(a.hash, b.hash);
});

test('hashSecret is salted scrypt with the exported key length', () => {
  const h1 = hashSecret('s3cret');
  const h2 = hashSecret('s3cret');
  assert.notEqual(h1, h2);
  const [, saltHex, hashHex] = h1.split('$');
  assert.equal(Buffer.from(saltHex, 'hex').length, 16);
  assert.equal(Buffer.from(hashHex, 'hex').length, SCRYPT_KEYLEN);
  const expected = crypto.scryptSync('s3cret', Buffer.from(saltHex, 'hex'), SCRYPT_KEYLEN);
  assert.equal(hashHex, expected.toString('hex'));
});

test('default export is the same function as the named export', async () => {
  const mod = await import('../lib/apiKeyGen.js');
  assert.equal(mod.default, mod.newKey);
});
