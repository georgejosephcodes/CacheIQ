// src/middleware/requestValidator.js
// Zod schemas and Express validation middleware.
// Rejects malformed requests with HTTP 422 before hitting Redis, pgvector, or OpenAI.

import { z } from 'zod';
import { DEFAULT_LLM_MODEL } from '../config/constants.js';

const namespaceField = z
  .string()
  .trim()
  .min(1, 'namespace cannot be empty')
  .max(64, 'namespace must be <= 64 characters')
  .regex(/^[a-zA-Z0-9_-]+$/, 'namespace may only contain letters, numbers, underscores, and hyphens')
  .default('default');

const MAX_MESSAGE_CHARS = 8000;
const ALLOWED_MODELS = new Set([
  DEFAULT_LLM_MODEL,
  'gemini-3.5-flash-lite',
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
  'gemini-2.0-flash',
]);

const modelField = z
  .string()
  .trim()
  .min(1)
  .default(DEFAULT_LLM_MODEL)
  .refine((m) => ALLOWED_MODELS.has(m), 'unsupported model');

export const chatSchema = z.object({
  messages: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        content: z
          .string()
          .trim()
          .min(1, 'message content cannot be empty')
          .max(MAX_MESSAGE_CHARS, `message content must be <= ${MAX_MESSAGE_CHARS} characters`),
      })
    )
    .min(1, 'messages must contain at least one message'),
  namespace: namespaceField,
  model: modelField,
  documentIds: z
    .array(z.string().trim().min(1).max(128))
    .max(50, 'select at most 50 documents')
    .optional()
    .transform((ids) => (ids && ids.length > 0 ? [...new Set(ids)].sort() : undefined)),
});

export const documentSchema = z.object({
  namespace: namespaceField,
  source: z.string().trim().min(1).max(255).default('untitled'),
  content: z.string().trim().min(1, 'document content cannot be empty'),
  contentType: z.enum(['text/plain', 'text/markdown', 'application/pdf']).default('text/plain'),
  metadata: z.record(z.unknown()).default({}),
});

export const batchImportSchema = z.object({
  namespace: namespaceField,
  model: z.string().trim().min(1).default(DEFAULT_LLM_MODEL),
  pairs: z
    .array(
      z.object({
        query: z.string().trim().min(1),
        response: z.string().trim().min(1),
      })
    )
    .min(1, 'pairs must contain at least one Q&A pair')
    .max(5000, 'pairs limit is 5000 per request'),
});

export const invalidateSchema = z.object({
  namespace: namespaceField,
});

/**
 * Express middleware factory for validating `req.body` against a Zod schema.
 *
 * @param {z.ZodSchema} schema
 */
export function validate(schema) {
  return (req, res, next) => {
    const result = schema.safeParse(req.body);
    if (!result.success) {
      return res.status(422).json({
        error: 'Validation failed.',
        details: result.error.flatten(),
      });
    }

    req.body = result.data;
    return next();
  };
}

