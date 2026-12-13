#!/usr/bin/env node
'use strict';

/**
 * Create and inspect XLM top-up invoices — the operator side of crypto billing.
 *
 *   node scripts/xlm-invoice.mjs create --org demo --credits 5000
 *   node scripts/xlm-invoice.mjs list --org demo
 *   node scripts/xlm-invoice.mjs show --id inv_ab12cd34ef56
 *
 * Env: DATABASE_URL, XLM_ADDRESS (receiving account), XLM_PER_1000_CREDITS.
 */

import { getStore, resetStore } from '../lib/store/index.js';
import { createInvoice, invoiceView, xlmPer1000Credits } from '../lib/billing/xlm.js';

function flags(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) {
      out[key] = next;
      i += 1;
    } else {
      out[key] = true;
    }
  }
  return out;
}

async function resolveOrg(store, name) {
  if (!name) throw new Error('--org is required');
  const org = await store.one('SELECT id, name, plan FROM orgs WHERE name = ?', [name]);
  if (!org) throw new Error(`no org named ${name}`);
  return org;
}

async function main() {
  const [command = 'list', ...rest] = process.argv.slice(2);
  const args = flags(rest);
  const store = getStore();
  await store.migrate();

  if (command === 'create') {
    const org = await resolveOrg(store, args.org);
    const { invoice, reused } = await createInvoice({
      orgId: org.id,
      credits: Number(args.credits ?? 1000),
      store
    });
    const view = invoiceView(invoice);
    process.stdout.write(`${JSON.stringify({ ...view, org: org.name, reused }, null, 2)}\n`);
    process.stdout.write(`\nPay ${view.amountXlm} XLM to ${view.address} with memo ${view.memo}\n`);
    return;
  }

  if (command === 'show') {
    const invoice = await store.one('SELECT * FROM invoices WHERE id = ?', [String(args.id)]);
    if (!invoice) throw new Error(`no invoice ${args.id}`);
    process.stdout.write(`${JSON.stringify(invoiceView(invoice), null, 2)}\n`);
    return;
  }

  if (command === 'list') {
    const org = await resolveOrg(store, args.org);
    const rows = await store.all(
      'SELECT * FROM invoices WHERE org_id = ? ORDER BY created_at DESC LIMIT 20',
      [org.id]
    );
    process.stdout.write(`${JSON.stringify({ org: org.name, price: `${xlmPer1000Credits()} XLM / 1,000 credits`, invoices: rows.map(invoiceView) }, null, 2)}\n`);
    return;
  }

  process.stderr.write('usage: xlm-invoice.mjs <create|list|show> [--org <name>] [--credits <n>] [--id <invoice>]\n');
  process.exitCode = 2;
}

main()
  .catch((err) => {
    process.stderr.write(`${err.message}\n`);
    process.exitCode = 1;
  })
  .finally(async () => {
    try {
      await getStore().close();
      resetStore();
    } catch {
      /* store may never have opened */
    }
  });
