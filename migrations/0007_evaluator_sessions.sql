CREATE TABLE evaluator_sessions (
  conversation_id TEXT PRIMARY KEY REFERENCES conversations(id),
  transport TEXT NOT NULL CHECK (transport IN ('live', 'test')),
  credential TEXT NOT NULL
);
