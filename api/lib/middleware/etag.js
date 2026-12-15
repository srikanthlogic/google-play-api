'use strict';

import { createHash } from 'node:crypto';

/**
 * F3: strong body-hash ETags for conditional requests.
 *
 * Wraps `res.send` so that successful GET/HEAD responses sent through the
 * shared router carry a strong SHA-256 ETag of the exact serialized body
 * bytes. Express's own `send` then compares `req.fresh` (If-None-Match /
 * If-Modified-Since) and turns a fresh request into a 304 with no body.
 *
 * Our only job is to emit the deterministic validator. We deliberately do
 * not parse If-None-Match or hand-send 304: setting the header before
 * Express's original `send` suppresses its built-in weak tag, and Express
 * then performs conditional handling (304, empty body, and removal of
 * Content-Type / Content-Length / Transfer-Encoding) while retaining the
 * ETag and any cache metadata already stamped by C1.
 */
export function etagMiddleware(req, res, next) {
  const originalSend = res.send.bind(res);

  res.send = function (body) {
    const isRead = req.method === 'GET' || req.method === 'HEAD';
    const status = res.statusCode;
    const isFreshable = status >= 200 && status < 300 && status !== 204 && status !== 205;
    const isHashable = typeof body === 'string' || Buffer.isBuffer(body);

    if (isRead && isFreshable && isHashable && !res.getHeader('ETag')) {
      // Hash the exact bytes passed to send — not the route object, URL or
      // cache key — so identical bodies always receive identical validators
      // regardless of JSON stringify settings or upstream object shape.
      const digest = createHash('sha256')
        .update(typeof body === 'string' ? Buffer.from(body, 'utf8') : body)
        .digest('hex');
      res.setHeader('ETag', `"${digest}"`);
    }

    return originalSend(body);
  };

  next();
}

export default etagMiddleware;
