-- Additive journal migration. Private content and image bytes stay in the existing business DB.
CREATE TABLE IF NOT EXISTS journal_entries (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('diary', 'note')),
  journal_date TEXT NOT NULL,
  local_time TEXT,
  version INTEGER NOT NULL CHECK(version > 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT,
  dto TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_journal_owner_date ON journal_entries(owner_id, deleted_at, journal_date DESC, local_time DESC, id DESC);
CREATE TABLE IF NOT EXISTS journal_versions (
  id TEXT PRIMARY KEY,
  journal_id TEXT NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
  version INTEGER NOT NULL CHECK(version > 0),
  dto TEXT NOT NULL,
  UNIQUE(journal_id, version)
);
CREATE TABLE IF NOT EXISTS journal_uploads (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  version INTEGER NOT NULL DEFAULT 1,
  state TEXT NOT NULL CHECK(state IN ('reserved','uploaded','ready','consumed')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL CHECK(size_bytes BETWEEN 1 AND 8388608),
  sha256 TEXT NOT NULL,
  bytes BLOB,
  media_dto TEXT
);
CREATE INDEX IF NOT EXISTS idx_journal_upload_owner ON journal_uploads(owner_id, expires_at);
-- References include version history: removing an image from the current entry doesn't break older versions.
CREATE TABLE IF NOT EXISTS journal_media_refs (
  journal_id TEXT NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  media_id TEXT NOT NULL REFERENCES journal_uploads(id) ON DELETE RESTRICT,
  PRIMARY KEY(journal_id, version, media_id)
);
CREATE INDEX IF NOT EXISTS idx_journal_media_ref ON journal_media_refs(media_id);
CREATE TABLE IF NOT EXISTS journal_preferences (
  owner_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  version INTEGER NOT NULL DEFAULT 1,
  favorite_tags TEXT NOT NULL DEFAULT '[]'
);
CREATE TABLE IF NOT EXISTS journal_idempotency (
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  operation TEXT NOT NULL,
  key TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  response TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY(owner_id, operation, key)
);
INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES ('journal-p2-1', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
