'use strict';

import { test, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';

process.env.NODE_ENV = 'production';

// Pure middleware tests: no database, ledger or upstream. Module mocks keep
// chargeCredits() deterministic and let each branch assert its side effects.
const ledgerState = {
  anonSpend: 0,
  balance: 10,
  getAnonError: null,
  getBalanceError: null,
  addAnonError: null,
  deductError: null,
  anonCalls: [],
  deductCalls: []
};
const logLines = [];
let storeOn = true;

mock.module('../lib/ledger.js', {
  namedExports: {
    getAnonSpend: async () => {
      if (ledgerState.getAnonError) throw ledgerState.getAnonError;
      return ledgerState.anonSpend;
    },
    addAnonSpend: (ipHash, day, credits) => {
      ledgerState.anonCalls.push({ ipHash, day, credits });
      return ledgerState.addAnonError ? Promise.reject(ledgerState.addAnonError) : Promise.resolve();
    },
    getBalance: async () => {
      if (ledgerState.getBalanceError) throw ledgerState.getBalanceError;
      return ledgerState.balance;
    },
    deductCredits: (args) => {
      ledgerState.deductCalls.push(args);
      return ledgerState.deductError ? Promise.reject(ledgerState.deductError) : Promise.resolve();
    }
  },
  defaultExport: {}
});

mock.module('../lib/store/index.js', {
  namedExports: {
    storeEnabled: () => storeOn,
    getStore: () => null
  },
  defaultExport: {}
});

mock.module('../lib/logger.js', {
  namedExports: {},
  defaultExport: {
    error: (...args) => logLines.push(args),
    info: () => {},
    warn: () => {},
    debug: () => {}
  }
});

const { chargeCredits, graphqlSourceOf } = await import('../lib/middleware/credits.js');

beforeEach(() => {
  ledgerState.anonSpend = 0;
  ledgerState.balance = 10;
  ledgerState.getAnonError = null;
  ledgerState.getBalanceError = null;
  ledgerState.addAnonError = null;
  ledgerState.deductError = null;
  ledgerState.anonCalls = [];
  ledgerState.deductCalls = [];
  logLines.length = 0;
  storeOn = true;
  delete process.env.GPLAY_ANON_DAILY_CREDITS;
  delete process.env.GRAPHQL_MAX_RESOURCES;
});

function fakeRes(withWriteHead = true) {
  const res = new EventEmitter();
  res.statusCode = 200;
  res.headers = {};
  res.body = undefined;
  res.headersSent = false;
  res.set = (name, value) => { res.headers[name] = value; return res; };
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (payload) => { res.body = payload; return res; };
  if (withWriteHead) {
    res.setHeader = (name, value) => { res.headers[name] = value; };
    res.writeHead = function (status) {
      res.statusCode = typeof status === 'number' ? status : res.statusCode;
      res.headersSent = true;
      return res;
    };
  }
  return res;
}

function fakeReq({
  path = '/v2/apps/com.example',
  method = 'GET',
  headers = {},
  body = {},
  query = {},
  auth = { kind: 'key', orgId: 'org_1', keyId: 'key_1', plan: 'free' }
} = {}) {
  const lowered = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    path,
    method,
    body,
    query,
    auth,
    get(name) { return lowered[String(name).toLowerCase()]; }
  };
}

async function run(req, res = fakeRes()) {
  let nextCalled = false;
  let nextError;
  await chargeCredits()(req, res, (err) => {
    nextCalled = true;
    nextError = err;
  });
  return { res, nextCalled, nextError };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

test('graphqlSourceOf reads POST body then GET query then null', () => {
  assert.equal(graphqlSourceOf({ body: { query: '{ categories }' }, query: { query: '{ ignored }' } }), '{ categories }');
  assert.equal(graphqlSourceOf({ body: {}, query: { query: '{ categories }' } }), '{ categories }');
  assert.equal(graphqlSourceOf({ body: { query: 42 }, query: { query: '{ categories }' } }), '{ categories }');
  assert.equal(graphqlSourceOf({ body: {}, query: {} }), null);
});

test('non-metered paths, anonymous callers and storage-off pass straight through', async () => {
  const nonMetered = await run(fakeReq({ path: '/api/apps/com.example', auth: undefined }));
  assert.equal(nonMetered.nextCalled, true);
  assert.equal(nonMetered.res.headers['X-Credits-Charged'], undefined);

  const noAuth = await run(fakeReq({ auth: null }));
  assert.equal(noAuth.nextCalled, true);

  storeOn = false;
  const storeOff = await run(fakeReq());
  assert.equal(storeOff.nextCalled, true);
  assert.equal(storeOff.res.headers['X-Credits-Charged'], undefined);
});

test('free endpoints stamp zero and skip pre-check and debit', async () => {
  const { res, nextCalled } = await run(fakeReq({ path: '/v2/categories' }));
  assert.equal(nextCalled, true);
  assert.equal(res.headers['X-Credits-Charged'], '0');
  res.emit('finish');
  await flush();
  assert.equal(ledgerState.deductCalls.length, 0);
});

test('logical endpoint header sets charge endpoint and batch cost', async () => {
  const req = fakeReq({
    path: '/v2/apps/batch',
    method: 'POST',
    headers: { 'x-gplay-endpoint': 'apps.batch' },
    body: { appIds: ['a', 'b', 'c'] }
  });
  const { res, nextCalled } = await run(req);
  assert.equal(nextCalled, true);
  assert.deepEqual(req.charge, { cost: 3, endpoint: 'apps.batch' });
  res.writeHead(200);
  assert.equal(res.headers['X-Credits-Charged'], '3');
});

test('GraphQL GET query and batch body are priced from the actual document/array', async () => {
  const gqlReq = fakeReq({
    path: '/v2/graphql',
    method: 'GET',
    query: { query: '{ a: app(appId:"x"){title} b: app(appId:"y"){title} c: categories }' }
  });
  const gql = await run(gqlReq);
  assert.equal(gql.nextCalled, true);
  assert.equal(gqlReq.charge.cost, 2);

  const batchReq = fakeReq({
    path: '/v2/apps/batch',
    method: 'POST',
    body: { appIds: ['a', 'b'] }
  });
  const batch = await run(batchReq);
  assert.equal(batch.nextCalled, true);
  assert.equal(batchReq.charge.cost, 2);
});

test('GraphQL fan-out cap rejects before balance lookup', async () => {
  const fields = Array.from({ length: 21 }, (_, i) => `f${i}: app(appId:"x${i}") { title }`).join(' ');
  const req = fakeReq({ path: '/v2/graphql', method: 'POST', body: { query: `{ ${fields} }` } });
  const { res, nextCalled } = await run(req);
  assert.equal(nextCalled, false);
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.code, 'GRAPHQL_TOO_MANY_RESOURCES');
  assert.equal(res.headers['X-Credits-Charged'], '0');
  assert.equal(ledgerState.deductCalls.length, 0);
});

test('anonymous quota exhaustion returns 402 with signup links', async () => {
  process.env.GPLAY_ANON_DAILY_CREDITS = '2';
  ledgerState.anonSpend = 2;
  const req = fakeReq({
    path: '/v2/apps/com.example/reviews',
    auth: { kind: 'anon', ipHash: 'ip-hash' }
  });
  const { res, nextCalled } = await run(req);
  assert.equal(nextCalled, false);
  assert.equal(res.statusCode, 402);
  assert.equal(res.body.code, 'ANONYMOUS_QUOTA_EXHAUSTED');
  assert.equal(res.headers['X-Credits-Charged'], '0');
  assert.equal(res.body.links.signup, '/auth/login');
});

test('key balance shortfall returns 402 with topup links', async () => {
  ledgerState.balance = 0;
  const req = fakeReq({ path: '/v2/apps/com.example/reviews' });
  const { res, nextCalled } = await run(req);
  assert.equal(nextCalled, false);
  assert.equal(res.statusCode, 402);
  assert.equal(res.body.code, 'INSUFFICIENT_CREDITS');
  assert.equal(res.headers['X-Credits-Charged'], '0');
  assert.match(res.body.detail, /POST \/v2\/me\/topup/);
});

test('conditional requests bypass the up-front balance check', async () => {
  ledgerState.balance = 0;
  const req = fakeReq({
    path: '/v2/apps/com.example/reviews',
    headers: { 'if-none-match': '"etag"' }
  });
  const { res, nextCalled } = await run(req);
  assert.equal(nextCalled, true);
  res.statusCode = 304;
  res.emit('finish');
  await flush();
  assert.equal(ledgerState.deductCalls.length, 0);
});

test('pre-check ledger failures are forwarded to next(err)', async () => {
  ledgerState.getBalanceError = new Error('balance down');
  const { nextError, nextCalled } = await run(fakeReq());
  assert.equal(nextCalled, true);
  assert.match(nextError.message, /balance down/);

  ledgerState.getBalanceError = null;
  ledgerState.getAnonError = new Error('anon down');
  const anon = await run(fakeReq({
    path: '/v2/apps/com.example/reviews',
    auth: { kind: 'anon', ipHash: 'ip' }
  }));
  assert.match(anon.nextError.message, /anon down/);
});

test('successful key response debits on finish with idempotency key', async () => {
  const req = fakeReq({
    path: '/v2/apps/com.example/reviews',
    headers: { 'idempotency-key': 'req-123' }
  });
  const { res, nextCalled } = await run(req);
  assert.equal(nextCalled, true);
  res.writeHead(200);
  assert.equal(res.headers['X-Credits-Charged'], '1');
  res.emit('finish');
  await flush();
  assert.deepEqual(ledgerState.deductCalls, [{
    orgId: 'org_1',
    keyId: 'key_1',
    cost: 1,
    endpoint: '/v2/apps/com.example/reviews',
    requestId: 'req-123'
  }]);
});

test('successful anonymous response records daily spend on finish', async () => {
  const req = fakeReq({
    path: '/v2/apps/com.example/reviews',
    auth: { kind: 'anon', ipHash: 'ip-hash' }
  });
  const { res } = await run(req);
  res.writeHead(200);
  assert.equal(res.headers['X-Credits-Charged'], '1');
  res.emit('finish');
  await flush();
  assert.equal(ledgerState.anonCalls.length, 1);
  assert.equal(ledgerState.anonCalls[0].credits, 1);
  assert.equal(ledgerState.anonCalls[0].ipHash, 'ip-hash');
});

test('writeHead stamps zero for error and 304 outcomes', async () => {
  const req = fakeReq({ path: '/v2/apps/com.example/reviews' });
  const { res } = await run(req);

  res.writeHead(400);
  assert.equal(res.headers['X-Credits-Charged'], '0');

  res.headersSent = false;
  res.writeHead(304);
  assert.equal(res.headers['X-Credits-Charged'], '0');

  res.headersSent = false;
  res.statusCode = 200;
  res.writeHead(); // no status argument -> falls back to res.statusCode
  assert.equal(res.headers['X-Credits-Charged'], '1');
});

test('plain response doubles without writeHead stamp at middleware time', async () => {
  const res = fakeRes(false);
  const req = fakeReq({ path: '/v2/apps/com.example/reviews' });
  const { nextCalled } = await run(req, res);
  assert.equal(nextCalled, true);
  assert.equal(res.headers['X-Credits-Charged'], '1');
});

test('error responses never debit and session auth skips key debit', async () => {
  const errorReq = fakeReq({ path: '/v2/apps/com.example/reviews' });
  const errorRun = await run(errorReq);
  errorRun.res.statusCode = 500;
  errorRun.res.emit('finish');
  await flush();
  assert.equal(ledgerState.deductCalls.length, 0);

  const sessionReq = fakeReq({
    path: '/v2/apps/com.example/reviews',
    auth: { kind: 'session', orgId: 'org_1' }
  });
  const sessionRun = await run(sessionReq);
  assert.equal(sessionRun.nextCalled, true);
  sessionRun.res.emit('finish');
  await flush();
  assert.equal(ledgerState.deductCalls.length, 0);
});

test('debit failures are logged, not thrown', async () => {
  ledgerState.deductError = new Error('debit boom');
  const req = fakeReq({ path: '/v2/apps/com.example/reviews' });
  const { res } = await run(req);
  res.emit('finish');
  await flush();
  assert.ok(logLines.some((line) => line[1] === 'credit debit failed'));
  assert.ok(logLines.some((line) => line[0].err === 'debit boom'));

  logLines.length = 0;
  ledgerState.addAnonError = new Error('anon debit boom');
  const anonReq = fakeReq({
    path: '/v2/apps/com.example/reviews',
    auth: { kind: 'anon', ipHash: 'ip' }
  });
  const anon = await run(anonReq);
  anon.res.emit('finish');
  await flush();
  assert.ok(logLines.some((line) => line[1] === 'anon debit failed'));
});
