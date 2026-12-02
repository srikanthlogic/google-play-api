'use strict';

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseCidr, cidrContains, ipInAnyCidr } from '../lib/net/cidr.js';

test('IPv4 prefixes match inside the network and reject the neighbours', () => {
  assert.equal(cidrContains('10.0.0.0/8', '10.0.0.1'), true);
  assert.equal(cidrContains('10.0.0.0/8', '10.255.255.255'), true);
  assert.equal(cidrContains('10.0.0.0/8', '11.0.0.1'), false);

  assert.equal(cidrContains('192.168.1.0/24', '192.168.1.0'), true);
  assert.equal(cidrContains('192.168.1.0/24', '192.168.1.255'), true);
  assert.equal(cidrContains('192.168.1.0/24', '192.168.2.0'), false);
});

test('IPv4 /32 and /0 behave as exact host and catch-all prefixes', () => {
  assert.equal(cidrContains('203.0.113.7/32', '203.0.113.7'), true);
  assert.equal(cidrContains('203.0.113.7/32', '203.0.113.8'), false);
  assert.equal(cidrContains('0.0.0.0/0', '8.8.8.8'), true);
  assert.equal(cidrContains('0.0.0.0/0', '255.255.255.255'), true);
  // Families never cross-match, even for a /0 catch-all.
  assert.equal(cidrContains('0.0.0.0/0', '::1'), false);
});

test('prefix boundaries that are not byte-aligned compare the remaining bits', () => {
  assert.equal(cidrContains('192.168.1.0/25', '192.168.1.127'), true);
  assert.equal(cidrContains('192.168.1.0/25', '192.168.1.128'), false);
  assert.equal(cidrContains('10.0.0.0/17', '10.0.127.255'), true);
  assert.equal(cidrContains('10.0.0.0/17', '10.0.128.0'), false);
});

test('IPv6 prefixes, compressed forms and /0 work', () => {
  assert.equal(cidrContains('2001:db8::/32', '2001:db8:abcd::1'), true);
  assert.equal(cidrContains('2001:db8::/32', '2001:db9::1'), false);

  assert.equal(cidrContains('::1/128', '::1'), true);
  assert.equal(cidrContains('::1/128', '::2'), false);
  assert.equal(cidrContains('::/0', '2001:db8::1'), true);
  assert.equal(cidrContains('::/0', '1.2.3.4'), false);
});

test('IPv6 prefix boundaries are compared across hextets', () => {
  assert.equal(cidrContains('2001:db8::/33', '2001:db8:7fff::1'), true);
  assert.equal(cidrContains('2001:db8::/33', '2001:db8:8000::1'), false);
  assert.equal(cidrContains('2001:db8::1/128', '2001:db8::1'), true);
  assert.equal(cidrContains('2001:db8::1/128', '2001:db8::2'), false);
});

test('IPv4-mapped IPv6 addresses match against their literal prefix', () => {
  assert.equal(cidrContains('::ffff:192.0.2.0/120', '::ffff:192.0.2.1'), true);
  assert.equal(cidrContains('::ffff:192.0.2.0/120', '::ffff:192.0.3.1'), false);
  // A mapped address is not the IPv4 address itself.
  assert.equal(cidrContains('192.0.2.0/24', '::ffff:192.0.2.1'), false);
});

test('a bare address is a single-host prefix', () => {
  assert.deepEqual(parseCidr('127.0.0.1'), { family: 4, prefix: 32, bytes: [127, 0, 0, 1] });
  assert.equal(parseCidr('::1').prefix, 128);
  assert.equal(cidrContains('127.0.0.1', '127.0.0.1'), true);
  assert.equal(cidrContains('127.0.0.1', '127.0.0.2'), false);
});

test('loopback ranges are matched literally like any other range', () => {
  assert.equal(cidrContains('127.0.0.0/8', '127.0.0.1'), true);
  assert.equal(cidrContains('127.0.0.0/8', '128.0.0.1'), false);
  assert.equal(cidrContains('::1/128', '::1'), true);
});

test('malformed CIDRs parse to null and never match', () => {
  const malformed = [
    '',
    '   ',
    'nonsense',
    '10.0.0.0/33',
    '10.0.0.0/',
    '10.0.0.0/-1',
    '10.0.0.0/8/8',
    '999.0.0.1/8',
    '10.0.0.1/',
    '::1/129',
    '2001:db8::/x',
    '1:2:3:4:5:6:7:8::/64',
    null,
    undefined,
    42
  ];

  for (const value of malformed) {
    assert.equal(parseCidr(value), null, String(value));
    assert.equal(cidrContains(value, '10.0.0.1'), false, String(value));
  }

  assert.equal(cidrContains('10.0.0.0/8', 'not-an-ip'), false);
  assert.equal(cidrContains('10.0.0.0/8', ''), false);
});

test('ipInAnyCidr checks every entry and fails closed on an empty list', () => {
  assert.equal(ipInAnyCidr('10.1.2.3', ['192.168.0.0/16', '10.0.0.0/8']), true);
  assert.equal(ipInAnyCidr('172.16.0.1', ['192.168.0.0/16', '10.0.0.0/8']), false);
  assert.equal(ipInAnyCidr('2001:db8::5', ['10.0.0.0/8', '2001:db8::/32']), true);
  assert.equal(ipInAnyCidr('10.1.2.3', []), false);
  assert.equal(ipInAnyCidr('10.1.2.3', null), false);
  assert.equal(ipInAnyCidr('10.1.2.3', ['garbage']), false);
});
