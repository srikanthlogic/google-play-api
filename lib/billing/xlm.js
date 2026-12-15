'use strict';

/**
 * Crypto top-ups on Stellar, before any payment processor exists.
 *
 * One receiving account, one memo per invoice — the pattern every exchange
 * uses, and the cheapest possible rail: no platform fee, a fraction of a cent
 * of network fee, and settlement in seconds. The invoice memo is the only
 * thing tying a payment to an org, so it is generated here and never reused
 * while an invoice is live.
 *
 * Money never touches a float: amounts are stroops (1 XLM = 1e7) end to end.
 */

import crypto from 'node:crypto';

import { getStore } from '../store/index.js';
import { AppError } from '../errors.js';
import { grantCredits, getBalance } from '../ledger.js';
import {
  STROOPS_PER_XLM,
  toStroops,
  stroopsToXlm,
  xlmPer1000Credits,
  amountForCredits,
  topupPricing
} from './price.js';

export { STROOPS_PER_XLM, toStroops, stroopsToXlm, xlmPer1000Credits, amountForCredits, topupPricing };

const MEMO_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const DEFAULT_INVOICE_TTL_MS = 30 * 60 * 1000;
const DEFAULT_REUSE_MS = 15 * 60 * 1000;

export function newMemo() {
  let suffix = '';
  for (const byte of crypto.randomBytes(10)) suffix += MEMO_ALPHABET[byte % 32];
  return `GPA${suffix}`;
}

function newInvoiceId() {
  let suffix = '';
  for (const byte of crypto.randomBytes(6)) suffix += MEMO_ALPHABET[byte % 32].toLowerCase();
  return `inv_${suffix}`;
}

function receivingAddress() {
  const address = String(process.env.XLM_ADDRESS || '').trim();
  if (!address) {
    const err = new AppError('XLM top-ups are not configured on this deployment', 503);
    err.code = 'TOPUPS_NOT_CONFIGURED';
    throw err;
  }
  return address;
}

/**
 * Create a pending invoice, or hand back the one the customer is already
 * sitting on. Refreshing a payment page must not mint a second memo and a
 * second address to reconcile.
 */
export async function createInvoice({ orgId, credits, store = getStore() } = {}) {
  const quantity = Number(credits);
  if (!Number.isInteger(quantity) || quantity <= 0) throw new Error('credits must be a positive integer');

  const now = Date.now();
  const recent = await store.one(
    `SELECT * FROM invoices
      WHERE org_id = ? AND credits = ? AND status = 'pending' AND expires_at > to_timestamp(?)
      ORDER BY created_at DESC LIMIT 1`,
    [orgId, quantity, Math.floor((now - DEFAULT_REUSE_MS) / 1000)]
  );
  if (recent) return { invoice: recent, reused: true };

  const address = receivingAddress();
  const row = {
    id: newInvoiceId(),
    org_id: orgId,
    memo: newMemo(),
    credits: quantity,
    asset: 'XLM',
    address,
    amount_stroops: amountForCredits(quantity),
    status: 'pending',
    tx_hash: null,
    expires_at: new Date(now + DEFAULT_INVOICE_TTL_MS)
  };

  await store.exec(
    `INSERT INTO invoices (id, org_id, memo, credits, asset, address, amount_stroops, status, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
    [row.id, row.org_id, row.memo, row.credits, row.asset, row.address, String(row.amount_stroops), row.expires_at]
  );

  return { invoice: await store.one('SELECT * FROM invoices WHERE id = ?', [row.id]), reused: false };
}

/** Everything a customer needs to pay, and nothing about other orgs. */
export function invoiceView(row) {
  const amount = BigInt(row.amount_stroops);
  const received = BigInt(row.received_stroops ?? 0);
  const excess = BigInt(row.excess_stroops ?? 0);
  const partiallyPaid = row.status === 'pending' && received > 0n && received < amount;
  return {
    id: row.id,
    orgId: row.org_id,
    credits: Number(row.credits),
    asset: row.asset,
    status: row.status,
    amountStroops: String(amount),
    amountXlm: stroopsToXlm(amount),
    receivedStroops: String(received),
    receivedXlm: stroopsToXlm(received),
    excessStroops: String(excess),
    excessXlm: stroopsToXlm(excess),
    partiallyPaid,
    address: row.address,
    memo: row.memo,
    payTo: { address: row.address, memo: row.memo, amountXlm: stroopsToXlm(amount), asset: row.asset },
    txHash: row.tx_hash || null,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    paidAt: row.paid_at || null
  };
}

/**
 * Decide what an on-chain payment means for an invoice, without touching the
 * ledger. `short` is not a failure: the customer can send the remainder and a
 * later run credits the whole invoice.
 */
export function judgePayment(payment, invoice) {
  if (payment.asset_type && payment.asset_type !== 'native') {
    return { action: 'ignore', reason: `asset ${payment.asset_type} is not XLM` };
  }
  if (invoice.asset && invoice.asset !== 'XLM') {
    return { action: 'ignore', reason: `invoice is denominated in ${invoice.asset}` };
  }
  if (payment.to && payment.to !== invoice.address) {
    return { action: 'ignore', reason: 'payment went to a different account' };
  }
  const paid = toStroops(payment.amount);
  const due = BigInt(invoice.amount_stroops);
  if (paid >= due) return { action: 'credit', reason: 'covers the invoice', paidStroops: String(paid) };
  if (paid > 0n) {
    return { action: 'short', reason: `paid ${stroopsToXlm(paid)} of ${stroopsToXlm(due)} XLM`, paidStroops: String(paid) };
  }
  return { action: 'ignore', reason: 'zero amount' };
}

/**
 * Mark the invoice paid and grant the credits, exactly once. The UPDATE's
 * status guard is the lock: two concurrent watchers cannot both flip it, and
 * the ledger's request_id = xlm:<tx> is the second line of defence.
 */
export async function applyPayment({ invoiceId, txHash, receivedStroops = null, store = getStore() } = {}) {
  if (!txHash) throw new Error('txHash is required');

  // Judge the payment on the amount we actually saw when the caller tells us,
  // and record what arrived: `received_stroops` is the payment, `excess_stroops`
  // is the part beyond the invoice amount (kept on the invoice so the customer
  // and the operator can both see it — never silently dropped).
  const existing = await store.one('SELECT org_id, amount_stroops, received_stroops FROM invoices WHERE id = ?', [invoiceId]);
  if (!existing) return { credited: false, invoice: null, balance: null };
  const due = BigInt(existing.amount_stroops);
  const received = receivedStroops === null ? due : BigInt(receivedStroops);
  if (received < due) {
    return {
      credited: false,
      short: true,
      invoice: await store.one('SELECT * FROM invoices WHERE id = ?', [invoiceId]),
      balance: await getBalance(existing.org_id)
    };
  }
  const excess = received > due ? received - due : 0n;

  const claimed = await store.one(
    `UPDATE invoices
        SET status = 'paid', tx_hash = ?, paid_at = now(),
            received_stroops = ?, excess_stroops = ?
      WHERE id = ? AND status IN ('pending', 'expired') AND tx_hash IS NULL
      RETURNING *`,
    [txHash, String(received), String(excess), invoiceId]
  );

  if (!claimed) {
    const current = await store.one('SELECT * FROM invoices WHERE id = ?', [invoiceId]);
    return { credited: false, invoice: current, balance: await getBalance(current?.org_id) };
  }

  const { balance } = await grantCredits({
    orgId: claimed.org_id,
    credits: Number(claimed.credits),
    note: `XLM top-up ${claimed.id}`,
    requestId: `xlm:${txHash}`
  });

  return { credited: true, invoice: claimed, balance };
}

/**
 * Record an underpayment without crediting it: the invoice stays pending, the
 * customer can send the remainder, and `partiallyPaid` tells them why nothing
 * landed yet. Keeps the largest amount seen for the invoice (a top-up may be a
 * second payment after a first short one).
 */
export async function recordPartialPayment({ invoiceId, receivedStroops, store = getStore() } = {}) {
  if (receivedStroops === undefined || receivedStroops === null) throw new Error('receivedStroops is required');
  const received = BigInt(receivedStroops);
  const row = await store.one(
    `UPDATE invoices
        SET received_stroops = GREATEST(received_stroops, ?)
      WHERE id = ? AND status = 'pending'
      RETURNING *`,
    [String(received), invoiceId]
  );
  return row || null;
}

/** The customer's own invoices, newest first — never another org's. */
export async function listInvoices(orgId, { store = getStore(), limit = 10 } = {}) {
  // Expiry is bookkeeping, not a job the customer should wait for: a pending
  // invoice past its TTL must never read as payable even if the watcher is late.
  await expireStaleInvoices({ store });
  const rows = await store.all(
    'SELECT * FROM invoices WHERE org_id = ? ORDER BY created_at DESC LIMIT ?',
    [orgId, limit]
  );
  return rows.map(invoiceView);
}

export async function expireStaleInvoices({ store = getStore() } = {}) {
  const rows = await store.all(
    `UPDATE invoices SET status = 'expired'
      WHERE status = 'pending' AND expires_at < now()
      RETURNING id`,
    []
  );
  return rows.length;
}

export default { createInvoice, invoiceView, judgePayment, applyPayment, recordPartialPayment, expireStaleInvoices, listInvoices };
