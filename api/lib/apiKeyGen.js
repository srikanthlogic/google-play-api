'use strict';

import crypto from 'node:crypto';

/**
 * API key generation, shared by the operator CLI (scripts/apikey.mjs) and
 * self-service key creation (POST /v2/me/keys). Format and hashing must stay
 * identical everywhere: `gpa_<prefix>_<secret>`, scrypt hash stored, secret
 * shown exactly once.
 */

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';
const KEY_PREFIX = 'gpa_';
const PREFIX_LENGTH = 10;
const SECRET_LENGTH = 32;
export const SCRYPT_KEYLEN = 32;
const SALT_BYTES = 16;

function base32(length) {
  let out = '';
  for (let i = 0; i < length; i++) {
    out += BASE32[crypto.randomInt(0, BASE32.length)];
  }
  return out;
}

export function hashSecret(secret) {
  const salt = crypto.randomBytes(SALT_BYTES);
  const hash = crypto.scryptSync(secret, salt, SCRYPT_KEYLEN);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

export function newKey() {
  const prefix = base32(PREFIX_LENGTH);
  const secret = base32(SECRET_LENGTH);
  return {
    key: `${KEY_PREFIX}${prefix}_${secret}`,
    prefix,
    last4: secret.slice(-4),
    hash: hashSecret(secret)
  };
}

export default newKey;
