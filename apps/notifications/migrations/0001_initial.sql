-- Migration number: 0001 	 delivery log, dead letters and the fake provider's outbox

CREATE TABLE deliveries (
  message_id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  recipient TEXT NOT NULL,
  subject TEXT NOT NULL,
  status TEXT NOT NULL,
  provider_message_id TEXT,
  error TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX deliveries_recipient ON deliveries (recipient);

CREATE TABLE dead_letters (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  message_id TEXT,
  queue TEXT NOT NULL,
  body_json TEXT NOT NULL,
  attempts INTEGER NOT NULL,
  error TEXT,
  received_at TEXT NOT NULL,
  replayed_at TEXT
);

CREATE INDEX dead_letters_replayed_at ON dead_letters (replayed_at, id);

CREATE TABLE fake_outbox (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  to_addr TEXT NOT NULL,
  from_addr TEXT NOT NULL,
  subject TEXT NOT NULL,
  html TEXT NOT NULL,
  text TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX fake_outbox_to_addr ON fake_outbox (to_addr, created_at);

CREATE TABLE fake_send_attempts (
  idempotency_key TEXT PRIMARY KEY,
  attempts INTEGER NOT NULL
);
