-- Additive organization features in the same account/business SQLite connection.
CREATE INDEX IF NOT EXISTS academic_records_organization ON academic_records(organization_id,kind,deleted_at);
CREATE INDEX IF NOT EXISTS academic_memberships_user ON academic_memberships(user_id,organization_id);
CREATE UNIQUE INDEX IF NOT EXISTS academic_memberships_one_owner ON academic_memberships(organization_id)
  WHERE json_extract(dto,'$.state')='active' AND json_extract(dto,'$.role')='owner';
CREATE TABLE IF NOT EXISTS organization_activities (
  id TEXT PRIMARY KEY, organization_id TEXT NOT NULL REFERENCES academic_records(id), version INTEGER NOT NULL CHECK(version>=1),
  created_at TEXT NOT NULL, deleted_at TEXT, dto TEXT NOT NULL CHECK(json_valid(dto))
);
CREATE INDEX IF NOT EXISTS organization_activities_org ON organization_activities(organization_id,deleted_at,created_at,id);
CREATE TABLE IF NOT EXISTS organization_registrations (
  id TEXT PRIMARY KEY, activity_id TEXT NOT NULL REFERENCES organization_activities(id), user_id TEXT NOT NULL REFERENCES users(id),
  version INTEGER NOT NULL CHECK(version>=1), dto TEXT NOT NULL CHECK(json_valid(dto)), UNIQUE(activity_id,user_id)
);
CREATE INDEX IF NOT EXISTS organization_registrations_capacity ON organization_registrations(activity_id,json_extract(dto,'$.state'));
CREATE TABLE IF NOT EXISTS organization_announcements (
  id TEXT PRIMARY KEY, organization_id TEXT NOT NULL REFERENCES academic_records(id), version INTEGER NOT NULL CHECK(version>=1),
  created_at TEXT NOT NULL, deleted_at TEXT, dto TEXT NOT NULL CHECK(json_valid(dto))
);
CREATE INDEX IF NOT EXISTS organization_announcements_org ON organization_announcements(organization_id,deleted_at,created_at,id);
CREATE TABLE IF NOT EXISTS organization_reminders (
  id TEXT PRIMARY KEY, owner_user_id TEXT NOT NULL REFERENCES users(id), organization_id TEXT NOT NULL REFERENCES academic_records(id),
  source_anchor TEXT NOT NULL, version INTEGER NOT NULL CHECK(version>=1), dto TEXT NOT NULL CHECK(json_valid(dto))
);
CREATE INDEX IF NOT EXISTS organization_reminders_owner ON organization_reminders(owner_user_id,organization_id);
-- Private brand/media assets and consent-based joining. No second business database.
CREATE TABLE IF NOT EXISTS organization_image_uploads (
  id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id), organization_id TEXT REFERENCES academic_records(id),
  purpose TEXT NOT NULL CHECK(purpose IN ('logo','cover','gallery','activity')), version INTEGER NOT NULL DEFAULT 1,
  state TEXT NOT NULL CHECK(state IN ('reserved','uploaded','ready','consumed')), created_at TEXT NOT NULL, updated_at TEXT NOT NULL, expires_at TEXT NOT NULL,
  filename TEXT NOT NULL, mime_type TEXT NOT NULL, size_bytes INTEGER NOT NULL CHECK(size_bytes>0), sha256 TEXT NOT NULL,
  bytes BLOB, image_dto TEXT CHECK(image_dto IS NULL OR json_valid(image_dto))
);
CREATE INDEX IF NOT EXISTS organization_images_owner ON organization_image_uploads(owner_id,expires_at);
CREATE TABLE IF NOT EXISTS organization_image_refs (
  organization_id TEXT NOT NULL REFERENCES academic_records(id), entity_kind TEXT NOT NULL CHECK(entity_kind IN ('organization','activity')),
  entity_id TEXT NOT NULL, purpose TEXT NOT NULL, image_id TEXT NOT NULL REFERENCES organization_image_uploads(id),
  PRIMARY KEY(entity_kind,entity_id,purpose,image_id)
);
CREATE INDEX IF NOT EXISTS organization_image_ref_image ON organization_image_refs(image_id);
CREATE TABLE IF NOT EXISTS organization_join_codes (
  id TEXT PRIMARY KEY, organization_id TEXT NOT NULL REFERENCES academic_records(id), code_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL, expires_at TEXT NOT NULL, revoked_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS organization_join_code_active ON organization_join_codes(organization_id) WHERE revoked_at IS NULL;
CREATE TABLE IF NOT EXISTS organization_applications (
  id TEXT PRIMARY KEY, organization_id TEXT NOT NULL REFERENCES academic_records(id), applicant_user_id TEXT NOT NULL REFERENCES users(id),
  version INTEGER NOT NULL, created_at TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('pending','accepted','declined','withdrawn')), dto TEXT NOT NULL CHECK(json_valid(dto))
);
CREATE INDEX IF NOT EXISTS organization_application_user ON organization_applications(applicant_user_id,created_at);
CREATE UNIQUE INDEX IF NOT EXISTS organization_application_pending ON organization_applications(organization_id,applicant_user_id) WHERE state='pending';
CREATE TABLE IF NOT EXISTS organization_reminder_notices (
  id TEXT PRIMARY KEY, reminder_id TEXT NOT NULL UNIQUE REFERENCES organization_reminders(id), owner_user_id TEXT NOT NULL REFERENCES users(id),
  organization_id TEXT NOT NULL REFERENCES academic_records(id), version INTEGER NOT NULL CHECK(version>=1), dto TEXT NOT NULL CHECK(json_valid(dto))
);
