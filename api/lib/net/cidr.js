'use strict';

import net from 'node:net';

/**
 * Minimal CIDR matcher for IPv4 and IPv6.
 *
 * `node:net` can classify an address but cannot test whether it belongs to a
 * prefix, so the address is parsed into bytes and compared against the prefix
 * bit by bit. Anything malformed simply does not match: an allowlist entry is
 * security-relevant, so a typo must fail closed rather than open.
 */

function parseIpv4(address) {
  const parts = address.split('.');
  if (parts.length !== 4) return null;

  const bytes = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const value = Number(part);
    if (value > 255) return null;
    bytes.push(value);
  }
  return bytes;
}

function parseHextet(value) {
  if (!/^[0-9a-fA-F]{1,4}$/.test(value)) return null;
  return parseInt(value, 16);
}

function parseIpv6(address) {
  let ip = address;
  const zone = ip.indexOf('%');
  if (zone !== -1) ip = ip.slice(0, zone);

  // Embed an IPv4 tail (::ffff:192.0.2.1) as two hextets.
  const embedded = /^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/.exec(ip);
  if (embedded) {
    const bytes = parseIpv4(embedded[2]);
    if (!bytes) return null;
    const high = ((bytes[0] << 8) | bytes[1]).toString(16);
    const low = ((bytes[2] << 8) | bytes[3]).toString(16);
    ip = `${embedded[1]}${high}:${low}`;
  }

  const halves = ip.split('::');
  if (halves.length > 2) return null;

  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];

  if (halves.length === 1) {
    if (head.length !== 8) return null;
  } else if (head.length + tail.length >= 8) {
    // `::` must stand in for at least one zero group.
    return null;
  }

  const groups = [];
  for (const part of head) {
    const value = parseHextet(part);
    if (value === null) return null;
    groups.push(value);
  }
  if (halves.length === 2) {
    const missing = 8 - head.length - tail.length;
    for (let i = 0; i < missing; i++) groups.push(0);
  }
  for (const part of tail) {
    const value = parseHextet(part);
    if (value === null) return null;
    groups.push(value);
  }

  if (groups.length !== 8) return null;

  const bytes = [];
  for (const group of groups) {
    bytes.push((group >> 8) & 0xff, group & 0xff);
  }
  return bytes;
}

function addressBytes(address, family) {
  return family === 4 ? parseIpv4(address) : parseIpv6(address);
}

/**
 * Parse a CIDR string into `{ family, prefix, bytes }`, or null when malformed.
 * A bare address is treated as a single-host prefix (/32 or /128).
 */
export function parseCidr(value) {
  if (typeof value !== 'string') return null;
  const cidr = value.trim();
  if (!cidr) return null;

  const slash = cidr.lastIndexOf('/');
  const address = (slash === -1 ? cidr : cidr.slice(0, slash)).trim();
  const family = net.isIP(address);
  if (family !== 4 && family !== 6) return null;

  let prefix = family === 4 ? 32 : 128;
  if (slash !== -1) {
    const rawPrefix = cidr.slice(slash + 1).trim();
    if (!/^\d{1,3}$/.test(rawPrefix)) return null;
    prefix = Number(rawPrefix);
  }

  const max = family === 4 ? 32 : 128;
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > max) return null;

  const bytes = addressBytes(address, family);
  if (!bytes) return null;
  return { family, prefix, bytes };
}

/** True when `ip` falls inside `cidr`. Malformed input never matches. */
export function cidrContains(cidr, ip) {
  const range = typeof cidr === 'string' ? parseCidr(cidr) : cidr;
  if (!range || typeof ip !== 'string') return false;

  const address = ip.trim();
  const family = net.isIP(address);
  if (family !== range.family) return false;

  const bytes = addressBytes(address, family);
  if (!bytes) return false;

  const wholeBytes = range.prefix >> 3;
  for (let i = 0; i < wholeBytes; i++) {
    if (bytes[i] !== range.bytes[i]) return false;
  }

  const remainingBits = range.prefix & 7;
  if (remainingBits !== 0) {
    const mask = (0xff << (8 - remainingBits)) & 0xff;
    if ((bytes[wholeBytes] & mask) !== (range.bytes[wholeBytes] & mask)) return false;
  }
  return true;
}

/** True when `ip` falls inside at least one CIDR in `cidrs`. */
export function ipInAnyCidr(ip, cidrs) {
  if (!Array.isArray(cidrs) || cidrs.length === 0) return false;
  return cidrs.some((cidr) => cidrContains(cidr, ip));
}

export default { parseCidr, cidrContains, ipInAnyCidr };
