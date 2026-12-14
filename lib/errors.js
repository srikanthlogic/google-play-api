'use strict';

/**
 * Custom error types for the application
 */

export class AppError extends Error {
  constructor(message, statusCode = 500) {
    super(message);
    this.statusCode = statusCode;
    this.status = `${statusCode}`.startsWith('4') ? 'fail' : 'error';
    this.isOperational = true;

    Error.captureStackTrace(this, this.constructor);
  }
}

export class NotFoundError extends AppError {
  constructor(message = 'Resource not found') {
    super(message, 404);
  }
}

export class BadRequestError extends AppError {
  constructor(message = 'Bad request') {
    super(message, 400);
  }
}

export class ValidationError extends AppError {
  constructor(message = 'Validation failed') {
    super(message, 400);
  }
}

export class RateLimitError extends AppError {
  constructor(message = 'Too many requests') {
    super(message, 429);
  }
}

export class UpstreamParseError extends AppError {
  constructor(message = 'The upstream response could not be parsed') {
    super(message, 502);
  }
}

export class UpstreamNetworkError extends AppError {
  constructor(message = 'The upstream service could not be reached') {
    super(message, 503);
  }
}

export class UpstreamTimeoutError extends AppError {
  constructor(message = 'The upstream service did not respond within the timeout budget') {
    super(message, 504);
  }
}

/**
 * Determine HTTP status code from error
 * @param {Error} err - Error object
 * @returns {number} HTTP status code
 */
export const getErrorStatusCode = (err) => {
  if (err instanceof AppError) {
    return err.statusCode;
  }

  // Express convention: middleware sets err.status (e.g. the 404 catchall)
  if (typeof err.status === 'number') {
    return err.status;
  }

  const mapped = err.code && PROBLEM_CODES[err.code];
  if (mapped) {
    return mapped.status;
  }

  if (err.name === 'UpstreamSchemaDriftError' || err.code === 'UPSTREAM_SCHEMA_DRIFT') {
    return 502;
  }

  // Handle specific error messages from google-play-scraper
  if (err.message?.includes('not found') || err.message?.includes('404')) {
    return 404;
  }

  if (['ENOTFOUND', 'ECONNRESET', 'ETIMEDOUT', 'ECONNREFUSED'].includes(err.code)) {
    return 503;
  }

  if (err.name?.toLowerCase().includes('parse') || err.message?.toLowerCase().includes('parse')) {
    return 502;
  }

  if (err.message?.toLowerCase().includes('rate limit') || err.message?.includes('429')) {
    return 429;
  }

  return 500;
};

const ERROR_TYPES = {
  400: 'https://api.google-play-api.dev/problems/bad-request',
  401: 'https://api.google-play-api.dev/problems/unauthorized',
  403: 'https://api.google-play-api.dev/problems/forbidden',
  404: 'https://api.google-play-api.dev/problems/not-found',
  422: 'https://api.google-play-api.dev/problems/unprocessable-entity',
  429: 'https://api.google-play-api.dev/problems/rate-limit',
  502: 'https://api.google-play-api.dev/problems/upstream-parse',
  503: 'https://api.google-play-api.dev/problems/upstream-unavailable',
  504: 'https://api.google-play-api.dev/problems/upstream-timeout',
  500: 'https://api.google-play-api.dev/problems/internal'
};

/**
 * Key lifecycle failures carry a stable problem code and status. Mapping them
 * here keeps `problemDetails()` (and any error surfaced through the Express
 * error middleware) aligned with the direct responses in the auth middleware.
 */
export const PROBLEM_CODES = Object.freeze({
  KEY_EXPIRED: Object.freeze({
    status: 401,
    type: 'about:blank#KEY_EXPIRED',
    title: 'API key expired'
  }),
  KEY_REVOKED: Object.freeze({
    status: 403,
    type: 'about:blank#KEY_REVOKED',
    title: 'API key revoked'
  }),
  IP_NOT_ALLOWED: Object.freeze({
    status: 403,
    type: 'about:blank#IP_NOT_ALLOWED',
    title: 'IP address not allowed'
  }),
  TOPUPS_NOT_CONFIGURED: Object.freeze({
    status: 503,
    type: 'about:blank#TOPUPS_NOT_CONFIGURED',
    title: 'Crypto top-ups are not enabled'
  })
});

export const problemDetails = (err, req, status = getErrorStatusCode(err)) => {
  const titles = {
    400: 'Bad Request',
    401: 'Unauthorized',
    403: 'Forbidden',
    404: 'Not Found',
    422: 'Unprocessable Entity',
    429: 'Too Many Requests',
    502: 'Bad Gateway',
    503: 'Service Unavailable',
    504: 'Gateway Timeout',
    500: 'Internal Server Error'
  };
  const mapped = err.code && PROBLEM_CODES[err.code];
  const resolvedStatus = mapped ? mapped.status : status;
  const response = {
    type: mapped ? mapped.type : (ERROR_TYPES[resolvedStatus] || ERROR_TYPES[500]),
    title: mapped ? mapped.title : (titles[resolvedStatus] || titles[500]),
    status: resolvedStatus,
    detail: resolvedStatus >= 500 && process.env.NODE_ENV !== 'development'
      ? 'The request could not be completed.'
      : err.message,
    code: err.code || `HTTP_${resolvedStatus}`,
    instance: req.originalUrl
  };
  if (req.id) {
    response.requestId = req.id;
  }
  if (resolvedStatus === 429) {
    response.retryAfter = Math.max(0, Math.ceil((req.rateLimit?.resetTime?.getTime?.() - Date.now()) / 1000) || 0);
  }
  if (resolvedStatus === 504) {
    response.retryAfter = parseInt(process.env.UPSTREAM_TIMEOUT_RETRY_AFTER || '5', 10);
  }
  return response;
};
