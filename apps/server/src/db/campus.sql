CREATE TABLE IF NOT EXISTS campus_records (
 id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 kind TEXT NOT NULL, version INTEGER NOT NULL, dto TEXT NOT NULL,
 UNIQUE(owner_id,kind,id)
);
CREATE INDEX IF NOT EXISTS campus_records_owner ON campus_records(owner_id,kind);
CREATE TABLE IF NOT EXISTS campus_requests (
 owner_id TEXT NOT NULL, request_key TEXT NOT NULL, digest TEXT NOT NULL, dto TEXT NOT NULL,
 PRIMARY KEY(owner_id,request_key)
);
CREATE TABLE IF NOT EXISTS campus_deliveries (
 reminder_id TEXT NOT NULL, owner_id TEXT NOT NULL, occurrence INTEGER NOT NULL,
 scheduled_at TEXT NOT NULL, dto TEXT NOT NULL, PRIMARY KEY(reminder_id,occurrence)
);
