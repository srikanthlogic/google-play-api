'use strict';

import { addAnonSpend, deductCredits, getAnonSpend, getBalance, recordUsage } from '../ledger.js';
import { storeEnabled } from '../store/index.js';
import { costFor } from '../credits.js';
import { anonDailyCredits, isMeteredPath, today } from './auth.js';
import logger from '../logger.js';

function costForRequest(req) {
  const logical = req.get('x-gplay-endpoint');
  const base = costFor(logical || req.method, logical ? undefined : req.path);
  if (base === 0) return 0;
  const batch = Number(req.body?.appIds?.length);
  return Number.isInteger(batch) && batch > 0 ? base * batch : base;
}

/**
 * Meter a metered request: refuse up front when the caller cannot pay, then
 * debit only after a successful response. Anons spend from the per-IP day
 * bucket; keys spend from the org ledger.
 */
export function chargeCredits() {
  return async function chargeMiddleware(req, res, next) {
    if (!isMeteredPath(req.path) || !req.auth || !storeEnabled()) return next();

    const cost = costForRequest(req);
    req.charge = { cost, endpoint: req.get('x-gplay-endpoint') || req.path };

    if (cost === 0) {
      res.set('X-Credits-Charged', '0');
      return next();
    }

    try {
      if (req.auth.kind === 'anon') {
        const spent = await getAnonSpend(req.auth.ipHash, today());
        if (spent + cost > anonDailyCredits()) {
          res.status(402).json({
            type: 'about:blank#ANONYMOUS_QUOTA_EXHAUSTED',
            title: 'Anonymous daily quota exhausted',
            status: 402,
            code: 'ANONYMOUS_QUOTA_EXHAUSTED',
            detail: `This request costs ${cost} credits and the anonymous daily allowance is ${anonDailyCredits()}.`
          });
          return undefined;
        }
      } else if (req.auth.kind === 'key') {
        const balance = await getBalance(req.auth.orgId);
        if (balance < cost) {
          res.status(402).json({
            type: 'about:blank#INSUFFICIENT_CREDITS',
            title: 'Insufficient credits',
            status: 402,
            code: 'INSUFFICIENT_CREDITS',
            detail: `This request costs ${cost} credits; the org balance is ${balance}.`
          });
          return undefined;
        }
      }
    } catch (err) {
      return next(err);
    }

    res.on('finish', () => {
      if (res.statusCode >= 400) return;
      const { cost: charged, endpoint } = req.charge;
      const requestId = req.get('idempotency-key') || null;

      if (req.auth.kind === 'anon') {
        addAnonSpend(req.auth.ipHash, today(), charged).catch((err) => {
          logger.error({ err: err.message, endpoint }, 'anon debit failed');
        });
        return;
      }
      if (req.auth.kind !== 'key') return;

      deductCredits({
        orgId: req.auth.orgId,
        keyId: req.auth.keyId,
        cost: charged,
        endpoint,
        requestId
      })
        .then(() => recordUsage({
          orgId: req.auth.orgId,
          keyId: req.auth.keyId ?? '',
          endpoint,
          cost: charged
        }))
        .catch((err) => {
          logger.error({ err: err.message, endpoint, orgId: req.auth.orgId }, 'credit debit failed');
        });
    });

    res.set('X-Credits-Charged', String(cost));
    return next();
  };
}

export default chargeCredits;
