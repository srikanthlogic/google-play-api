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

const STROOPS_PER_XLM = 10_000_000n;
const MEMO_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const DEFAULT_INVOICE_TTL_MS = 30 * 60 * 1000;
const DEFAULT_REUSE_MS = 15 * 60 * 1000;

/** Placeholder price until a rate feed exists: 2 XLM per 1,000 credits. */
export function xlmPer1000Credits() {
  const configured = Number(process.env.XLM_PER_1000_CREDITS);
  return Number.isFinite(configured) && configured > 0 ? configured : 2;
}

export function toStroops(xlm) {
  const text = String(xlm ?? '').trim();
  if (!/^\d+(\.\d{1,7})?$/.test(text)) throw new Error(`not an XLM amount: ${JSON.stringify(xlm)}`);
  const [whole, fraction = ''] = text.split('.');
  return BigInt(whole) * STROOPS_PER_XLM + BigInt((fraction + '0000000').slice(0, 7));
}

export function stroopsToXlm(stroops) {
  const value = BigInt(stroops);
  const whole = value / STROOPS_PER_XLM;
  const fraction = String(value % STROOPS_PER_XLM).padStart(7, '0');
  return `${whole}.${fraction}`;
}

export function amountForCredits(credits) {
  const price = xlmPer1000Credits();
  const perThousand = BigInt(Math.round(price * 1e7));
  const stroops = (BigInt(Math.trunc(credits)) * perThousand) / 1000n;
  return stroops;
}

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
  return {
    id: row.id,
    orgId: row.org_id,
    credits: Number(row.credits),
    asset: row.asset,
    status: row.status,
    amountStroops: String(amount),
    amountXlm: stroopsToXlm(amount),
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
  if (paid >= due) return { action: 'credit', reason: 'covers the invoice' };
  if (paid > 0n) return { action: 'short', reason: `paid ${stroopsToXlm(paid)} of ${stroopsToXlm(due)} XLM` };
  return { action: 'ignore', reason: 'zero amount' };
}

/**
 * Mark the invoice paid and grant the credits, exactly once. The UPDATE's
 * status guard is the lock: two concurrent watchers cannot both flip it, and
 * the ledger's request_id = xlm:<tx> is the second line of defence.
 */
export async function applyPayment({ invoiceId, txHash, store = getStore() } = {}) {
  if (!txHash) throw new Error('txHash is required');

  const claimed = await store.one(
    `UPDATE invoices
        SET status = 'paid', tx_hash = ?, paid_at = now()
      WHERE id = ? AND status IN ('pending', 'expired') AND tx_hash IS NULL
      RETURNING *`,
    [txHash, invoiceId]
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

/** The customer's own invoices, newest first — never another org's. */
export async function listInvoices(orgId, { store = getStore(), limit = 10 } = {}) {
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

export default { createInvoice, invoiceView, judgePayment, applyPayment, expireStaleInvoices, listInvoices };
