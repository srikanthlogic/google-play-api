'use strict';

import { parse, Kind } from 'graphql';

/**
 * GraphQL cost accounting (security §7b.5).
 *
 * A flat per-query price is an amplification hole: aliases repeat the same
 * root field (`a: app(...), b: app(...), …`) and each alias is a separate
 * upstream fetch, while depth limiting — which counts nesting, not width —
 * never fires. So metering counts *expensive root-field occurrences* in the
 * AST (aliases and fragment spreads expanded) and charges per occurrence,
 * with a hard cap aligned to the REST batch limit.
 *
 * Only Query-root fields cost money: nested selections on a returned object
 * are fields of data already fetched (deep links), not new upstream calls.
 * `categories`/`collections` resolve locally in the scraper.
 */

export const EXPENSIVE_ROOT_FIELDS = new Set([
  'app', 'apps', 'search', 'list', 'similar', 'reviews', 'developer',
  'developerApps', 'suggest', 'dataSafety', 'permissions', 'availability'
]);

const DEFAULT_MAX_RESOURCES = 20;

export const maxGraphqlResources = () => {
  const parsed = parseInt(process.env.GRAPHQL_MAX_RESOURCES || '', 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : DEFAULT_MAX_RESOURCES;
};

function countSelections(selections, fragments, seen) {
  let count = 0;
  for (const selection of selections) {
    switch (selection.kind) {
    case Kind.FIELD:
      if (EXPENSIVE_ROOT_FIELDS.has(selection.name.value)) count += 1;
      break;
    case Kind.INLINE_FRAGMENT:
      count += countSelections(selection.selectionSet.selections, fragments, seen);
      break;
    case Kind.FRAGMENT_SPREAD: {
      const definition = fragments.get(selection.name.value);
      // Count once per spread site: the same fragment spread twice really
      // does resolve twice. `seen` only guards cycles within one path.
      if (definition && !seen.has(definition)) {
        seen.add(definition);
        count += countSelections(definition.selectionSet.selections, fragments, seen);
        seen.delete(definition);
      }
      break;
    }
    default:
      break;
    }
  }
  return count;
}

/**
 * Count expensive root-field occurrences in a GraphQL document.
 * @param {string} source - GraphQL document text
 * @returns {number|null} count, or null when the document does not parse
 *   (the executor will reject it; metering falls back to the flat floor)
 */
export const countExpensiveRootFields = (source) => {
  if (typeof source !== 'string' || source.trim() === '') return null;
  let document;
  try {
    document = parse(source);
  } catch {
    return null;
  }
  const fragments = new Map();
  for (const definition of document.definitions) {
    if (definition.kind === Kind.FRAGMENT_DEFINITION) {
      fragments.set(definition.name.value, definition);
    }
  }
  let total = 0;
  for (const definition of document.definitions) {
    if (definition.kind === Kind.OPERATION_DEFINITION && definition.selectionSet) {
      total += countSelections(definition.selectionSet.selections, fragments, new Set());
    }
  }
  return total;
};

/**
 * Credit cost for one GraphQL request: the flat floor (2) or one credit per
 * expensive root field, whichever is larger.
 */
export const graphqlCost = (source) => {
  const count = countExpensiveRootFields(source);
  return count === null ? 2 : Math.max(2, count);
};

export default graphqlCost;
