-- Additive P1 migration: no reset, no destructive alteration of existing accounts.
CREATE TABLE IF NOT EXISTS schema_migrations(version TEXT PRIMARY KEY, applied_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS robot_grants (
 id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 device_session_id TEXT NOT NULL, epoch TEXT NOT NULL, dto TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_robot_grants_user ON robot_grants(user_id, device_session_id);
CREATE TABLE IF NOT EXISTS robot_commands (
 id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 auth_session_id TEXT NOT NULL, idem_key TEXT NOT NULL, digest TEXT NOT NULL,
 dispatch TEXT NOT NULL, dto TEXT NOT NULL, UNIQUE(user_id, idem_key)
);
CREATE TABLE IF NOT EXISTS robot_media (
 id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 command_id TEXT NOT NULL UNIQUE, dto TEXT NOT NULL, bytes BLOB NOT NULL
);
CREATE TABLE IF NOT EXISTS robot_inbox(id TEXT PRIMARY KEY, digest TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS robot_events (
 seq INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 dto TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_robot_events_user ON robot_events(user_id, seq);
CREATE TABLE IF NOT EXISTS robot_presentations (
 id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 dto TEXT NOT NULL
);
