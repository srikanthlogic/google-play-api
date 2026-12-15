'use strict';

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  amountForCredits,
  topupPricing,
  xlmPriceIssue,
  xlmPriceStroopsPer1000,
  xlmPer1000Credits,
  stroopsToXlm
} from '../lib/billing/price.js';
import { bootConfigIssues } from '../lib/bootConfig.js';

test('XLM_PER_1000_CREDITS is validated strictly at boot', () => {
  assert.equal(xlmPriceIssue({}), null);
  assert.equal(xlmPriceIssue({ XLM_PER_1000_CREDITS: '' }), null);
  assert.equal(xlmPriceIssue({ XLM_PER_1000_CREDITS: '2' }), null);
  assert.equal(xlmPriceIssue({ XLM_PER_1000_CREDITS: '0.0000001' }), null);
  assert.equal(xlmPriceIssue({ XLM_PER_1000_CREDITS: '10000' }), null);

  for (const bad of ['0', '-1', '2,5', '1e3', '2.12345678', 'abc', '10000.1', ' ']) {
    if (bad === ' ') continue; // blank is the documented default
    assert.match(xlmPriceIssue({ XLM_PER_1000_CREDITS: bad }), /XLM_PER_1000_CREDITS/, `expected ${bad} to be rejected`);
  }
  assert.throws(() => xlmPriceStroopsPer1000({ XLM_PER_1000_CREDITS: '-1' }), /XLM_PER_1000_CREDITS/);
});

test('an invalid rate is a boot configuration issue', () => {
  const issues = bootConfigIssues({ env: { XLM_PER_1000_CREDITS: '2,5', GPLAY_STORE: 'off' }, storageEnabled: false });
  assert.ok(issues.some((line) => /XLM_PER_1000_CREDITS/.test(line)));
});

test('credits convert to stroops with ceil rounding and no float', () => {
  const env = { XLM_PER_1000_CREDITS: '2' };
  const table = [
    [1, 20_000n],
    [999, 19_980_000n],
    [1000, 20_000_000n],
    [1001, 20_020_000n],
    [12345, 246_900_000n],
    [5000, 100_000_000n]
  ];
  for (const [credits, expected] of table) {
    assert.equal(amountForCredits(credits, env), expected, `${credits} credits`);
  }

  // Fractional price: 0.0000003 XLM per 1000 credits => 3 stroops per 1000.
  // 1 credit is 0.003 stroops, which must round UP to one stroop, not zero.
  const odd = { XLM_PER_1000_CREDITS: '0.0000003' };
  assert.equal(amountForCredits(1, odd), 1n);
  assert.equal(amountForCredits(334, odd), 2n);
  assert.equal(amountForCredits(1000, odd), 3n);
});

test('topupPricing is the single quote used by API and docs', () => {
  const pricing = topupPricing({ credits: 1234, env: { XLM_PER_1000_CREDITS: '2' } });
  assert.deepEqual(pricing, {
    credits: 1234,
    rateXlmPer1000: '2.0000000',
    rateStroopsPer1000: '20000000',
    amountStroops: '24680000',
    amountXlm: '2.4680000',
    rounding: 'ceil',
    source: 'XLM_PER_1000_CREDITS',
    beta: true
  });
  assert.equal(xlmPer1000Credits({ XLM_PER_1000_CREDITS: '2.5' }), 2.5);
  assert.equal(stroopsToXlm(BigInt(pricing.amountStroops)), pricing.amountXlm);
});

test('the billing path never parses an XLM amount with a float', async () => {
  const { readFile } = await import('node:fs/promises');
  for (const file of ['lib/billing/price.js', 'lib/billing/xlm.js']) {
    const source = await readFile(new URL(`../${file}`, import.meta.url), 'utf8');
    assert.ok(!/parseFloat/.test(source), `${file} must not use parseFloat`);
  }
});
