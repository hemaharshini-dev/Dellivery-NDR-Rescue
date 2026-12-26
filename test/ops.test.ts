import assert from "node:assert/strict";
import test from "node:test";
import { openConversation } from "../src/conversations.ts";
import { storeNdr, tenantForKey } from "../src/intake.ts";
import { handleOps } from "../src/ops.ts";
import { createDatabase } from "./database.ts";

const token = "offline-operator-credential";
const tmsKey = "offline-sandbox-credential";
const start = Date.parse("2026-12-26T08:00:00+05:30");

async function setup() {
  const { db, sqlite } = createDatabase();
  const tenant = await tenantForKey(tmsKey);
  async function add(id: string, reason = "FUTURE_DELIVERY_REQUESTED", openedAfter = 10, scope = tenant) {
    await storeNdr(db, scope, tmsKey, {
      ndr_id: id, awb: `AWB-${id}`, brand: "Test brand", reason_code: reason, attempted_at: new Date(start).toISOString(),
      customer: { preferred_language: "en" },
    });
    if (openedAfter < 0) return;
    const conversation = await openConversation(db, scope, id, start + openedAfter * 60_000);
    assert.ok(conversation);
    return conversation.id;
  }
  async function request(path: string, body?: object, authorized = true) {
    return handleOps(new Request("https://example.test/api/ops/" + path, {
      method: body ? "POST" : "GET",
      headers: authorized ? { Authorization: `Bearer ${token}` } : undefined,
      body: body && JSON.stringify(body),
    }), db, tmsKey, token);
  }
  return { sqlite, tenant, add, request };
}

test("live queue requires authentication, filters and paginates only the live tenant", async () => {
  const { sqlite, add, request } = await setup();
  const pending = await add("pending", "COD_NOT_READY");
  const stranger = await add("simulated", "COD_NOT_READY", 1, "demo:separate");
  sqlite.prepare("UPDATE conversations SET status = 'pending' WHERE id = ?").run(pending!);
  await add("queued", "ADDRESS_ISSUE", -1);
  for (let index = 0; index < 24; index++) await add(`extra${index}`, "CUSTOMER_NOT_REACHABLE", -1);
  assert.equal((await request("queue", undefined, false)).status, 401);
  const first = await (await request("queue")).json();
  assert.equal(first.shipments.length, 24);
  assert.equal(first.hasNext, true);
  const second = await (await request("queue?page=2")).json();
  assert.equal(second.shipments.length, 2);
  assert.equal(second.hasNext, false);
  const filtered = await (await request("queue?state=pending&reason=COD_NOT_READY&awb=AWB-pending")).json();
  assert.equal(filtered.shipments.length, 1);
  assert.equal(filtered.shipments[0].id, pending);
  assert.equal((await request(`conversations/${stranger}`)).status, 404);
  sqlite.close();
});

test("live metrics use posted openings and actual dispositions, excluding isolated demo data", async () => {
  const { sqlite, tenant, add, request } = await setup();
  const fast = await add("fast", "FUTURE_DELIVERY_REQUESTED", 6);
  const slow = await add("slow", "FUTURE_DELIVERY_REQUESTED", 40);
  const pending = await add("pending-metric", "COD_NOT_READY", 15);
  await add("unopened", "ADDRESS_ISSUE", -1);
  const other = await add("simulated-metric", "FUTURE_DELIVERY_REQUESTED", 10, "demo:other");
  for (const [id, minutes] of [[fast, 30], [slow, 90], [other, 10]] as const) {
    sqlite.prepare("UPDATE conversations SET status='closed', resolved_at=? WHERE id=?")
      .run(new Date(start + minutes * 60_000).toISOString(), id!);
  }
  sqlite.prepare("UPDATE conversations SET status = 'pending' WHERE id = ?").run(pending!);
  const addAction = sqlite.prepare(`INSERT INTO actions
    (tenant, ndr_id, confirmation_id, awb, action, payload, idempotency_key, status, created_at)
    VALUES (?, ?, ?, ?, 'reattempt', '{}', ?, ?, ?)`);
  addAction.run(tenant, "fast", "a", "AWB-fast", "first", "accepted", new Date(start).toISOString());
  addAction.run(tenant, "pending-metric", "b", "AWB-pending-metric", "second", "pending", new Date(start).toISOString());
  addAction.run("demo:other", "simulated-metric", "c", "AWB-simulated-metric", "demo", "accepted", new Date(start).toISOString());
  const response = await request("metrics");
  const { measuredAt, ...facts } = await response.json();
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.ok(measuredAt);
  assert.deepEqual(facts, { contacted: 3, resolved: 2, pending: 1, outreachMeasured: 3, outreachWithin30m: 2,
    medianResolutionMinutes: 60, reattemptsBooked: 1, confirmedRescueRate: null });
  sqlite.close();
});

test("live takeover and replies update the shipment timeline without creating a TMS action", async () => {
  const { sqlite, tenant, add, request } = await setup();
  const id = await add("operator");
  const path = `conversations/${id}`;
  assert.equal((await request(`${path}/operator-message`, { text: "Test reply." })).status, 409);
  assert.equal((await request(`${path}/takeover`, {})).status, 200);
  assert.equal((await request(`${path}/operator-message`, { text: "Test reply." })).status, 200);
  const detail = await (await request(path)).json();
  assert.equal(detail.shipment.owner, "operator");
  assert.equal(detail.messages.at(-1).sender, "operator");
  assert.ok(detail.timeline.some((event: { event_type: string }) => event.event_type === "ops_takeover"));
  assert.equal(detail.actions.length, 0);
  assert.equal(sqlite.prepare("SELECT due_at FROM conversations WHERE id = ?").get(id!)?.due_at, null);
  sqlite.prepare(`INSERT INTO customer_opt_outs SELECT tenant, customer_key, ? FROM ndrs
    WHERE tenant = ? AND ndr_id = 'operator'`).run(new Date(start).toISOString(), tenant);
  assert.equal((await request(`${path}/operator-message`, { text: "The app must block this." })).status, 409);
  sqlite.close();
});
