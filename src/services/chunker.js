// src/services/chunker.js
// Splits raw document text into overlapping token-sized chunks for RAG ingestion.
// Uses LangChain's RecursiveCharacterTextSplitter with a lightweight ~4 chars/token
// length estimator so CHUNK_SIZE_TOKENS (500) and CHUNK_OVERLAP_TOKENS (50) apply cleanly
// without pulling in a heavy tokenizer dependency.

import { RecursiveCharacterTextSplitter } from '@langchain/textsplitters';
import { CHUNK_SIZE_TOKENS, CHUNK_OVERLAP_TOKENS } from '../config/constants.js';

const approxTokenLength = (text) => Math.ceil(text.length / 4);

/**
 * Split document text into overlapping chunks.
 *
 * @param {string} text - Raw document text (plain text, markdown, or extracted PDF text)
 * @param {object} [options]
 * @param {number} [options.chunkSize=CHUNK_SIZE_TOKENS] - Target chunk size in tokens
 * @param {number} [options.chunkOverlap=CHUNK_OVERLAP_TOKENS] - Overlap between adjacent chunks in tokens
 * @returns {Promise<Array<{content: string, chunkIndex: number}>>}
 */
export async function chunkText(
  text,
  { chunkSize = CHUNK_SIZE_TOKENS, chunkOverlap = CHUNK_OVERLAP_TOKENS } = {}
) {
  const cleaned = String(text ?? '').trim();
  if (!cleaned) {
    return [];
  }

  const splitter = new RecursiveCharacterTextSplitter({
    chunkSize,
    chunkOverlap,
    lengthFunction: approxTokenLength,
    separators: ['\n\n', '\n', '. ', ' ', ''],
  });

  const chunks = await splitter.splitText(cleaned);

  return chunks
    .map((content) => content.trim())
    .filter(Boolean)
    .map((content, chunkIndex) => ({
      content,
      chunkIndex,
    }));
}

