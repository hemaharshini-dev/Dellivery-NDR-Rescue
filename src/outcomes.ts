import type { D1Database } from "./db.ts";
import { TmsError } from "./tms.ts";
import type { TmsClient } from "./tms.ts";

const hourMs = 3_600_000;

export async function checkShipmentOutcome(db: D1Database, tenant: string, client: Pick<TmsClient, "shipment">, now = Date.now()) {
  const candidate = await db.prepare(`SELECT n.awb, n.ndr_id FROM conversations c
    JOIN ndrs n ON n.tenant = c.tenant AND n.ndr_id = c.ndr_id
    LEFT JOIN shipment_outcomes o ON o.tenant = n.tenant AND o.awb = n.awb
    WHERE c.tenant = ? AND c.resolved_at <= ?
      AND o.outcome IS NULL AND (o.checked_at IS NULL OR o.checked_at <= ?)
      AND EXISTS (SELECT 1 FROM actions a WHERE a.tenant = c.tenant AND a.ndr_id = c.ndr_id
        AND a.status = 'accepted' AND a.action IN ('reattempt', 'address', 'payment-mode', 'rto'))
    ORDER BY c.resolved_at LIMIT 1`).bind(
    tenant, new Date(now - hourMs).toISOString(), new Date(now - 6 * hourMs).toISOString(),
  ).first<{ awb: string; ndr_id: string }>();
  if (!candidate) return;

  let outcome: "delivered" | "returned" | null = null;
  try {
    const shipment = await client.shipment(candidate.awb);
    const status = shipment.status?.toUpperCase();
    if (status === "DELIVERED") outcome = "delivered";
    if (status === "RTO_DELIVERED" || status === "RTO_COMPLETED") outcome = "returned";
  } catch (error) {
    if (!(error instanceof TmsError)) throw error;
  }

  const at = new Date(now).toISOString();
  const changes = [db.prepare(`INSERT INTO shipment_outcomes (tenant, awb, outcome, checked_at)
    VALUES (?, ?, ?, ?) ON CONFLICT (tenant, awb) DO UPDATE
    SET outcome = excluded.outcome, checked_at = excluded.checked_at WHERE shipment_outcomes.outcome IS NULL`)
    .bind(tenant, candidate.awb, outcome, at)];
  if (outcome) {
    changes.push(db.prepare(`INSERT OR IGNORE INTO timeline (tenant, ndr_id, event_key, event_type, at, detail)
      VALUES (?, ?, 'shipment_outcome', 'shipment_outcome', ?, ?)`).bind(tenant, candidate.ndr_id, at, outcome));
  }
  await db.batch(changes);
}
