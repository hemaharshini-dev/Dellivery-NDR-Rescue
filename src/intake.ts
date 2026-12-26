import type { D1Database } from "./db.ts";
import { TmsClient } from "./tms.ts";
import type { NdrEvent } from "./tms.ts";

const PAGE_BUDGET = 5;
const PAGE_LEASE_MS = 90_000;
const REQUEST_INTERVAL_MS = 2_100;
const MAX_QUEUE_WAIT_MS = 12_000;

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export { sha256Hex as tenantForKey };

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

async function encodeEvents(events: NdrEvent[], apiKey: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(apiKey), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return JSON.stringify(await Promise.all(events.map(async (event) => ({
    id: event.ndr_id,
    awb: event.awb,
    brand: event.brand,
    reason: event.reason_code,
    attempted: event.attempted_at,
    language: event.customer?.preferred_language ?? null,
    city: event.address?.city ?? null,
    customer: await customerKey(key, event),
  }))));
}

async function customerKey(key: CryptoKey, event: NdrEvent): Promise<string> {
  const digits = event.customer?.phone?.replace(/\D/g, "") ?? "";
  const identity = digits.length >= 10 ? `phone:${digits.slice(-10)}` : `awb:${event.awb}`;
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(identity));
  return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function intakeStatements(db: D1Database, tenant: string, events: string, at: string) {
  return [
    db.prepare(
      `INSERT INTO ndrs (tenant, ndr_id, awb, brand, reason_code, attempted_at, preferred_language, customer_key, city)
       SELECT ?, json_extract(value, '$.id'), json_extract(value, '$.awb'), json_extract(value, '$.brand'),
         json_extract(value, '$.reason'), json_extract(value, '$.attempted'), json_extract(value, '$.language'),
         json_extract(value, '$.customer'), json_extract(value, '$.city')
       FROM json_each(?) WHERE true ON CONFLICT (tenant, ndr_id) DO UPDATE SET
         customer_key = excluded.customer_key, city = excluded.city
         WHERE ndrs.customer_key IS NULL`,
    ).bind(tenant, events),
    db.prepare(
      `INSERT OR IGNORE INTO timeline (tenant, ndr_id, event_key, event_type, at)
       SELECT ?, json_extract(value, '$.id'), 'intake', 'ndr_received', ? FROM json_each(?)`,
    ).bind(tenant, at, events),
  ];
}

export async function storeNdr(db: D1Database, tenant: string, apiKey: string, event: NdrEvent): Promise<void> {
  await db.batch(intakeStatements(db, tenant, await encodeEvents([event], apiKey), new Date().toISOString()));
}

export async function pollOpenNdrs(db: D1Database, tenant: string, client: TmsClient, apiKey: string): Promise<void> {
  const now = Date.now();
  const lease = crypto.randomUUID();
  const state = await db.prepare(
    `INSERT INTO poll_state (tenant, lease, lease_until) VALUES (?, ?, ?)
     ON CONFLICT (tenant) DO UPDATE SET lease = excluded.lease, lease_until = excluded.lease_until
     WHERE poll_state.lease_until <= ?
     RETURNING next_page, page_signatures`,
  ).bind(tenant, lease, now + PAGE_LEASE_MS, now).first<{ next_page: number; page_signatures: string }>();
  if (!state) return;
  let page = state.next_page;
  const signatures: Record<number, string> = JSON.parse(state.page_signatures);
  try {
    for (let count = 0; count < PAGE_BUDGET; count++) {
      const response = await client.openNdrs(page);
      // Intake treats existing NDR event IDs as immutable.
      const signature = await sha256Hex(JSON.stringify(response.data.map((event) => event.ndr_id)));
      const unchanged = signatures[page] === signature;
      signatures[page] = signature;
      const writes = unchanged ? [] : intakeStatements(
        db, tenant, await encodeEvents(response.data, apiKey), new Date().toISOString(),
      );
      await db.batch([
        ...writes,
        db.prepare(
          "UPDATE poll_state SET next_page = ?, lease_until = ?, page_signatures = ? WHERE tenant = ? AND lease = ?",
        ).bind(response.next_page ?? 1, Date.now() + PAGE_LEASE_MS, JSON.stringify(signatures), tenant, lease),
      ]);
      if (response.next_page === null) break;
      page = response.next_page;
    }
  } finally {
    await db.prepare("UPDATE poll_state SET lease = NULL, lease_until = 0 WHERE tenant = ? AND lease = ?")
      .bind(tenant, lease).run();
  }
}
