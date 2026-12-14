'use strict';

import { test } from 'node:test';
import assert from 'node:assert/strict';

import crypto from 'node:crypto';
import Express from 'express';

import { createSchema, skipWithoutDb } from './helpers/db.js';
import { authenticate } from '../lib/middleware/auth.js';
import router, { errorHandler } from '../lib/index.js';
import { getStore, resetStore } from '../lib/store/index.js';
import { getBalance } from '../lib/ledger.js';
import {
  amountForCredits,
  applyPayment,
  createInvoice,
  expireStaleInvoices,
  invoiceView,
  judgePayment,
  toStroops,
  stroopsToXlm
} from '../lib/billing/xlm.js';

const ADDRESS = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB4VL';
process.env.XLM_ADDRESS = ADDRESS;
delete process.env.XLM_PER_1000_CREDITS;

async function schema(t) {
  if (skipWithoutDb(t)) return null;
  const ctx = await createSchema('xlm');
  process.env.DATABASE_URL = ctx.url;
  resetStore();
  const store = getStore();
  await store.migrate();
  await store.exec(
    'INSERT INTO orgs (id, name, plan) VALUES (\'org_x\', \'org_x\', \'free\') ON CONFLICT DO NOTHING',
    []
  );
  const secret = 'abcdefghijklmnopqrstuvwxyz234567';
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(secret, salt, 32);
  await store.exec(
    `INSERT INTO api_keys (id, org_id, name, prefix, last4, hash, status, created_at)
     VALUES (?, ?, 'test', 'cccccccccc', ?, ?, 'active', now())`,
    [crypto.randomUUID(), 'org_x', secret.slice(-4), `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`]
  );

  return { store, drop: ctx.drop, key: { token: `gpa_cccccccccc_${secret}` } };
}

test('XLM amounts convert to stroops without a float', () => {
  assert.equal(toStroops('1'), 10_000_000n);
  assert.equal(toStroops('0.0000001'), 1n);
  assert.equal(toStroops('12.3456789'), 123_456_789n);
  assert.throws(() => toStroops('1.00000001'), /not an XLM amount/);
  assert.throws(() => toStroops('1e3'), /not an XLM amount/);
  assert.throws(() => toStroops('-1'), /not an XLM amount/);
  assert.equal(stroopsToXlm(123_456_789n), '12.3456789');
  assert.equal(stroopsToXlm(1n), '0.0000001');
  assert.equal(stroopsToXlm(10_000_000n), '1.0000000');
});

test('the price table is 2 XLM per 1,000 credits by default', () => {
  resetStore();
  assert.equal(amountForCredits(1000), 20_000_000n);
  assert.equal(amountForCredits(500), 10_000_000n);
  process.env.XLM_PER_1000_CREDITS = '3';
  assert.equal(amountForCredits(1000), 30_000_000n);
  delete process.env.XLM_PER_1000_CREDITS;
});

test('an invoice can be created, viewed and reused while it is live', async (t) => {
  const ctx = await schema(t);
  if (!ctx) return;
  t.after(async () => {
    await getStore().close();
    resetStore();
    await ctx.drop();
  });

  const { invoice } = await createInvoice({ orgId: 'org_x', credits: 5000, store: ctx.store });
  assert.match(invoice.id, /^inv_[a-z2-7]{6}$/);
  assert.match(invoice.memo, /^GPA[A-Z2-7]{10}$/);
  assert.ok(invoice.memo.length <= 28, 'memo must fit a Stellar text memo');
  assert.equal(invoice.address, ADDRESS);
  assert.equal(String(invoice.amount_stroops), '100000000');

  const view = invoiceView(invoice);
  assert.equal(view.amountXlm, '10.0000000');
  assert.deepEqual(view.payTo, { address: ADDRESS, memo: invoice.memo, amountXlm: '10.0000000', asset: 'XLM' });

  const again = await createInvoice({ orgId: 'org_x', credits: 5000, store: ctx.store });
  assert.equal(again.reused, true);
  assert.equal(again.invoice.id, invoice.id);
});

test('a different amount gets its own memo', async (t) => {
  const ctx = await schema(t);
  if (!ctx) return;
  t.after(async () => {
    await getStore().close();
    resetStore();
    await ctx.drop();
  });

  const a = await createInvoice({ orgId: 'org_x', credits: 1000, store: ctx.store });
  const b = await createInvoice({ orgId: 'org_x', credits: 2000, store: ctx.store });
  assert.notEqual(a.invoice.memo, b.invoice.memo);
});

test('payments are judged on asset, destination and amount', () => {
  const invoice = { address: ADDRESS, amount_stroops: '20000000', asset: 'XLM' };
  assert.equal(judgePayment({ to: ADDRESS, amount: '2.0000000', asset_type: 'native' }, invoice).action, 'credit');
  assert.equal(judgePayment({ to: ADDRESS, amount: '5.0000000', asset_type: 'native' }, invoice).action, 'credit');
  assert.equal(judgePayment({ to: ADDRESS, amount: '1.5000000', asset_type: 'native' }, invoice).action, 'short');
  assert.equal(judgePayment({ to: ADDRESS, amount: '2.0000000', asset_type: 'credit_alphanum4' }, invoice).action, 'ignore');
  assert.equal(judgePayment({ to: 'GBBB', amount: '2.0000000', asset_type: 'native' }, invoice).action, 'ignore');
  assert.equal(judgePayment({ to: ADDRESS, amount: '0', asset_type: 'native' }, invoice).action, 'ignore');
});

test('applying a payment credits once, even when replayed', async (t) => {
  const ctx = await schema(t);
  if (!ctx) return;
  t.after(async () => {
    await getStore().close();
    resetStore();
    await ctx.drop();
  });

  const { invoice } = await createInvoice({ orgId: 'org_x', credits: 5000, store: ctx.store });
  const first = await applyPayment({ invoiceId: invoice.id, txHash: 'abc123', store: ctx.store });
  assert.equal(first.credited, true);
  assert.equal(first.invoice.status, 'paid');
  assert.equal(first.balance, 5000);

  const replay = await applyPayment({ invoiceId: invoice.id, txHash: 'abc123', store: ctx.store });
  assert.equal(replay.credited, false);
  assert.equal(replay.balance, 5000, 'a replayed transaction must not grant again');

  const ledger = await ctx.store.all('SELECT request_id, delta FROM ledger WHERE org_id = ?', ['org_x']);
  assert.deepEqual(ledger.map((r) => [r.request_id, r.delta]), [['xlm:abc123', 5000]]);
});

test('an expired invoice still credits the customer who paid late', async (t) => {
  const ctx = await schema(t);
  if (!ctx) return;
  t.after(async () => {
    await getStore().close();
    resetStore();
    await ctx.drop();
  });

  const { invoice } = await createInvoice({ orgId: 'org_x', credits: 1000, store: ctx.store });
  await ctx.store.exec('UPDATE invoices SET expires_at = now() - interval \'5 minutes\' WHERE id = ?', [invoice.id]);
  assert.equal(await expireStaleInvoices({ store: ctx.store }), 1);

  const late = await applyPayment({ invoiceId: invoice.id, txHash: 'late1', store: ctx.store });
  assert.equal(late.credited, true);
  assert.equal(await getBalance('org_x'), 1000);
});

/**
 * The customer-facing half: a key holder can mint a top-up invoice and read it
 * back. Both calls must stay free — an org at zero balance is exactly who needs
 * this screen.
 */
test('POST /v2/me/topup mints an invoice and GET /v2/me/invoices returns it', async (t) => {
  const ctx = await schema(t);
  if (!ctx) return;

  const secret = 'abcdefghijklmnopqrstuvwxyz234567';
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(secret, salt, 32);
  await ctx.store.exec(
    `INSERT INTO api_keys (id, org_id, name, prefix, last4, hash, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'active', now())`,
    [crypto.randomUUID(), 'org_x', 'topup', 'bbbbbbbbbb', secret.slice(-4),
      `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`]
  );

  process.env.GPLAY_AUTH_MODE = 'required';
  const app = Express();
  app.use(Express.json());
  app.use(authenticate());
  app.use('/v2', router);
  app.use(errorHandler);

  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    delete process.env.GPLAY_AUTH_MODE;
    await getStore().close();
    resetStore();
    await ctx.drop();
  });

  const token = `gpa_bbbbbbbbbb_${secret}`;
  const post = (body) => fetch(`${base}/v2/me/topup`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body)
  });

  const created = await post({ credits: 5000 });
  assert.equal(created.status, 200);
  const invoice = await created.json();
  assert.equal(invoice.credits, 5000);
  assert.equal(invoice.status, 'pending');
  assert.equal(invoice.payTo.address, ADDRESS);
  assert.match(invoice.payTo.memo, /^GPA[A-Z2-7]{10}$/);
  assert.equal(invoice.amountXlm, '10.0000000');

  const again = await (await post({ credits: 5000 })).json();
  assert.equal(again.id, invoice.id);
  assert.equal(again.reused, true);

  assert.equal((await post({ credits: 0 })).status, 400);

  const listed = await (await fetch(`${base}/v2/me/invoices`, {
    headers: { authorization: `Bearer ${token}` }
  })).json();
  assert.deepEqual(listed.invoices.map((row) => row.id), [invoice.id]);

  const debits = await ctx.store.all('SELECT * FROM ledger WHERE kind = \'debit\'');
  assert.deepEqual(debits, []);
});

test('a deployment with no receiving address answers 503, not 500', async (t) => {
  const ctx = await schema(t);
  if (!ctx) return;

  const savedAddress = process.env.XLM_ADDRESS;
  delete process.env.XLM_ADDRESS;

  const app = Express();
  app.use(Express.json());
  app.use(authenticate());
  app.use('/v2', router);
  app.use(errorHandler);
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    process.env.XLM_ADDRESS = savedAddress;
    await getStore().close();
    resetStore();
    await ctx.drop();
  });

  const call = await fetch(`${base}/v2/me/topup`, {
    method: 'POST',
    headers: { authorization: `Bearer ${ctx.key.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ credits: 1000 })
  });

  assert.equal(call.status, 503);
  const body = await call.json();
  assert.equal(body.code, 'TOPUPS_NOT_CONFIGURED');
});
