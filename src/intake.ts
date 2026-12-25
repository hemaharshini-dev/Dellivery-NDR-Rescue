import type { D1Database } from "./db.ts";
import { TmsClient } from "./tms.ts";
import type { NdrEvent } from "./tms.ts";

const PAGE_BUDGET = 5;
const PAGE_LEASE_MS = 90_000;
const REQUEST_INTERVAL_MS = 2_100;
const MAX_QUEUE_WAIT_MS = 12_000;

export async function tenantForKey(apiKey: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(apiKey));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function createTmsClient(db: D1Database, tenant: string, apiKey: string): TmsClient {
  return new TmsClient({
    apiKey,
    async reserveRequest(notBefore = 0) {
      const now = Date.now();
      const earliest = Math.max(now, notBefore);
      const reservation = await db.prepare(
        `INSERT INTO tms_budget (tenant, next_request_at) VALUES (?, ? + ?)
         ON CONFLICT (tenant) DO UPDATE SET next_request_at = MAX(tms_budget.next_request_at, tms_budget.cooldown_until, ?) + ?
         WHERE MAX(tms_budget.next_request_at, tms_budget.cooldown_until, ?) <= ?
         RETURNING next_request_at - ? AS send_at`,
      ).bind(tenant, earliest, REQUEST_INTERVAL_MS, earliest, REQUEST_INTERVAL_MS,
        earliest, now + MAX_QUEUE_WAIT_MS, REQUEST_INTERVAL_MS).first<{ send_at: number }>();
      if (!reservation) throw new Error("TMS request budget is temporarily full");
      const delay = reservation.send_at - Date.now();
      if (delay > 0) await new Promise<void>((resolve) => setTimeout(resolve, delay));
    },
    async setCooldown(until) {
      await db.prepare(
        `INSERT INTO tms_budget (tenant, cooldown_until) VALUES (?, ?)
         ON CONFLICT (tenant) DO UPDATE SET cooldown_until = MAX(tms_budget.cooldown_until, excluded.cooldown_until)`,
      ).bind(tenant, until).run();
    },
  });
}

function encodeEvents(events: NdrEvent[]): string {
  return JSON.stringify(events.map((event) => ({
    id: event.ndr_id,
    awb: event.awb,
    brand: event.brand,
    reason: event.reason_code,
    attempted: event.attempted_at,
    language: event.customer?.preferred_language ?? null,
  })));
}

export async function pollOpenNdrs(db: D1Database, tenant: string, client: TmsClient): Promise<void> {
  const now = Date.now();
  const lease = crypto.randomUUID();
  const state = await db.prepare(
    `INSERT INTO poll_state (tenant, lease, lease_until) VALUES (?, ?, ?)
     ON CONFLICT (tenant) DO UPDATE SET lease = excluded.lease, lease_until = excluded.lease_until
     WHERE poll_state.lease_until <= ?
     RETURNING next_page`,
  ).bind(tenant, lease, now + PAGE_LEASE_MS, now).first<{ next_page: number }>();
  if (!state) return;
  let page = state.next_page;
  try {
    for (let count = 0; count < PAGE_BUDGET; count++) {
      const response = await client.openNdrs(page);
      const events = encodeEvents(response.data);
      const at = new Date().toISOString();
      await db.batch([
        db.prepare(
          `INSERT OR IGNORE INTO ndrs (tenant, ndr_id, awb, brand, reason_code, attempted_at, preferred_language)
           SELECT ?, json_extract(value, '$.id'), json_extract(value, '$.awb'), json_extract(value, '$.brand'),
             json_extract(value, '$.reason'), json_extract(value, '$.attempted'), json_extract(value, '$.language')
           FROM json_each(?)`,
        ).bind(tenant, events),
        db.prepare(
          `INSERT OR IGNORE INTO timeline (tenant, ndr_id, event_key, event_type, at)
           SELECT ?, json_extract(value, '$.id'), 'intake', 'ndr_received', ? FROM json_each(?)`,
        ).bind(tenant, at, events),
        db.prepare("UPDATE poll_state SET next_page = ?, lease_until = ? WHERE tenant = ? AND lease = ?")
          .bind(response.next_page ?? 1, Date.now() + PAGE_LEASE_MS, tenant, lease),
      ]);
      if (response.next_page === null) break;
      page = response.next_page;
    }
  } finally {
    await db.prepare("UPDATE poll_state SET lease = NULL, lease_until = 0 WHERE tenant = ? AND lease = ?")
      .bind(tenant, lease).run();
  }
}
