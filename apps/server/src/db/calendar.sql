CREATE TABLE IF NOT EXISTS calendar_events (
  id TEXT PRIMARY KEY, owner_user_id TEXT NOT NULL REFERENCES users(id),
  version INTEGER NOT NULL CHECK(version>=1), created_at TEXT NOT NULL,
  dto TEXT NOT NULL CHECK(json_valid(dto))
);
CREATE INDEX IF NOT EXISTS calendar_events_owner ON calendar_events(owner_user_id,created_at,id);
CREATE TABLE IF NOT EXISTS calendar_idempotency (
  user_id TEXT NOT NULL REFERENCES users(id), operation TEXT NOT NULL, target TEXT NOT NULL,
  key TEXT NOT NULL, digest TEXT NOT NULL, response TEXT NOT NULL CHECK(json_valid(response)), created_at TEXT NOT NULL,
  PRIMARY KEY(user_id,operation,target,key)
);
