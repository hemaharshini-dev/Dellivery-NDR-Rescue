import assert from "node:assert/strict";
import test from "node:test";
import { customerMessage, openConversation } from "../src/conversations.ts";
import { handleCustomerChat } from "../src/customer-chat.ts";
import { TmsClient } from "../src/tms.ts";
import { storeNdr, tenantForKey } from "../src/intake.ts";
import { handleOps, readOpsMetrics } from "../src/ops.ts";
import { checkShipmentOutcome } from "../src/outcomes.ts";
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
  return { db, sqlite, tenant, add, request };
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
    medianResolutionMinutes: 60, reattemptsBooked: 1, confirmedRescueRate: null,
    confirmedRescues: 0, trackedCostInr: null, costPerRescueInr: null });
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

test("only a private link for the selected sandbox conversation opens its customer chat", async () => {
  const { db, sqlite, add, request } = await setup();
  const id = await add("private");
  const other = await add("other-private");
  const path = `conversations/${id}`;
  assert.equal((await request(`${path}/customer-link`, undefined, false)).status, 401);
  const link = new URL((await (await request(`${path}/customer-link`)).json()).url, "https://example.test");
  assert.equal(link.searchParams.get("chat"), id);
  const proof = link.hash.slice(1);
  async function chat(target: string, signature?: string, text?: string) {
    return handleCustomerChat(new Request(`https://example.test/api/customer/conversations/${target}${text ? "/messages" : ""}`, {
      method: text ? "POST" : "GET", headers: signature ? { Authorization: `Bearer ${signature}` } : undefined,
      body: text ? JSON.stringify({ text }) : undefined,
    }), db, tmsKey, token);
  }
  assert.equal((await chat(id!)).status, 404);
  assert.equal((await chat(other!, proof)).status, 404);
  const open = await chat(id!, proof);
  assert.equal(open.status, 200);
  assert.ok((await open.json()).bookingPicker.dates.length);
  await request(`${path}/takeover`, {});
  await request(`${path}/operator-message`, { text: "An operator is here." });
  assert.equal((await chat(id!, proof, "Thanks for helping.")).status, 200);
  const snapshot = await (await chat(id!, proof)).json();
  assert.equal(snapshot.bookingPicker, null);
  assert.deepEqual(snapshot.messages.slice(-2).map((message: { sender: string }) => message.sender), ["operator", "customer"]);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM actions").get()?.count, 0);
  sqlite.close();
});

test("rescue rate stays unknown for an accepted booking until a terminal outcome is confirmed", async () => {
  const { db, sqlite, tenant, add, request } = await setup();
  const scenarios = [["unknown", "REATTEMPT_SCHEDULED"], ["delivered", "DELIVERED"], ["returned", "RTO_COMPLETED"]];
  const statuses = new Map<string, string>();
  const at = new Date(start).toISOString();
  for (const [name, status] of scenarios) {
    const id = await add(name);
    const awb = `AWB-${name}`;
    statuses.set(awb, status);
    const resolved = name === "unknown" ? at : new Date(start + 60_000).toISOString();
    sqlite.prepare("UPDATE conversations SET status = 'closed', resolved_at = ? WHERE id = ?").run(resolved, id!);
    sqlite.prepare(`INSERT INTO actions (tenant, ndr_id, confirmation_id, awb, action, payload, idempotency_key, status, created_at)
      VALUES (?, ?, ?, ?, 'reattempt', '{}', ?, 'accepted', ?)`).run(tenant, name, name, awb, name, at);
  }
  const client = { async shipment(awb: string) { return { status: statuses.get(awb)!, timeline: [] }; } };
  const now = start + 2 * 3_600_000;
  await checkShipmentOutcome(db, tenant, client, now);
  assert.equal((await readOpsMetrics(db, tenant)).confirmedRescueRate, null);
  await checkShipmentOutcome(db, tenant, client, now);
  await checkShipmentOutcome(db, tenant, client, now);
  const metrics = await (await request("metrics")).json();
  assert.equal(metrics.reattemptsBooked, 3);
  assert.equal(metrics.confirmedRescueRate, 50);
  assert.equal(metrics.confirmedRescues, 1);
  assert.equal((await readOpsMetrics(db, tenant, 150)).costPerRescueInr, 150);
  assert.equal((await readOpsMetrics(db, tenant, 0)).costPerRescueInr, 0);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM timeline WHERE event_type = 'shipment_outcome'").get()?.count, 2);
  sqlite.close();
});

test("protected brand settings control the opening, allowed actions, and explicit language changes", async () => {
  const { db, sqlite, tenant, add, request } = await setup();
  const policy = { tone: "warm", languages: ["en"], actions: ["reattempt"] };
  const route = "brand-policy";
  assert.equal((await request(route, { brand: "Test BRAND", policy }, false)).status, 401);
  assert.equal((await request(route, { brand: "Test BRAND", policy: { ...policy, languages: [] } })).status, 400);
  assert.equal((await request(route, { brand: "Test BRAND", policy })).status, 200);
  assert.deepEqual((await (await request(`${route}?brand=Test%20Brand`)).json()).policy, policy);
  const id = (await add("restricted", "CUSTOMER_REFUSED"))!;
  const greeting = (await (await request(`conversations/${id}`)).json()).messages[0].text;
  assert.match(greeting, /^Thanks for your patience/);
  assert.doesNotMatch(greeting, /return it/);
  const client = new TmsClient({ apiKey: "offline", reserveRequest: async () => {},
    fetch: async () => assert.fail("Brand restriction should prevent any request to TMS") });
  const blocked = await customerMessage(db, client, undefined, tenant, id, "Return the parcel", start + 11 * 60_000);
  assert.match(blocked?.[0]?.text ?? "", /passed this conversation/);
  const another = (await add("language-policy"))!;
  const reply = await customerMessage(db, client, undefined, tenant, another, "தமிழ்", start + 12 * 60_000);
  assert.match(reply?.[0]?.text ?? "", /passed this conversation/);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM actions").get()?.count, 0);
  sqlite.close();
});
