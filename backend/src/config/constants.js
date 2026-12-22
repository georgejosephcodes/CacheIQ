// src/config/constants.js
// Central place for all tunable values — change here, affects the whole app.

export const SIMILARITY_THRESHOLD = parseFloat(process.env.SIMILARITY_THRESHOLD || '0.85');
export const CACHE_TTL_SECONDS = parseInt(process.env.CACHE_TTL_SECONDS || '3600', 10);
export const TOP_K_CHUNKS = parseInt(process.env.TOP_K_CHUNKS || '3', 10);
export const CHUNK_SIZE_TOKENS = parseInt(process.env.CHUNK_SIZE_TOKENS || '500', 10);
export const CHUNK_OVERLAP_TOKENS = parseInt(process.env.CHUNK_OVERLAP_TOKENS || '50', 10);
export const DEFAULT_LLM_MODEL = process.env.GEMINI_MODEL || process.env.LLM_MODEL || 'gemini-3.5-flash-lite';

// Redis key prefixes
export const REDIS_CACHE_PREFIX = 'cacheiq:cache';       // exact-match cache
export const REDIS_METRICS_PREFIX = 'cacheiq:metrics';   // hit/miss counters
export const REDIS_LOCK_PREFIX = 'cacheiq:lock';         // stampede protection
export const REDIS_RATE_LIMIT_PREFIX = 'cacheiq:ratelimit'; // sliding window rate limit
export const REDIS_KB_VERSION_PREFIX = 'cacheiq:kb_version'; // namespace knowledge-base version

// Rate limiting
export const RATE_LIMIT_MAX_REQUESTS = parseInt(process.env.RATE_LIMIT_MAX_REQUESTS || '60', 10);
export const RATE_LIMIT_WINDOW_MS = 60_000;

// Cache headers
export const CACHE_HEADER = 'X-Cache';
export const CACHE_LAYER_HEADER = 'X-Cache-Layer';
export const SIMILARITY_HEADER = 'X-Similarity-Score';
export const RAG_CHUNKS_HEADER = 'X-RAG-Chunks-Used';
export const LATENCY_HEADER = 'X-Latency-Ms';

