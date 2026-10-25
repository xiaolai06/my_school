-- Personal archive metadata only. Local paths never drive filesystem operations.
CREATE TABLE IF NOT EXISTS resource_folders (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  parent_id TEXT REFERENCES resource_folders(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_resource_folder_name ON resource_folders(owner_id,COALESCE(parent_id,''),lower(name));
CREATE INDEX IF NOT EXISTS idx_resource_folder_parent ON resource_folders(owner_id,parent_id);
CREATE TABLE IF NOT EXISTS resource_records (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('file','link','achievement')),
  folder_id TEXT REFERENCES resource_folders(id) ON DELETE RESTRICT,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  sort_date TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  dto TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_resource_records_list ON resource_records(owner_id,kind,sort_date DESC,id DESC);
CREATE INDEX IF NOT EXISTS idx_resource_records_folder ON resource_records(owner_id,folder_id);
CREATE TABLE IF NOT EXISTS resource_achievement_refs (
  achievement_id TEXT NOT NULL REFERENCES resource_records(id) ON DELETE CASCADE,
  resource_id TEXT NOT NULL REFERENCES resource_records(id) ON DELETE RESTRICT,
  PRIMARY KEY(achievement_id,resource_id)
);
-- Only explicitly selected display images are stored, privately, in the same DB.
CREATE TABLE IF NOT EXISTS resource_image_uploads (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  version INTEGER NOT NULL DEFAULT 1,
  state TEXT NOT NULL CHECK(state IN ('reserved','uploaded','ready','consumed')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  bytes BLOB,
  image_dto TEXT
);
CREATE INDEX IF NOT EXISTS idx_resource_image_owner ON resource_image_uploads(owner_id,expires_at);
CREATE TABLE IF NOT EXISTS resource_image_refs (
  entity_id TEXT NOT NULL REFERENCES resource_records(id) ON DELETE CASCADE,
  image_id TEXT NOT NULL REFERENCES resource_image_uploads(id) ON DELETE RESTRICT,
  PRIMARY KEY(entity_id,image_id)
);
CREATE TABLE IF NOT EXISTS resource_idempotency (
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  operation TEXT NOT NULL,
  key TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  response TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY(owner_id,operation,key)
);
