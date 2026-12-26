ALTER TABLE ndrs ADD COLUMN customer_key TEXT;
ALTER TABLE ndrs ADD COLUMN city TEXT;

CREATE TABLE customer_opt_outs (
  tenant TEXT NOT NULL,
  customer_key TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (tenant, customer_key)
);

CREATE TABLE conversations (
  id TEXT PRIMARY KEY,
  tenant TEXT NOT NULL,
  ndr_id TEXT NOT NULL,
  language TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  draft TEXT,
  due_at INTEGER,
  reminder_sent INTEGER NOT NULL DEFAULT 0,
  started_at TEXT NOT NULL,
  resolved_at TEXT,
  lease TEXT,
  lease_until INTEGER NOT NULL DEFAULT 0,
  UNIQUE (tenant, ndr_id)
);
CREATE INDEX conversations_due ON conversations (tenant, due_at);

CREATE TABLE messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id),
  sender TEXT NOT NULL CHECK (sender IN ('customer', 'agent', 'operator')),
  text TEXT NOT NULL,
  at TEXT NOT NULL
);
CREATE INDEX messages_in_conversation ON messages (conversation_id, at);
