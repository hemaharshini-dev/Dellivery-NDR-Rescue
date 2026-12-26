ALTER TABLE ndrs ADD COLUMN opening_pending INTEGER NOT NULL DEFAULT 1;

UPDATE ndrs SET opening_pending = 0
WHERE EXISTS (SELECT 1 FROM conversations c WHERE c.tenant = ndrs.tenant AND c.ndr_id = ndrs.ndr_id);

CREATE INDEX ndrs_opening_queue ON ndrs (tenant, attempted_at DESC)
WHERE opening_pending = 1 AND customer_key IS NOT NULL;
