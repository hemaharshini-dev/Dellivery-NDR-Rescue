CREATE INDEX ndrs_ops_queue ON ndrs (tenant, attempted_at DESC, ndr_id DESC);

UPDATE conversations
SET resolved_at = (
  SELECT o.at FROM ndrs n JOIN customer_opt_outs o ON o.tenant = n.tenant AND o.customer_key = n.customer_key
  WHERE n.tenant = conversations.tenant AND n.ndr_id = conversations.ndr_id
)
WHERE status = 'opted_out' AND resolved_at IS NULL;
