'use strict';

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createSchema, skipWithoutDb } from './helpers/db.js';
import { getStore, resetStore } from '../lib/store/index.js';
import { getBalance } from '../lib/ledger.js';
import {
  applyPayment,
  createInvoice,
  expireStaleInvoices,
  invoiceView,
  listInvoices,
  recordPartialPayment
} from '../lib/billing/xlm.js';

const ADDRESS = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB4VL';
process.env.XLM_ADDRESS = ADDRESS;
delete process.env.XLM_PER_1000_CREDITS;

async function schema(t) {
  if (skipWithoutDb(t)) return null;
  const ctx = await createSchema('settle');
  process.env.DATABASE_URL = ctx.url;
  resetStore();
  const store = getStore();
  await store.migrate();
  await store.exec(
    'INSERT INTO orgs (id, name, plan) VALUES (\'org_s\', \'org_s\', \'free\') ON CONFLICT DO NOTHING',
    []
  );
  return { store, drop: ctx.drop };
}

test('an underpayment is recorded on the invoice and stays pending', async (t) => {
  const ctx = await schema(t);
  if (!ctx) return;
  t.after(async () => {
    await getStore().close();
    resetStore();
    await ctx.drop();
  });

  const { invoice } = await createInvoice({ orgId: 'org_s', credits: 1000, store: ctx.store });
  assert.equal(String(invoice.amount_stroops), '20000000');

  // 0.5 XLM of a 2 XLM invoice.
  const partial = await recordPartialPayment({ invoiceId: invoice.id, receivedStroops: '5000000', store: ctx.store });
  assert.equal(String(partial.received_stroops), '5000000');
  assert.equal(partial.status, 'pending');

  const view = invoiceView(partial);
  assert.equal(view.status, 'pending');
  assert.equal(view.receivedStroops, '5000000');
  assert.equal(view.receivedXlm, '0.5000000');
  assert.equal(view.excessStroops, '0');
  assert.equal(view.partiallyPaid, true);

  // A later, larger payment keeps the largest amount seen rather than shrinking it.
  const second = await recordPartialPayment({ invoiceId: invoice.id, receivedStroops: '2000000', store: ctx.store });
  assert.equal(String(second.received_stroops), '5000000');

  assert.equal(await getBalance('org_s'), 0, 'a partial payment must not credit anything');
});

test('an overpayment is credited once and the excess is recorded, not dropped', async (t) => {
  const ctx = await schema(t);
  if (!ctx) return;
  t.after(async () => {
    await getStore().close();
    resetStore();
    await ctx.drop();
  });

  const { invoice } = await createInvoice({ orgId: 'org_s', credits: 1000, store: ctx.store });
  const result = await applyPayment({
    invoiceId: invoice.id,
    txHash: 'over1',
    receivedStroops: '50000000', // 5 XLM for a 2 XLM invoice
    store: ctx.store
  });
  assert.equal(result.credited, true);
  assert.equal(result.invoice.status, 'paid');
  assert.equal(String(result.invoice.received_stroops), '50000000');
  assert.equal(String(result.invoice.excess_stroops), '30000000');

  const view = invoiceView(result.invoice);
  assert.equal(view.excessXlm, '3.0000000');
  assert.equal(view.receivedXlm, '5.0000000');
  assert.equal(view.partiallyPaid, false);
  assert.equal(view.status, 'paid');

  assert.equal(result.balance, 1000, 'overpayment credits the invoice amount, not the excess');
  const replay = await applyPayment({
    invoiceId: invoice.id,
    txHash: 'over1',
    receivedStroops: '50000000',
    store: ctx.store
  });
  assert.equal(replay.credited, false);
  assert.equal(await getBalance('org_s'), 1000);
});

test('applying a short payment does not credit or mark paid', async (t) => {
  const ctx = await schema(t);
  if (!ctx) return;
  t.after(async () => {
    await getStore().close();
    resetStore();
    await ctx.drop();
  });

  const { invoice } = await createInvoice({ orgId: 'org_s', credits: 1000, store: ctx.store });
  const result = await applyPayment({
    invoiceId: invoice.id,
    txHash: 'short1',
    receivedStroops: '5000000',
    store: ctx.store
  });
  assert.equal(result.credited, false);
  assert.equal(result.short, true);
  assert.equal(result.invoice.status, 'pending');
  assert.equal(await getBalance('org_s'), 0);
  const ledger = await ctx.store.all('SELECT * FROM ledger WHERE org_id = ?', ['org_s']);
  assert.equal(ledger.length, 0);
});

test('expired invoices never read as payable, and listInvoices expires them', async (t) => {
  const ctx = await schema(t);
  if (!ctx) return;
  t.after(async () => {
    await getStore().close();
    resetStore();
    await ctx.drop();
  });

  const { invoice } = await createInvoice({ orgId: 'org_s', credits: 1000, store: ctx.store });
  await ctx.store.exec('UPDATE invoices SET expires_at = now() - interval \'1 minute\' WHERE id = ?', [invoice.id]);

  // No explicit sweep call: listing must not show a lapsed invoice as pending.
  const listed = await listInvoices('org_s', { store: ctx.store });
  assert.equal(listed[0].id, invoice.id);
  assert.equal(listed[0].status, 'expired');

  assert.equal(await expireStaleInvoices({ store: ctx.store }), 0, 'second expiry is a no-op');
});

test('a second organisation cannot see another org invoice', async (t) => {
  const ctx = await schema(t);
  if (!ctx) return;
  t.after(async () => {
    await getStore().close();
    resetStore();
    await ctx.drop();
  });

  await ctx.store.exec(
    'INSERT INTO orgs (id, name, plan) VALUES (\'org_t\', \'org_t\', \'free\') ON CONFLICT DO NOTHING',
    []
  );
  const { invoice } = await createInvoice({ orgId: 'org_s', credits: 1000, store: ctx.store });
  const other = await listInvoices('org_t', { store: ctx.store });
  assert.equal(other.length, 0);
  assert.notEqual(invoice.org_id, 'org_t');
});

test('the top-up response carries the pricing block', async (t) => {
  const ctx = await schema(t);
  if (!ctx) return;
  t.after(async () => {
    await getStore().close();
    resetStore();
    await ctx.drop();
  });

  // Directly exercise handler shape: invoiceView + topupPricing must agree.
  const { topupPricing } = await import('../lib/billing/xlm.js');
  const { invoice } = await createInvoice({ orgId: 'org_s', credits: 5000, store: ctx.store });
  const view = invoiceView(invoice);
  const pricing = topupPricing({ credits: 5000 });
  assert.equal(pricing.amountStroops, view.amountStroops);
  assert.equal(pricing.amountXlm, view.amountXlm);
});
