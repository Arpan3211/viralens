-- Marginalia schema. SQLite, WAL, foreign keys on.
-- Every table that holds user content carries user_id directly, even where it
-- could be reached through a join: retrieval, deletion and the tenancy tests all
-- filter on it, and a query that forgets it is visible in review.

CREATE TABLE IF NOT EXISTS users (
  id             TEXT PRIMARY KEY,
  email          TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash  TEXT NOT NULL,
  created_at     TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  -- id is the sha256 of the cookie token; the token itself is never stored.
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at   TEXT NOT NULL,
  expires_at   TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  user_agent   TEXT
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS documents (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title        TEXT NOT NULL,
  -- Normalised filename. Two uploads with the same key are the same document.
  filename_key TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  deleted_at   TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_documents_filename
  ON documents(user_id, filename_key) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS document_versions (
  id             TEXT PRIMARY KEY,
  document_id    TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  version_no     INTEGER NOT NULL,
  filename       TEXT NOT NULL,
  mime           TEXT NOT NULL,
  byte_size      INTEGER NOT NULL,
  sha256         TEXT NOT NULL,
  storage_path   TEXT,
  page_count     INTEGER,
  status         TEXT NOT NULL DEFAULT 'queued',  -- queued|processing|ready|failed
  error          TEXT,
  injection_flags TEXT,                            -- json string[]
  chunk_count    INTEGER NOT NULL DEFAULT 0,
  created_at     TEXT NOT NULL,
  superseded_at  TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_versions_doc_no ON document_versions(document_id, version_no);
CREATE INDEX IF NOT EXISTS idx_versions_user ON document_versions(user_id, status);

CREATE TABLE IF NOT EXISTS document_pages (
  version_id TEXT NOT NULL REFERENCES document_versions(id) ON DELETE CASCADE,
  page_no    INTEGER NOT NULL,
  text       TEXT NOT NULL,
  PRIMARY KEY (version_id, page_no)
);

CREATE TABLE IF NOT EXISTS chunks (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  document_id    TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  version_id     TEXT NOT NULL REFERENCES document_versions(id) ON DELETE CASCADE,
  ordinal        INTEGER NOT NULL,
  page_from      INTEGER NOT NULL,
  page_to        INTEGER NOT NULL,
  section        TEXT,
  kind           TEXT NOT NULL,           -- text|table
  -- Verbatim document text. Quotes in answers are matched against this column,
  -- so it must never be embellished with headers or formatting.
  content        TEXT NOT NULL,
  -- What actually gets embedded: content plus a short breadcrumb.
  embed_input    TEXT NOT NULL,
  token_estimate INTEGER NOT NULL,
  flags          TEXT,                    -- json string[] (injection heuristics)
  created_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chunks_user ON chunks(user_id, version_id);
CREATE INDEX IF NOT EXISTS idx_chunks_version ON chunks(version_id, ordinal);

CREATE TABLE IF NOT EXISTS chunk_vectors (
  chunk_id TEXT PRIMARY KEY REFERENCES chunks(id) ON DELETE CASCADE,
  user_id  TEXT NOT NULL,
  dim      INTEGER NOT NULL,
  vector   BLOB NOT NULL,   -- Float32Array, L2-normalised, little endian
  model    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_vectors_user ON chunk_vectors(user_id);

-- Standalone (not external-content) so deletes are a single statement and the
-- user scope travels with the row. chunk_id/user_id are UNINDEXED: they are
-- filters applied after MATCH, not searchable text.
CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
  content,
  chunk_id UNINDEXED,
  user_id  UNINDEXED,
  tokenize = 'porter unicode61'
);

CREATE TABLE IF NOT EXISTS answers (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  question    TEXT NOT NULL,
  answer      TEXT NOT NULL,
  refused     INTEGER NOT NULL,
  citations   TEXT NOT NULL,   -- json
  retrieved   TEXT NOT NULL,   -- json
  support     REAL,
  latency_ms  INTEGER,
  provider    TEXT,
  model       TEXT,
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_answers_user ON answers(user_id, created_at);

-- Deliberately content-free: an audit trail that survives deletion without
-- keeping anything that was deleted.
CREATE TABLE IF NOT EXISTS audit_log (
  id         TEXT PRIMARY KEY,
  user_id    TEXT,
  action     TEXT NOT NULL,
  subject    TEXT,
  meta       TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_user ON audit_log(user_id, created_at);
