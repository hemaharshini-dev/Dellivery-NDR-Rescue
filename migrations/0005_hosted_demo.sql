CREATE TABLE demo_sessions (
  tenant TEXT PRIMARY KEY,
  operator_digest TEXT NOT NULL,
  fail_writes INTEGER NOT NULL CHECK (fail_writes IN (0, 1)),
  created_at TEXT NOT NULL
);

CREATE INDEX demo_sessions_by_date ON demo_sessions (created_at);
