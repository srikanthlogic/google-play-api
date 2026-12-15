'use strict';

/**
 * The XLM price per 1,000 credits, in one place (0.0.4).
 *
 * Before this module the rate was parsed independently in booking code and
 * asserted again in the docs, and the arithmetic that turned credits into an
 * amount truncated instead of rounding up — a customer sending the printed
 * amount could come up one stroop short of what the invoice judged due. Now:
 *
 *   - `XLM_PER_1000_CREDITS` is parsed once, strictly (plain decimal XLM, at
 *     most 7 fractional digits, greater than zero, below a sane ceiling), and
 *     an invalid value is a boot failure rather than a mystery invoice;
 *   - credits → stroops is `ceil` on integer stroops, never a float;
 *   - `topupPricing()` is the only source for the API response, the invoice
 *     row and the docs snippet.
 *
 * Amounts stay BigInt stroops end to end (1 XLM = 1e7 stroops).
 */

export const STROOPS_PER_XLM = 10_000_000n;
export const DEFAULT_XLM_PER_1000_CREDITS = '2';
// 10,000 XLM per 1,000 credits: far above any plausible price, low enough that
// a fat-fingered extra zero is caught before a customer sees the invoice.
export const MAX_XLM_PER_1000_CREDITS = '10000';
const XLM_AMOUNT_RE = /^\d+(\.\d{1,7})?$/;

export function toStroops(xlm) {
  const text = String(xlm ?? '').trim();
  if (!XLM_AMOUNT_RE.test(text)) throw new Error(`not an XLM amount: ${JSON.stringify(xlm)}`);
  const [whole, fraction = ''] = text.split('.');
  return BigInt(whole) * STROOPS_PER_XLM + BigInt((fraction + '0000000').slice(0, 7));
}

export function stroopsToXlm(stroops) {
  const value = BigInt(stroops);
  const whole = value / STROOPS_PER_XLM;
  const fraction = String(value % STROOPS_PER_XLM).padStart(7, '0');
  return `${whole}.${fraction}`;
}

/**
 * Validate the configured rate. Returns null when usable, or a one-line
 * human reason (same contract as the auth boot checks). Unset/empty means the
 * documented default, which is valid.
 */
export function xlmPriceIssue(env = process.env) {
  const raw = env.XLM_PER_1000_CREDITS;
  if (raw === undefined || String(raw).trim() === '') return null;
  const text = String(raw).trim();
  if (!XLM_AMOUNT_RE.test(text)) {
    return `XLM_PER_1000_CREDITS must be a plain XLM amount (up to 7 decimals, no sign, no exponent); got ${JSON.stringify(raw)}`;
  }
  const stroops = toStroops(text);
  if (stroops <= 0n) return `XLM_PER_1000_CREDITS must be greater than zero; got ${JSON.stringify(raw)}`;
  if (stroops > toStroops(MAX_XLM_PER_1000_CREDITS)) {
    return `XLM_PER_1000_CREDITS is above the ${MAX_XLM_PER_1000_CREDITS} XLM per 1,000 credits ceiling; got ${JSON.stringify(raw)}`;
  }
  return null;
}

/** Stroops charged per 1,000 credits, from the validated config. */
export function xlmPriceStroopsPer1000(env = process.env) {
  const issue = xlmPriceIssue(env);
  if (issue) throw new Error(issue);
  const raw = env.XLM_PER_1000_CREDITS;
  const text = raw === undefined || String(raw).trim() === '' ? DEFAULT_XLM_PER_1000_CREDITS : String(raw).trim();
  return toStroops(text);
}

/** XLM rate as a number for display/compat (the money path uses stroops). */
export function xlmPer1000Credits(env = process.env) {
  const stroops = xlmPriceStroopsPer1000(env);
  return Number(stroops) / Number(STROOPS_PER_XLM);
}

/**
 * Credits → stroops, rounded UP so the printed amount always covers the
 * invoice. Integer arithmetic only.
 */
export function amountForCredits(credits, env = process.env) {
  const quantity = BigInt(Math.trunc(Number(credits)));
  if (quantity <= 0n) throw new Error('credits must be a positive integer');
  const perThousand = xlmPriceStroopsPer1000(env);
  return (quantity * perThousand + 999n) / 1000n;
}

/**
 * The single description of what a top-up costs. Everything that quotes a
 * price — the top-up response, the invoice view, the dashboard form, the docs
 * snippet — reads this.
 */
export function topupPricing({ credits, env = process.env } = {}) {
  const quantity = Number(credits);
  if (!Number.isInteger(quantity) || quantity <= 0) throw new Error('credits must be a positive integer');
  const stroopsPer1000 = xlmPriceStroopsPer1000(env);
  const amountStroops = amountForCredits(quantity, env);
  return {
    credits: quantity,
    rateXlmPer1000: stroopsToXlm(stroopsPer1000),
    rateStroopsPer1000: String(stroopsPer1000),
    amountStroops: String(amountStroops),
    amountXlm: stroopsToXlm(amountStroops),
    rounding: 'ceil',
    source: 'XLM_PER_1000_CREDITS',
    beta: true
  };
}

export default { toStroops, stroopsToXlm, xlmPriceIssue, xlmPriceStroopsPer1000, xlmPer1000Credits, amountForCredits, topupPricing };
