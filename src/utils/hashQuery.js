// src/utils/hashQuery.js
// Produces a stable SHA-256 hash from a query string.
// Used as the Redis key for exact-match cache lookups.
//
// Why normalize first?
//   "What is your refund policy?" and "what is your refund policy?"
//   are the same question — they should hit the same cache key.

import { createHash } from 'crypto';

/**
 * Normalize + hash a query string for exact-match Redis lookup.
 * @param {string} query
 * @returns {string} hex SHA-256 hash
 */
export function hashQuery(query) {
  const normalized = query.trim().toLowerCase().replace(/\s+/g, ' ');
  return createHash('sha256').update(normalized).digest('hex');
}

