#!/usr/bin/env node
'use strict';

/**
 * Poll the receiving Stellar account for XLM payments, credit matching
 * invoices, expire the rest.
 *
 *   node scripts/xlm-watch.mjs [--dry-run] [--limit 200]
 *
 * Env: DATABASE_URL, XLM_ADDRESS, HORIZON_URL (default mainnet horizon).
 *
 * Runs from cron every few minutes. Every credited payment is keyed on its
 * transaction hash, so overlapping or repeated runs cannot credit twice. The
 * poll is `order=desc` over the most recent page, which is enough at top-up
 * volumes; the DB is the source of truth, not a cursor.
 */

import { getStore, resetStore } from '../lib/store/index.js';
import { applyPayment, expireStaleInvoices, judgePayment, invoiceView, recordPartialPayment } from '../lib/billing/xlm.js';

const HORIZON = (process.env.HORIZON_URL || 'https://horizon.stellar.org').replace(/\/+$/, '');
const ADDRESS = String(process.env.XLM_ADDRESS || '').trim();

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : fallback;
}

async function getJson(url) {
  const response = await fetch(url, { headers: { accept: 'application/hal+json, application/json' } });
  if (!response.ok) throw new Error(`GET ${url} -> ${response.status}`);
  return response.json();
}

/** Horizon's payment record has no memo; the transaction does. */
async function memoOf(hash, cache) {
  if (cache.has(hash)) return cache.get(hash);
  const tx = await getJson(`${HORIZON}/transactions/${hash}`);
  const memo = tx.memo_type === 'text' ? String(tx.memo || '').trim().toUpperCase() : '';
  cache.set(hash, memo);
  return memo;
}

async function main() {
  if (!ADDRESS) {
    console.error('XLM_ADDRESS is not set');
    process.exit(2);
  }
  const dryRun = process.argv.includes('--dry-run');
  const limit = Number(arg('limit', 200));

  const store = getStore();
  await store.migrate();

  const page = await getJson(`${HORIZON}/accounts/${ADDRESS}/payments?order=desc&limit=${Math.min(limit, 200)}`);
  const incoming = (page._embedded?.records || []).filter((record) =>
    record.type === 'payment' &&
    record.asset_type === 'native' &&
    record.to === ADDRESS &&
    record.transaction_successful !== false
  );

  const memos = new Map();
  const summary = { address: ADDRESS, scanned: incoming.length, credited: [], short: [], unknown: [], expired: 0, dryRun };

  for (const payment of incoming) {
    const memo = await memoOf(payment.transaction_hash, memos);
    if (!memo) {
      summary.unknown.push({ txHash: payment.transaction_hash, amount: payment.amount, why: 'no memo' });
      continue;
    }

    const invoice = await store.one(
      'SELECT * FROM invoices WHERE memo = ? AND status = \'pending\' ORDER BY created_at DESC LIMIT 1',
      [memo]
    );
    if (!invoice) {
      const settled = await store.one('SELECT id, status FROM invoices WHERE memo = ?', [memo]);
      summary.unknown.push({
        txHash: payment.transaction_hash,
        memo,
        amount: payment.amount,
        why: settled ? `invoice ${settled.id} is ${settled.status}` : 'no invoice for memo'
      });
      continue;
    }

    const verdict = judgePayment(payment, invoice);
    if (verdict.action === 'short') {
      // Record what arrived so the customer sees a partially-paid invoice and
      // the operator sees the shortfall; still not credited until it clears.
      if (!dryRun) await recordPartialPayment({ invoiceId: invoice.id, receivedStroops: verdict.paidStroops });
      summary.short.push({
        invoiceId: invoice.id,
        txHash: payment.transaction_hash,
        receivedStroops: verdict.paidStroops,
        why: verdict.reason
      });
      continue;
    }
    if (verdict.action !== 'credit') {
      summary.unknown.push({ txHash: payment.transaction_hash, memo, why: verdict.reason });
      continue;
    }

    if (dryRun) {
      summary.credited.push({ invoiceId: invoice.id, txHash: payment.transaction_hash, credits: Number(invoice.credits), dryRun: true });
      continue;
    }

    const result = await applyPayment({
      invoiceId: invoice.id,
      txHash: payment.transaction_hash,
      receivedStroops: verdict.paidStroops ?? null
    });
    summary.credited.push({
      invoiceId: invoice.id,
      txHash: payment.transaction_hash,
      credits: Number(invoice.credits),
      credited: result.credited,
      balance: result.balance,
      view: invoiceView(result.invoice || invoice).status
    });
  }

  if (!dryRun) summary.expired = await expireStaleInvoices();

  await store.close();
  resetStore();
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
