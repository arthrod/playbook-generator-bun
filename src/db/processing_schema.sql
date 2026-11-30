-- Playbook Processing Pipeline SQLite Schema
-- Coexists with playbooks_v2 in playbook.sqlite (no ALTER TABLE).
-- Connections MUST execute:
--   PRAGMA foreign_keys = ON;
--   PRAGMA journal_mode = WAL;

CREATE TABLE IF NOT EXISTS processing_playbooks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  is_universal INTEGER NOT NULL DEFAULT 0 CHECK(is_universal IN (0, 1)),
  version INTEGER NOT NULL DEFAULT 1,
  json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS reviews (
  id TEXT PRIMARY KEY,
  file_name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('docx', 'pdf')),
  playbook_id TEXT,
  selection_mode TEXT NOT NULL CHECK(selection_mode IN ('manual', 'auto')),
  status TEXT NOT NULL CHECK(status IN ('queued', 'running', 'done', 'failed')),
  outcome TEXT CHECK(outcome IS NULL OR outcome IN ('redlined', 'skipped_non_agreement', 'rejected_not_legal', 'failed')),
  classification_json TEXT,
  prior_draft_json TEXT,
  general_comment TEXT,
  warnings_json TEXT NOT NULL DEFAULT '[]',
  applied_ops_json TEXT NOT NULL DEFAULT '[]',
  skipped_ops_json TEXT NOT NULL DEFAULT '[]',
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  review_id TEXT NOT NULL REFERENCES reviews(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK(status IN ('queued', 'running', 'done', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  lease_until INTEGER,
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS review_owners (
  review_id TEXT PRIMARY KEY REFERENCES reviews(id) ON DELETE CASCADE,
  owner_hash TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS blobs (
  review_id TEXT NOT NULL REFERENCES reviews(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK(role IN ('input', 'output')),
  bytes BLOB NOT NULL,
  PRIMARY KEY (review_id, role)
);

CREATE INDEX IF NOT EXISTS idx_jobs_status_lease ON jobs(status, lease_until);
CREATE INDEX IF NOT EXISTS idx_jobs_review_id ON jobs(review_id);
CREATE INDEX IF NOT EXISTS idx_reviews_created_at ON reviews(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_reviews_status ON reviews(status);
CREATE INDEX IF NOT EXISTS idx_review_owners_hash ON review_owners(owner_hash);
CREATE INDEX IF NOT EXISTS idx_processing_playbooks_universal ON processing_playbooks(is_universal);
