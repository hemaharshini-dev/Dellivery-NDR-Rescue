CREATE TABLE shipment_outcomes (
  tenant TEXT NOT NULL,
  awb TEXT NOT NULL,
  outcome TEXT CHECK (outcome IN ('delivered', 'returned')),
  checked_at TEXT NOT NULL,
  PRIMARY KEY (tenant, awb)
);

CREATE INDEX conversations_resolved ON conversations (tenant, resolved_at) WHERE resolved_at IS NOT NULL;
