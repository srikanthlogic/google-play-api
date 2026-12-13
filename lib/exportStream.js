'use strict';

/**
 * B3: Streaming reviews export. Wraps the scraper's reviewsIterator in a
 * Readable that emits NDJSON (one review per line) or RFC 4180 CSV rows,
 * bounded by a hard cap so a runaway app can't hold the connection (or the
 * upstream) open forever. The route pipes this straight to the response —
 * no intermediate array of every review in memory.
 *
 * Built on Readable.from(asyncGenerator) — the documented Node streaming
 * API. Generator rejection surfaces as a stream 'error' event, which
 * destroys the response mid-flight (status headers are already sent).
 */

import { Readable } from 'node:stream';

export const EXPORT_MAX_REVIEWS = 10_000;

const CSV_FIELDS = [
  'id', 'userName', 'date', 'score', 'scoreText', 'title', 'text',
  'url', 'thumbsUp', 'version', 'replyDate', 'replyText'
];

const csvCell = (value) => {
  if (value === null || value === undefined) return '';
  const s = String(value);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** One row WITHOUT its trailing newline — the stream adds separators. */
export const renderRow = (format, review) => {
  if (format === 'csv') {
    return CSV_FIELDS.map((f) => csvCell(review[f])).join(',');
  }
  return JSON.stringify(review);
};

/** Strip reviewer identity fields unless the caller explicitly opted in. */
const scrubIdentity = (review) => {
  const { userName: _userName, userImage: _userImage, ...rest } = review;
  return rest;
};

/**
 * @param {AsyncGenerator} iterator - yields review objects
 * @param {'ndjson'|'csv'} format
 * @param {{max?: number, includeIdentity?: boolean}} [opts] - cap override
 *   (tests) and identity inclusion (default false: paged-review parity,
 *   identity fields only with explicit ?userdata=true on the route).
 * @returns {Readable}
 */
export const buildExportStream = (iterator, format, { max = EXPORT_MAX_REVIEWS, includeIdentity = false } = {}) =>
  Readable.from((async function * generate () {
    let count = 0;
    let headerSent = false;
    while (count < max) {
      const { value: rawValue, done } = await iterator.next();
      if (done) return;
      const value = includeIdentity ? rawValue : scrubIdentity(rawValue);
      // CSV header is lazy: an empty upstream must produce an empty body.
      let chunk = '';
      if (!headerSent) {
        headerSent = true;
        if (format === 'csv') chunk += CSV_FIELDS.join(',') + '\n';
      }
      chunk += renderRow(format, value) + '\n';
      count++;
      yield chunk;
    }
  })());
