CREATE TABLE ndrs (
  tenant TEXT NOT NULL,
  ndr_id TEXT NOT NULL,
  awb TEXT NOT NULL,
  brand TEXT NOT NULL,
  reason_code TEXT NOT NULL,
  attempted_at TEXT NOT NULL,
  preferred_language TEXT,
  owner TEXT NOT NULL DEFAULT 'agent',
  PRIMARY KEY (tenant, ndr_id)
);
CREATE INDEX ndrs_by_shipment ON ndrs (tenant, awb);

CREATE TABLE timeline (
  tenant TEXT NOT NULL,
  ndr_id TEXT NOT NULL,
  event_key TEXT NOT NULL,
  event_type TEXT NOT NULL,
  at TEXT NOT NULL,
  detail TEXT,
  PRIMARY KEY (tenant, ndr_id, event_key)
);
CREATE INDEX timeline_by_time ON timeline (tenant, ndr_id, at);

CREATE TABLE poll_state (
  tenant TEXT PRIMARY KEY,
  next_page INTEGER NOT NULL DEFAULT 1,
  lease TEXT,
  lease_until INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE tms_budget (
  tenant TEXT PRIMARY KEY,
  next_request_at INTEGER NOT NULL DEFAULT 0,
  cooldown_until INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE actions (
  tenant TEXT NOT NULL,
  ndr_id TEXT NOT NULL,
  confirmation_id TEXT NOT NULL,
  awb TEXT NOT NULL,
  action TEXT NOT NULL,
  payload TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL,
  PRIMARY KEY (tenant, ndr_id, confirmation_id)
);
