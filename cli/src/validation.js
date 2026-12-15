'use strict';

import { UsageError } from './errors.js';

const COUNTRY = /^[A-Za-z]{2}$/;
const LANG = /^[A-Za-z]{2}(?:-[A-Za-z]{2,4})?$/;
const CURSOR = /^[A-Za-z0-9_-]+$/;
const FIELD = /^[A-Za-z0-9_]+$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}(?:[T ].*)?$/;

export function positional(args, index, name, usage) {
  const value = args[index];
  if (typeof value !== 'string' || !value.trim()) {
    throw new UsageError(`Missing ${name}. Usage: ${usage}`);
  }
  return value.trim();
}

export function noExtra(args, count, command) {
  if (args.length > count) {
    throw new UsageError(`Unexpected argument '${args[count]}' for ${command}. Run \`playpulse help ${command}\`.`);
  }
}

export function integer(value, flag, { min, max }) {
  const text = String(value).trim();
  if (!/^-?\d+$/.test(text)) {
    throw new UsageError(`${flag} must be an integer.`);
  }
  const number = Number(text);
  if (number < min || number > max) {
    throw new UsageError(`${flag} must be between ${min} and ${max}.`);
  }
  return number;
}

export function oneOf(value, allowed, flag) {
  if (!allowed.includes(value)) {
    throw new UsageError(`${flag} must be one of: ${allowed.join(', ')}.`);
  }
  return value;
}

export function country(value) {
  if (value === undefined) return undefined;
  const text = String(value).trim();
  if (!COUNTRY.test(text)) {
    throw new UsageError('--country must be an ISO 3166-1 alpha-2 code.');
  }
  return text.toUpperCase();
}

export function lang(value) {
  if (value === undefined) return undefined;
  const text = String(value).trim();
  if (!LANG.test(text)) {
    throw new UsageError('--lang must be a BCP-47 language tag such as en or pt-BR.');
  }
  const [base, ...rest] = text.split('-');
  return [base.toLowerCase(), ...rest].join('-');
}

export function cursor(value) {
  if (value === undefined) return undefined;
  if (!CURSOR.test(value)) {
    throw new UsageError('--cursor must be a nextToken value.');
  }
  return value;
}

export function paginationToken(value) {
  if (value === undefined) return undefined;
  if (!String(value).trim()) throw new UsageError('--pagination-token must not be empty.');
  return String(value).trim();
}

export function fields(value) {
  if (value === undefined) return undefined;
  const names = String(value).split(',').map((name) => name.trim()).filter(Boolean);
  if (names.length === 0) {
    throw new UsageError('--fields must be a comma-separated list of field names.');
  }
  for (const name of names) {
    if (!FIELD.test(name)) {
      throw new UsageError(`Invalid field name '${name}' in --fields.`);
    }
  }
  return [...new Set(names)].join(',');
}

export function countries(value, max = 30) {
  if (value === undefined) return undefined;
  const codes = String(value).split(',').map((code) => code.trim()).filter(Boolean);
  if (codes.length === 0) {
    throw new UsageError('--countries must contain at least one ISO 3166-1 alpha-2 code.');
  }
  const invalid = codes.filter((code) => !COUNTRY.test(code));
  if (invalid.length > 0) {
    throw new UsageError(`Invalid country code(s) in --countries: ${invalid.join(', ')}.`);
  }
  if (codes.length > max) {
    throw new UsageError(`--countries supports at most ${max} codes.`);
  }
  return codes.map((code) => code.toUpperCase()).join(',');
}

export function isoDate(value, flag) {
  const text = String(value ?? '').trim();
  if (!ISO_DATE.test(text) || Number.isNaN(Date.parse(text))) {
    throw new UsageError(`${flag} must be an ISO date such as 2026-12-15.`);
  }
  return text;
}

/** `YYYY-MM-DD` only: usage dates are calendar days, not timestamps. */
export function calendarDate(value, flag) {
  const text = String(value ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || Number.isNaN(Date.parse(`${text}T00:00:00.000Z`))) {
    throw new UsageError(`${flag} must be a calendar date such as 2026-12-15.`);
  }
  return text;
}

const KEY_PREFIX = /^[a-z2-7]{10}$/;

export function keyPrefix(value) {
  const text = String(value ?? '').trim();
  if (!KEY_PREFIX.test(text)) {
    throw new UsageError('prefix must be the 10-character key prefix shown by `playpulse me keys list`.');
  }
  return text;
}

export function nonEmpty(value, flag) {
  const text = String(value ?? '').trim();
  if (!text) throw new UsageError(`${flag} must not be empty.`);
  return text;
}

export function appId(value) {
  return nonEmpty(value, 'appId');
}

export function devId(value) {
  return nonEmpty(value, 'devId');
}

/** Map the boolean flags shared by history/changes onto the API query. */
export function seedQuery(values) {
  return values['no-seed'] ? 'false' : undefined;
}
