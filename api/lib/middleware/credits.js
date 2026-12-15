'use strict';

import { addAnonSpend, deductCredits, getAnonSpend, getBalance } from '../ledger.js';
import { storeEnabled } from '../store/index.js';
import { costFor } from '../credits.js';
import { anonDailyCredits, isMeteredPath, today } from './auth.js';
import { countExpensiveRootFields, graphqlCost, maxGraphqlResources } from '../graphql/cost.js';
import logger from '../logger.js';

/** Raw GraphQL document from a POST body or a GET `?query=` parameter. */
export function graphqlSourceOf(req) {
  if (typeof req.body?.query === 'string') return req.body.query;
  if (typeof req.query?.query === 'string') return req.query.query;
  return null;
}

function costForRequest(req) {
  const logical = req.get('x-gplay-endpoint');
  const base = costFor(logical || req.method, logical ? undefined : req.path);
  if (base === 0) return 0;
  // GraphQL: charge per expensive root field (aliases/fragments expanded),
  // not a flat per-query price a wide query could amplify.
  if (!logical && req.path === '/v2/graphql') return graphqlCost(graphqlSourceOf(req));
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

    // Fan-out cap: a single GraphQL document may resolve at most
    // GRAPHQL_MAX_RESOURCES expensive root fields (REST batch parity).
    if (req.path === '/v2/graphql') {
      const resources = countExpensiveRootFields(graphqlSourceOf(req));
      const cap = maxGraphqlResources();
      if (resources !== null && resources > cap) {
        res.set('X-Credits-Charged', '0');
        res.status(400).json({
          type: 'about:blank#GRAPHQL_TOO_MANY_RESOURCES',
          title: 'Too many resources in one query',
          status: 400,
          code: 'GRAPHQL_TOO_MANY_RESOURCES',
          detail: `This query resolves ${resources} resources; the maximum is ${cap}. Split it into multiple requests.`
        });
        return undefined;
      }
    }

    const cost = costForRequest(req);
    req.charge = { cost, endpoint: req.get('x-gplay-endpoint') || req.path };

    // Conditional requests may turn into a free 304 downstream (F3 ETags):
    // never refuse them up front for balance — freshness is only known once
    // the router answers, and the debit below skips 304s.
    const conditional = Boolean(req.get('if-none-match') || req.get('if-modified-since'));

    if (cost === 0) {
      res.set('X-Credits-Charged', '0');
      return next();
    }

    try {
      if (conditional) {
        // fall through to the debit hook, which charges only on a real body
      } else if (req.auth.kind === 'anon') {
        const spent = await getAnonSpend(req.auth.ipHash, today());
        if (spent + cost > anonDailyCredits()) {
          res.set('X-Credits-Charged', '0');
          res.status(402).json({
            type: 'about:blank#ANONYMOUS_QUOTA_EXHAUSTED',
            title: 'Anonymous daily quota exhausted',
            status: 402,
            code: 'ANONYMOUS_QUOTA_EXHAUSTED',
            detail: `This request costs ${cost} credits and the anonymous daily allowance is ${anonDailyCredits()}. Create a free account at /auth/login for a weekly credit allowance.`,
            links: { signup: '/auth/login', pricing: '/docs/pricing.html' }
          });
          return undefined;
        }
      } else if (req.auth.kind === 'key') {
        const balance = await getBalance(req.auth.orgId);
        if (balance < cost) {
          res.set('X-Credits-Charged', '0');
          res.status(402).json({
            type: 'about:blank#INSUFFICIENT_CREDITS',
            title: 'Insufficient credits',
            status: 402,
            code: 'INSUFFICIENT_CREDITS',
            detail: `This request costs ${cost} credits; the org balance is ${balance}. Top up at POST /v2/me/topup or from /dashboard.`,
            links: { topup: '/v2/me/topup', dashboard: '/dashboard', billing: '/docs/billing.html' }
          });
          return undefined;
        }
      }
    } catch (err) {
      return next(err);
    }

    // Stamp the header at send time from the ACTUAL outcome (#238): errors
    // and 304s debit 0 in the ledger below, so the header must say 0 too —
    // sealing the would-be cost here made error responses advertise a
    // charge that never happened. writeHead is the last moment the status
    // is known while headers are still mutable.
    if (typeof res.writeHead === 'function' && typeof res.setHeader === 'function') {
      const originalWriteHead = res.writeHead.bind(res);
      res.writeHead = (...args) => {
        if (!res.headersSent) {
          const status = typeof args[0] === 'number' ? args[0] : res.statusCode;
          res.setHeader('X-Credits-Charged', String(status >= 400 || status === 304 ? 0 : cost));
        }
        return originalWriteHead(...args);
      };
    } else {
      // Test doubles without a real response lifecycle: stamp at middleware
      // time as before (downstream error outcomes are asserted via ledger).
      res.set('X-Credits-Charged', String(cost));
    }
    res.on('finish', () => {
      // No body, no charge: errors never debit, and a 304 conditional hit
      // returns no data, so it must cost 0 credits (R4 gate).
      if (res.statusCode >= 400 || res.statusCode === 304) return;
      const { cost: charged, endpoint } = req.charge;
      const requestId = req.get('idempotency-key') || null;

      if (req.auth.kind === 'anon') {
        addAnonSpend(req.auth.ipHash, today(), charged).catch((err) => {
          logger.error({ err: err.message, endpoint }, 'anon debit failed');
        });
        return;
      }
      if (req.auth.kind !== 'key') return;

      // deductCredits also writes the usage rollup row in the same
      // transaction (one DB round-trip instead of debit + separate insert).
      deductCredits({
        orgId: req.auth.orgId,
        keyId: req.auth.keyId,
        cost: charged,
        endpoint,
        requestId
      })
        .catch((err) => {
          logger.error({ err: err.message, endpoint, orgId: req.auth.orgId }, 'credit debit failed');
        });
    });

    return next();
  };
}

export default chargeCredits;
