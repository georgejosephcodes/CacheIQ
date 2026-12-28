// src/middleware/requireAuth.js
// Clerk session verification middleware (mirrors Loopless's @clerk/express pattern).
// Accepts Bearer tokens (and Clerk session cookies when present) and sets req.userId.
// Fails closed with 401 when no valid Clerk session exists.

import { clerkMiddleware, getAuth } from '@clerk/express';

const isProd = process.env.NODE_ENV === 'production';
const clientOrigins = (process.env.CLIENT_ORIGINS ?? '')
  .split(',')
  .map((s) => s.trim().replace(/\/+$/, ''))
  .filter(Boolean);

// In production, restrict tokens to configured site origins when CLIENT_ORIGINS is set.
const tokenRules = isProd && clientOrigins.length > 0 ? { authorizedParties: clientOrigins } : {};

export function createRequireAuth({
  clerkAuth = clerkMiddleware(tokenRules),
  readAuth = getAuth,
} = {}) {
  return (req, res, next) => {
    clerkAuth(req, res, (err) => {
      if (err) {
        return res.status(401).json({ error: 'Authentication required.' });
      }
      const { userId } = readAuth(req) ?? {};
      if (!userId) {
        return res.status(401).json({ error: 'Authentication required.' });
      }
      req.userId = userId;
      return next();
    });
  };
}

export const requireAuth = createRequireAuth();
