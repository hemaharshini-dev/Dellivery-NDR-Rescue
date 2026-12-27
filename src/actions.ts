import type { D1Database } from "./db.ts";
import { TmsClient, TmsError } from "./tms.ts";
import type { ShipmentAction } from "./tms.ts";

interface Confirmation {
  tenant: string;
  ndrId: string;
  confirmationId: string;
  awb: string;
  action: ShipmentAction;
  payload: unknown;
}

interface SavedAction {
  awb: string;
  action: ShipmentAction;
  payload: string;
  idempotency_key: string;
  status: "pending" | "accepted" | "rejected";
}

export function readShipmentActions(db: D1Database, tenant: string, ndrId: string) {
  return db.prepare(`SELECT action, status, created_at,
    CASE WHEN action = 'reattempt' THEN json_extract(payload, '$.date') END AS booking_date,
    CASE WHEN action = 'reattempt' THEN json_extract(payload, '$.slot') END AS booking_slot
    FROM actions WHERE tenant = ? AND ndr_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 30`)
    .bind(tenant, ndrId).all();
}

export async function confirmAction(
  db: D1Database,
  client: TmsClient,
  confirmation: Confirmation,
): Promise<SavedAction["status"]> {
  const { tenant, ndrId, confirmationId, awb, action, payload } = confirmation;
  const at = new Date().toISOString();
  const eventKey = `action:${confirmationId}`;
  await db.batch([
    db.prepare(
      `INSERT OR IGNORE INTO actions
       (tenant, ndr_id, confirmation_id, awb, action, payload, idempotency_key, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(tenant, ndrId, confirmationId, awb, action, JSON.stringify(payload), crypto.randomUUID(), at),
    db.prepare(
      `INSERT OR IGNORE INTO timeline (tenant, ndr_id, event_key, event_type, at, detail)
       VALUES (?, ?, ?, 'action_confirmed', ?, ?)`,
    ).bind(tenant, ndrId, eventKey, at, action),
  ]);
  const saved = await db.prepare(
    `SELECT awb, action, payload, idempotency_key, status FROM actions
     WHERE tenant = ? AND ndr_id = ? AND confirmation_id = ?`,
  ).bind(tenant, ndrId, confirmationId).first<SavedAction>();
  if (!saved || saved.awb !== awb || saved.action !== action) {
    throw new Error("Confirmation does not match the recorded shipment action");
  }
  if (saved.status !== "pending") return saved.status;

  const lease = crypto.randomUUID();
  const now = Date.now();
  const claim = await db.prepare(
    `UPDATE actions SET lease = ?, lease_until = ?
     WHERE tenant = ? AND ndr_id = ? AND confirmation_id = ? AND status = 'pending' AND lease_until <= ?
     RETURNING status`,
  ).bind(lease, now + 120_000, tenant, ndrId, confirmationId, now).first<{ status: "pending" }>();
  if (!claim) return readActionStatus(db, confirmation);

  await db.prepare(
    `INSERT INTO timeline (tenant, ndr_id, event_key, event_type, at, detail)
     VALUES (?, ?, ?, 'action_attempt', ?, ?)`,
  ).bind(tenant, ndrId, `${eventKey}:attempt:${lease}`, new Date().toISOString(), action).run();
  let status: SavedAction["status"] = "accepted";
  try {
    await client.write(saved.awb, saved.action, JSON.parse(saved.payload), saved.idempotency_key);
  } catch (error) {
    if (!(error instanceof TmsError) || error.retryable) {
      const detail = error instanceof TmsError ? (error.status === undefined ? "connection" : `HTTP ${error.status}`) : "interrupted";
      await db.batch([
        db.prepare(`UPDATE actions SET lease = NULL, lease_until = 0
          WHERE tenant = ? AND ndr_id = ? AND confirmation_id = ? AND lease = ?`).bind(tenant, ndrId, confirmationId, lease),
        db.prepare(`INSERT INTO timeline (tenant, ndr_id, event_key, event_type, at, detail)
          VALUES (?, ?, ?, 'action_pending', ?, ?)`).bind(tenant, ndrId, `${eventKey}:pending:${lease}`, new Date().toISOString(), detail),
      ]);
      return readActionStatus(db, confirmation);
    }
    status = "rejected";
  }

  await db.batch([
    db.prepare(
      `UPDATE actions SET status = ?, lease = NULL, lease_until = 0
       WHERE tenant = ? AND ndr_id = ? AND confirmation_id = ? AND lease = ?`,
    ).bind(status, tenant, ndrId, confirmationId, lease),
    db.prepare(
      `INSERT OR IGNORE INTO timeline (tenant, ndr_id, event_key, event_type, at, detail)
       SELECT ?, ?, ?, 'action_result', ?, status FROM actions
       WHERE tenant = ? AND ndr_id = ? AND confirmation_id = ? AND status <> 'pending'`,
    ).bind(tenant, ndrId, `${eventKey}:result`, new Date().toISOString(), tenant, ndrId, confirmationId),
  ]);
  return readActionStatus(db, confirmation);
}

async function readActionStatus(db: D1Database, confirmation: Confirmation): Promise<SavedAction["status"]> {
  const { tenant, ndrId, confirmationId } = confirmation;
  const updated = await db.prepare(
    "SELECT status FROM actions WHERE tenant = ? AND ndr_id = ? AND confirmation_id = ?",
  ).bind(tenant, ndrId, confirmationId).first<{ status: SavedAction["status"] }>();
  if (!updated) throw new Error("Shipment action state is missing");
  return updated.status;
}
