// src/services/llmClient.js
// LangChain ChatOpenAI wrapper.
// Phase 1: plainCall only.
// Phase 3: ragGroundedCall added when RAG layer is wired in.

import { ChatOpenAI } from '@langchain/openai';
import { HumanMessage, SystemMessage } from '@langchain/core/messages';

const llm = new ChatOpenAI({
  model: 'gpt-4o-mini',
  temperature: 0.2,
  apiKey: process.env.OPENAI_API_KEY,
  maxRetries: 2, // built-in retry (Phase 7 adds backoff)
});

/**
 * Direct LLM call — no RAG, no grounding.
 * Used as fallback when no documents are in the namespace.
 *
 * @param {Array<{role: string, content: string}>} messages
 * @returns {Promise<{content: string, tokensUsed: number}>}
 */
export async function plainCall(messages) {
  const langchainMessages = messages.map((m) =>
    m.role === 'system' ? new SystemMessage(m.content) : new HumanMessage(m.content)
  );

  const response = await llm.invoke(langchainMessages);

  return {
    content: response.content,
    tokensUsed: response.usage_metadata?.total_tokens ?? 0,
  };
}

/**
 * RAG-grounded LLM call.
 * Injects retrieved document chunks into the system prompt so the LLM
 * answers from YOUR knowledge base, not its training data.
 *
 * @param {string} userQuery  - The user's raw question
 * @param {Array<{content: string, source: string}>} chunks - Retrieved doc chunks
 * @returns {Promise<{content: string, tokensUsed: number}>}
 */
export async function ragGroundedCall(userQuery, chunks) {
  const context = chunks
    .map((c, i) => `[Source ${i + 1}: ${c.source ?? 'unknown'}]\n${c.content}`)
    .join('\n\n');

  const messages = [
    new SystemMessage(
      `You are a helpful assistant. Answer ONLY using the provided context below.\n` +
      `If the context does not contain the answer, say "I don't have that information."\n\n` +
      `Context:\n${context}`
    ),
    new HumanMessage(userQuery),
  ];

  const response = await llm.invoke(messages);

  return {
    content: response.content,
    tokensUsed: response.usage_metadata?.total_tokens ?? 0,
  };
}

