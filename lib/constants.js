'use strict';

/**
 * Application constants
 */

// Pagination defaults
export const DEFAULT_PAGE_SIZE = 60;
export const MAX_PAGE_SIZE = 100;
export const DEFAULT_START = 0;
export const MAX_START = 500;

// @mradex77/google-play-scraper caps list() at 200 results and has no start offset
export const MAX_LIST_RESULTS = 200;

// Batch app-details (POST /apps/batch) — scraper bound, plus a cost guard
export const MAX_BATCH_APPS = 20;
export const MAX_BATCH_CONCURRENCY = 20;

// Availability endpoint: one upstream request per country — cap the fan-out
export const MAX_AVAILABILITY_COUNTRIES = 30;

// Reviews defaults
export const DEFAULT_REVIEWS_COUNT = 100;
export const MAX_REVIEWS_COUNT = 500;

// Sort values for reviews
export const SORT_HELPFUL = 1;
export const SORT_NEWEST = 2;
export const SORT_RATED = 3;

// Reviews server-side filters (scraper 1.4 #139): star-score filter and
// storefront device filter. `device` values are the scraper's own enum.
export const REVIEW_SCORES = Object.freeze([1, 2, 3, 4, 5]);
export const REVIEW_DEVICES = Object.freeze(['mobile', 'tablet', 'watch', 'chromebook', 'tv']);

// Search price filter (scraper search/searchIterator `price` option, #280):
// the scraper's own enum values, passed through verbatim.
export const SEARCH_PRICES = Object.freeze(['all', 'free', 'paid']);

// Permission category-name mapping — restores the string group name that
// facundoolano/google-play-scraper returned natively (e.g. "Device & app
// history"), which @mradex77/google-play-scraper returns as a numeric index.
export const PERMISSION_TYPE_NAMES = Object.freeze({
  0: 'Device & app history',
  1: 'Other'
});

// ─── Country / Language defaults (single source of truth) ───────────────────
// Resolution order: env var → constant. The scraper itself defaults to
// country="us", lang="en" when neither is provided, but we always pass
// explicit values so behaviour is deterministic and documented.
export const DEFAULT_COUNTRY = (process.env.COUNTRY_OF_QUERY || 'US').toUpperCase();
export const DEFAULT_LANG = (process.env.LANG_OF_QUERY || 'en').toLowerCase();

// ISO 3166-1 alpha-2 pattern (2 uppercase letters)
export const COUNTRY_CODE_RE = /^[A-Z]{2}$/;

// BCP-47-ish language tag: 2-letter base, optional region subtag
export const LANG_CODE_RE = /^[a-z]{2}(-[A-Za-z]{2,4})?$/;
