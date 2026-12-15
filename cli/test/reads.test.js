'use strict';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { jsonResponse, recordingFetch, runCli } from './helpers.js';

const KEY = 'gpa_test-secret_value';

function workspace(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'playpulse-reads-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, env: { XDG_CONFIG_HOME: path.join(root, 'config'), PLAYPULSE_API_KEY: KEY }, homedir: root };
}

/**
 * Run one read command with a recorded success response and return the parsed
 * request so assertions can cover method, path, query, and auth.
 */
async function request(t, argv, body = { ok: true }) {
  const { env, homedir } = workspace(t);
  const fetch = recordingFetch(jsonResponse(body));
  const result = await runCli(argv, { env, homedir, fetch });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(fetch.calls.length, 1);
  const [call] = fetch.calls;
  const url = new URL(call.url);
  return {
    result,
    call,
    url,
    query: Object.fromEntries(url.searchParams),
    headers: call.init.headers,
    body: call.init.body === undefined ? undefined : JSON.parse(call.init.body)
  };
}

test('apps get sends country, lang, fields, and the bearer token', async (t) => {
  const { result, call, url, query, headers } = await request(
    t,
    ['apps', 'get', 'com.spotify.music', '--country', 'us', '--lang', 'pt-BR', '--fields', 'appId,title,appId'],
    { appId: 'com.spotify.music', title: 'Spotify' }
  );
  assert.equal(call.init.method, 'GET');
  assert.equal(url.origin, 'https://gplayapiv2.fly.dev');
  assert.equal(url.pathname, '/v2/apps/com.spotify.music');
  assert.deepEqual(query, { country: 'US', lang: 'pt-BR', fields: 'appId,title' });
  assert.equal(headers.get('authorization'), `Bearer ${KEY}`);
  assert.equal(headers.get('accept'), 'application/json');
  assert.match(headers.get('user-agent'), /^playpulse-cli\//);
  assert.match(result.stdout, /Spotify/);
  assert.equal(result.stderr, '');
});

test('apps search passes cursor and price filters through the whitelist', async (t) => {
  const { url, query, body } = await request(
    t,
    ['apps', 'search', 'podcast app', '--page-size', '10', '--cursor', 'abc_-1', '--price', 'free', '--json'],
    { results: [], nextToken: null }
  );
  assert.equal(url.pathname, '/v2/apps/search');
  assert.deepEqual(query, { q: 'podcast app', pageSize: '10', cursor: 'abc_-1', price: 'free' });
  assert.equal(body, undefined);
});

test('apps search --all follows nextToken and reports progress on stderr', async (t) => {
  const { env, homedir } = workspace(t);
  const pages = [
    { results: [{ appId: 'a', title: 'A' }], nextToken: 'n1' },
    { results: [{ appId: 'b', title: 'B' }], nextToken: null }
  ];
  let index = 0;
  const fetch = async (url, init) => {
    fetch.calls.push({ url, init });
    return jsonResponse(pages[index++]);
  };
  fetch.calls = [];
  const result = await runCli(['apps', 'search', 'term', '--all', '--json'], { env, homedir, fetch });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(fetch.calls.length, 2);
  assert.deepEqual(JSON.parse(result.stdout), { results: [{ appId: 'a', title: 'A' }, { appId: 'b', title: 'B' }], nextToken: null });
  assert.match(result.stderr, /page 1: 1 results/);
  assert.match(result.stderr, /--all complete: 2 results across 2 pages/);
});

test('apps suggest, similar, and batch serialize their documented params', async (t) => {
  const suggest = await request(t, ['apps', 'suggest', 'spot', '--country', 'gb'], { results: ['spotify'] });
  assert.equal(suggest.url.pathname, '/v2/suggest');
  assert.deepEqual(suggest.query, { q: 'spot', country: 'GB' });

  const similar = await request(t, ['apps', 'similar', 'com.spotify.music', '--full-detail'], { results: [] });
  assert.equal(similar.url.pathname, '/v2/apps/com.spotify.music/similar');
  assert.deepEqual(similar.query, { fullDetail: 'true' });

  const batch = await request(
    t,
    ['apps', 'batch', 'com.a', 'com.b', 'com.a', '--concurrency', '3', '--fields', 'appId'],
    { results: [] }
  );
  assert.equal(batch.call.init.method, 'POST');
  assert.equal(batch.url.pathname, '/v2/apps/batch');
  assert.deepEqual(batch.query, { fields: 'appId' });
  assert.deepEqual(batch.body, { appIds: ['com.a', 'com.b'], concurrency: 3 });
  assert.equal(batch.headers.get('content-type'), 'application/json');
  assert.ok(batch.headers.get('idempotency-key'));
});

test('apps permissions, datasafety, availability, history, and changes whitelist params', async (t) => {
  const permissions = await request(t, ['apps', 'permissions', 'com.a', '--short'], { results: [] });
  assert.equal(permissions.url.pathname, '/v2/apps/com.a/permissions');
  assert.deepEqual(permissions.query, { short: 'true' });

  const datasafety = await request(t, ['apps', 'datasafety', 'com.a', '--lang', 'fr'], { collectedData: [] });
  assert.equal(datasafety.url.pathname, '/v2/apps/com.a/datasafety');
  assert.deepEqual(datasafety.query, { lang: 'fr' });

  const availability = await request(t, ['apps', 'availability', 'com.a', '--countries', 'us,de'], { countries: {} });
  assert.equal(availability.url.pathname, '/v2/apps/com.a/availability');
  assert.deepEqual(availability.query, { countries: 'US,DE' });

  const history = await request(t, ['apps', 'history', 'com.a', '--no-seed', '--country', 'us'], { snapshots: [] });
  assert.equal(history.url.pathname, '/v2/apps/com.a/history');
  assert.deepEqual(history.query, { country: 'US', seed: 'false' });

  const changes = await request(t, ['apps', 'changes', 'com.a', '--since', '2026-01-02'], { changes: [] });
  assert.equal(changes.url.pathname, '/v2/apps/com.a/changes');
  assert.deepEqual(changes.query, { since: '2026-01-02' });
});

test('reviews passes sort, score, device, num, token, userdata, and replies', async (t) => {
  const { url, query } = await request(
    t,
    [
      'reviews', 'com.a',
      '--sort', 'rated', '--score', '3', '--device', 'tv', '--num', '25',
      '--pagination-token', 'tok en', '--userdata', '--replies'
    ],
    { results: { data: [], nextPaginationToken: null } }
  );
  assert.equal(url.pathname, '/v2/apps/com.a/reviews');
  assert.deepEqual(query, {
    sort: 'rated',
    score: '3',
    device: 'tv',
    num: '25',
    nextPaginationToken: 'tok en',
    userdata: 'true',
    replies: 'true'
  });
});

test('reviews export defaults to ndjson on stdout and preserves bytes', async (t) => {
  const { env, homedir } = workspace(t);
  const fetch = recordingFetch(new Response('{"id":1}\n{"id":2}\n', {
    headers: { 'content-type': 'application/x-ndjson' }
  }));
  const result = await runCli(['reviews', 'export', 'com.a'], { env, homedir, fetch });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout, '{"id":1}\n{"id":2}\n');
  const url = new URL(fetch.calls[0].url);
  assert.equal(url.pathname, '/v2/apps/com.a/reviews/export');
  assert.deepEqual(Object.fromEntries(url.searchParams), { format: 'ndjson' });
});

test('reviews export writes csv to a file atomically', async (t) => {
  const { root, env, homedir } = workspace(t);
  const target = path.join(root, 'reviews.csv');
  const fetch = recordingFetch(new Response('id,score\n1,5\n', { headers: { 'content-type': 'text/csv' } }));
  const result = await runCli(
    ['reviews', 'export', 'com.a', '--format', 'csv', '--output', target, '--score', '5'],
    { env, homedir, fetch }
  );
  assert.equal(result.code, 0, result.stderr);
  assert.equal(fs.readFileSync(target, 'utf8'), 'id,score\n1,5\n');
  assert.deepEqual(fs.readdirSync(root).filter((name) => name.endsWith('.part')), []);
  const url = new URL(fetch.calls[0].url);
  assert.deepEqual(Object.fromEntries(url.searchParams), { format: 'csv', score: '5' });
  assert.match(result.stderr, new RegExp(`wrote ${target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
});

test('developers get and apps page through a catalog', async (t) => {
  const single = await request(t, ['developers', 'get', 'Wikimedia Foundation'], { devId: 'Wikimedia Foundation', apps: [] });
  assert.equal(single.url.pathname, '/v2/developers/Wikimedia%20Foundation');
  assert.deepEqual(single.query, {});

  const paged = await request(t, ['developers', 'apps', 'Wikimedia Foundation', '--page-size', '25', '--cursor', 'cur-1'], {
    results: [],
    nextToken: null
  });
  assert.equal(paged.url.pathname, '/v2/developers/Wikimedia%20Foundation/apps');
  assert.deepEqual(paged.query, { pageSize: '25', cursor: 'cur-1' });
});

test('categories, collections, and lists hit the meta endpoints', async (t) => {
  const categories = await request(t, ['categories'], ['GAME', 'FINANCE']);
  assert.equal(categories.url.pathname, '/v2/categories/');
  assert.match(categories.result.stdout, /GAME/);

  const collections = await request(t, ['collections', '--json'], ['TOP_FREE']);
  assert.equal(collections.url.pathname, '/v2/collections/');
  assert.deepEqual(JSON.parse(collections.result.stdout), ['TOP_FREE']);

  const lists = await request(
    t,
    ['lists', '--category', 'GAME', '--collection', 'TOP_FREE', '--num', '5', '--start', '5'],
    { results: [] }
  );
  assert.equal(lists.url.pathname, '/v2/lists/');
  assert.deepEqual(lists.query, { category: 'GAME', collection: 'TOP_FREE', num: '5', start: '5' });
});

test('graphql posts the document and variables and preserves the payload', async (t) => {
  const { call, url, body, headers, result } = await request(
    t,
    ['graphql', '--query', '{ app(appId: "com.a") { title } }', '--variables', '{"x":1}', '--json'],
    { data: { app: { title: 'A' } } }
  );
  assert.equal(call.init.method, 'POST');
  assert.equal(url.pathname, '/v2/graphql');
  assert.equal(headers.get('content-type'), 'application/json');
  assert.deepEqual(body, { query: '{ app(appId: "com.a") { title } }', variables: { x: 1 } });
  assert.deepEqual(JSON.parse(result.stdout), { data: { app: { title: 'A' } } });
});

test('graphql errors keep the payload and exit 1', async (t) => {
  const { env, homedir } = workspace(t);
  const payload = { data: null, errors: [{ message: 'boom', path: ['app'] }] };
  const fetch = recordingFetch(jsonResponse(payload));
  const result = await runCli(['graphql', '--query', '{ nope }', '--json'], { env, homedir, fetch });
  assert.equal(result.code, 1);
  assert.deepEqual(JSON.parse(result.stdout), payload);
  assert.match(result.stderr, /graphql error \(app\): boom/);
});

test('health maps --probe to the API query', async (t) => {
  const { url, query } = await request(t, ['health', '--probe'], { status: 'ok' });
  assert.equal(url.pathname, '/v2/health');
  assert.deepEqual(query, { probe: 'true' });
});

test('invalid read values exit 2 before any network call', async (t) => {
  const { env, homedir } = workspace(t);
  const cases = [
    ['apps', 'get', 'com.a', '--country', 'USA'],
    ['apps', 'get', 'com.a', '--lang', 'english!'],
    ['apps', 'get', 'com.a', '--fields', 'appId,bad field'],
    ['apps', 'search', 'term', '--page-size', '0'],
    ['apps', 'search', 'term', '--cursor', 'bad/token'],
    ['apps', 'search', 'term', '--price', 'cheap'],
    ['apps', 'batch'],
    ['apps', 'batch', ...Array.from({ length: 21 }, (_, index) => `com.a${index}`)],
    ['apps', 'batch', 'com.a', '--concurrency', '21'],
    ['apps', 'availability', 'com.a'],
    ['apps', 'availability', 'com.a', '--countries', 'US,DEU'],
    ['apps', 'availability', 'com.a', '--countries', 'US', '--country', 'us'],
    ['apps', 'changes', 'com.a'],
    ['apps', 'changes', 'com.a', '--since', 'yesterday'],
    ['reviews', 'com.a', '--score', '6'],
    ['reviews', 'com.a', '--num', '501'],
    ['reviews', 'com.a', '--sort', 'best'],
    ['reviews', 'com.a', '--device', 'phone'],
    ['reviews', 'export', 'com.a', '--format', 'xml'],
    ['developers', 'apps', 'dev', '--page-size', '101'],
    ['lists', '--category', 'GAME'],
    ['lists', '--collection', 'TOP_FREE'],
    ['lists', '--category', 'GAME', '--collection', 'TOP_FREE', '--num', '0'],
    ['graphql'],
    ['graphql', '--query', '   '],
    ['graphql', '--query', '{ x }', '--variables', 'not-json']
  ];
  for (const argv of cases) {
    const fetch = recordingFetch(jsonResponse({}));
    const result = await runCli(argv, { env, homedir, fetch });
    assert.equal(result.code, 2, `expected exit 2 for ${argv.join(' ')}\n${result.stderr}`);
    assert.equal(fetch.calls.length, 0, `no request expected for ${argv.join(' ')}`);
  }
});

test('--help lists the full read surface', async (t) => {
  const { env, homedir } = workspace(t);
  const result = await runCli(['--help'], { env, homedir });
  assert.equal(result.code, 0);
  for (const name of [
    'apps get', 'apps search', 'apps suggest', 'apps similar', 'apps batch',
    'apps permissions', 'apps datasafety', 'apps availability', 'apps history', 'apps changes',
    'reviews', 'reviews export', 'developers get', 'developers apps',
    'categories', 'collections', 'lists', 'graphql', 'health'
  ]) {
    assert.match(result.stdout, new RegExp(name.replace(/ /g, '\\s+')));
  }
  assert.match(result.stdout, /playpulse reviews export com\.spotify\.music/);
});
