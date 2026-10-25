CREATE TABLE IF NOT EXISTS assistant_settings (
 owner_id TEXT PRIMARY KEY REFERENCES users(id), version INTEGER NOT NULL, dto TEXT NOT NULL, encrypted_key TEXT
);
CREATE TABLE IF NOT EXISTS assistant_profiles (
 id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id), version INTEGER NOT NULL, dto TEXT NOT NULL, encrypted_key TEXT
);
CREATE INDEX IF NOT EXISTS assistant_profiles_owner ON assistant_profiles(owner_id);
CREATE TABLE IF NOT EXISTS assistant_conversations (
 id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id), dto TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS assistant_conversations_owner ON assistant_conversations(owner_id,updated_at);
CREATE TABLE IF NOT EXISTS assistant_messages (
 id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES assistant_conversations(id), owner_id TEXT NOT NULL REFERENCES users(id), dto TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS assistant_messages_conversation ON assistant_messages(conversation_id,created_at,id);
CREATE TABLE IF NOT EXISTS assistant_turns (
 id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES assistant_conversations(id), owner_id TEXT NOT NULL REFERENCES users(id), session_id TEXT NOT NULL,
 state TEXT NOT NULL, dto TEXT NOT NULL, request_key TEXT NOT NULL, request_hash TEXT NOT NULL, settings_version INTEGER NOT NULL,
 UNIQUE(owner_id,conversation_id,request_key)
);
CREATE TABLE IF NOT EXISTS assistant_drafts (
 id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id), session_id TEXT NOT NULL, conversation_id TEXT NOT NULL REFERENCES assistant_conversations(id),
 turn_id TEXT, tool_name TEXT NOT NULL, state TEXT NOT NULL, dto TEXT NOT NULL, arguments TEXT NOT NULL, settings_version INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS assistant_drafts_owner ON assistant_drafts(owner_id,conversation_id);
CREATE TABLE IF NOT EXISTS assistant_compensations (
 execution_id TEXT PRIMARY KEY REFERENCES assistant_drafts(id), owner_id TEXT NOT NULL REFERENCES users(id), operation_json TEXT NOT NULL CHECK(json_valid(operation_json))
);
CREATE TABLE IF NOT EXISTS assistant_action_keys (
 owner_id TEXT NOT NULL REFERENCES users(id), request_key TEXT NOT NULL, request_hash TEXT NOT NULL,
 execution_id TEXT NOT NULL REFERENCES assistant_drafts(id), PRIMARY KEY(owner_id,request_key)
);
CREATE TABLE IF NOT EXISTS assistant_events (
 seq INTEGER PRIMARY KEY AUTOINCREMENT, turn_id TEXT NOT NULL REFERENCES assistant_turns(id), owner_id TEXT NOT NULL REFERENCES users(id), type TEXT NOT NULL, dto TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS assistant_events_turn ON assistant_events(turn_id,seq);
CREATE TABLE IF NOT EXISTS assistant_tool_audit (
 id TEXT PRIMARY KEY, turn_id TEXT, owner_id TEXT NOT NULL REFERENCES users(id), tool_name TEXT NOT NULL, input_hash TEXT NOT NULL, state TEXT NOT NULL, duration_ms INTEGER NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS assistant_outbox (
 seq INTEGER PRIMARY KEY AUTOINCREMENT, owner_id TEXT NOT NULL REFERENCES users(id), draft_id TEXT NOT NULL, module TEXT NOT NULL, resource_id TEXT, resource_version INTEGER, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS assistant_focus (
 id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id), dto TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS assistant_resource_text (
 resource_id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id), resource_version INTEGER NOT NULL, version INTEGER NOT NULL, content TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS assistant_information (
 id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id), dto TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS assistant_recurring_reminders (
 id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id), next_at TEXT NOT NULL, state TEXT NOT NULL, dto TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS assistant_notices (
 id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id), schedule_id TEXT NOT NULL, occurrence_at TEXT NOT NULL, dto TEXT NOT NULL,
 UNIQUE(schedule_id,occurrence_at)
);

CREATE INDEX IF NOT EXISTS assistant_messages_owner_conversation ON assistant_messages(owner_id,conversation_id);
CREATE INDEX IF NOT EXISTS assistant_turns_owner_conversation ON assistant_turns(owner_id,conversation_id);
CREATE INDEX IF NOT EXISTS assistant_reminders_due ON assistant_recurring_reminders(state,next_at);
