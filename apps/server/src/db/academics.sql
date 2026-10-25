-- Additive migration: the existing account/session tables are never recreated or cleared.
CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS academic_records (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK(kind IN ('term','course','rule','exception','project','task','organization','invitation','contact')),
  owner_user_id TEXT NOT NULL REFERENCES users(id),
  parent_id TEXT REFERENCES academic_records(id),
  project_id TEXT REFERENCES academic_records(id),
  course_id TEXT REFERENCES academic_records(id),
  organization_id TEXT REFERENCES academic_records(id),
  target_user_id TEXT REFERENCES users(id),
  version INTEGER NOT NULL CHECK(version >= 1),
  created_at TEXT NOT NULL,
  deleted_at TEXT,
  dto TEXT NOT NULL CHECK(json_valid(dto))
);
CREATE INDEX IF NOT EXISTS academic_records_owner ON academic_records(kind,owner_user_id,deleted_at,created_at,id);
CREATE INDEX IF NOT EXISTS academic_records_parent ON academic_records(parent_id,kind,deleted_at);
CREATE INDEX IF NOT EXISTS academic_records_project ON academic_records(project_id,kind,deleted_at);
CREATE INDEX IF NOT EXISTS academic_records_course ON academic_records(course_id,kind,deleted_at);
CREATE TABLE IF NOT EXISTS academic_project_members (
  project_id TEXT NOT NULL REFERENCES academic_records(id), user_id TEXT NOT NULL REFERENCES users(id),
  PRIMARY KEY(project_id,user_id)
);
CREATE TABLE IF NOT EXISTS academic_memberships (
  organization_id TEXT NOT NULL REFERENCES academic_records(id), user_id TEXT NOT NULL REFERENCES users(id),
  dto TEXT NOT NULL CHECK(json_valid(dto)), PRIMARY KEY(organization_id,user_id)
);
CREATE TABLE IF NOT EXISTS academic_idempotency (
  user_id TEXT NOT NULL REFERENCES users(id), operation TEXT NOT NULL, target TEXT NOT NULL, key TEXT NOT NULL,
  digest TEXT NOT NULL, response TEXT NOT NULL, created_at TEXT NOT NULL,
  PRIMARY KEY(user_id,operation,target,key)
);
-- Personal one-shot reminders reference the SAME Task. No file bytes or duplicate task store.
CREATE TABLE IF NOT EXISTS task_reminders (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES academic_records(id),
  owner_user_id TEXT NOT NULL REFERENCES users(id),
  due_anchor TEXT,
  version INTEGER NOT NULL CHECK(version >= 1),
  dto TEXT NOT NULL CHECK(json_valid(dto)),
  UNIQUE(task_id,owner_user_id)
);
CREATE INDEX IF NOT EXISTS task_reminders_owner ON task_reminders(owner_user_id);
CREATE TABLE IF NOT EXISTS task_reminder_requests (
  owner_user_id TEXT NOT NULL REFERENCES users(id),
  operation TEXT NOT NULL, task_id TEXT NOT NULL, key TEXT NOT NULL,
  digest TEXT NOT NULL, response TEXT NOT NULL CHECK(json_valid(response)),
  PRIMARY KEY(owner_user_id,operation,task_id,key)
);
CREATE TABLE IF NOT EXISTS academic_outbox (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL REFERENCES users(id),
  event TEXT NOT NULL CHECK(json_valid(event)), created_at TEXT NOT NULL
);
