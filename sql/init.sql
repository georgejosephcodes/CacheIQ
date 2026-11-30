-- sql/init.sql
-- Run automatically by the postgres container on first start.

-- Enable pgvector extension
CREATE EXTENSION IF NOT EXISTS vector;

-- ─────────────────────────────────────────────
-- Table 1: RAG knowledge base
-- Stores chunked documents for retrieval.
-- ─────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS documents (
  id          UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  namespace   TEXT        NOT NULL,
  content     TEXT        NOT NULL,
  embedding   VECTOR(384),
  source      TEXT,
  chunk_index INT         NOT NULL DEFAULT 0,
  metadata    JSONB       NOT NULL DEFAULT '{}',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- IVFFlat index for fast cosine similarity search on document chunks
CREATE INDEX IF NOT EXISTS documents_embedding_idx
  ON documents
  USING ivfflat (embedding vector_cosine_ops)
  WITH (lists = 100);

-- Speed up namespace-scoped queries
CREATE INDEX IF NOT EXISTS documents_namespace_idx
  ON documents (namespace);

-- ─────────────────────────────────────────────
-- Table 2: Semantic cache
-- Stores previously answered queries + their embeddings.
-- ─────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS cache_entries (
  id          UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  namespace   TEXT        NOT NULL,
  query_text  TEXT        NOT NULL,
  query_hash  TEXT        NOT NULL,
  embedding   VECTOR(384),
  response    TEXT        NOT NULL,
  model       TEXT,
  kb_version  INT         NOT NULL DEFAULT 1,
  tokens_used INT,
  hit_count   INT         NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at  TIMESTAMPTZ
);

-- IVFFlat index for fast cosine similarity search on cached queries
CREATE INDEX IF NOT EXISTS cache_entries_embedding_idx
  ON cache_entries
  USING ivfflat (embedding vector_cosine_ops)
  WITH (lists = 100);

-- Speed up namespace + hash lookups
CREATE INDEX IF NOT EXISTS cache_entries_namespace_hash_idx
  ON cache_entries (namespace, query_hash);
