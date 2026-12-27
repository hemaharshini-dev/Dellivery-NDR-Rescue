import assert from "node:assert/strict";
import test from "node:test";
import { handleDemo } from "../src/demo.ts";
import { bookingWindow } from "../src/customer-input.ts";
import { createDatabase } from "./database.ts";

function setup(sandboxKey?: string) {
  const { db, sqlite } = createDatabase();
  async function request(path: string, body?: object, token?: string) {
    return handleDemo(new Request("https://demo.example/api/demo/" + path, {
      method: body ? "POST" : "GET",
      headers: {
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body && JSON.stringify(body),
    }), db, sandboxKey);
  }
  async function start(failWrites = false, language = "en") {
    const response = await request("conversations", {
      reason: "FUTURE_DELIVERY_REQUESTED", language, failWrites,
    });
    assert.equal(response.status, 201);
    const { id, operatorToken } = await response.json();
    return { path: `conversations/${id}`, token: operatorToken };
  }
  return { sqlite, request, start };
}

test("hosted demo confirms a simulated booking and demonstrates a separate pending write", async () => {
  const { sqlite, request, start } = setup();
  const day = bookingWindow(Date.now()).find(({ sunday }) => !sunday)!;
  for (const fail of [false, true]) {
    const { path, token } = await start(fail);
    const proposal = await request(`${path}/messages`, { text: `${day.date} afternoon please` });
    assert.match((await proposal.json()).messages[0].text, /Please confirm/);
    const outcome = await request(`${path}/messages`, { text: "Yes, correct" });
    assert.match((await outcome.json()).messages[0].text, fail ? /waiting for confirmation/ : /re-attempt is booked/);
    const ops = await request(`${path}/ops`, undefined, token);
    const view = await ops.json();
    assert.equal(view.status, fail ? "pending" : "closed");
    assert.equal(view.bookingPicker, null);
    assert.equal(view.actions.length, 1);
    assert.equal(view.actions[0].status, fail ? "pending" : "accepted");
  }
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS total FROM actions WHERE tenant NOT LIKE 'demo:%'").get()?.total, 0);
  sqlite.close();
});

test("operator access is per demo, takeover suppresses the bot, and STOP blocks replies", async () => {
  const { sqlite, request, start } = setup();
  const first = await start();
  const second = await start();
  assert.equal((await request(`${first.path}/ops`)).status, 403);
  assert.equal((await request(`${first.path}/ops`, undefined, second.token)).status, 403);
  assert.equal((await request(`${first.path}/takeover`, {}, first.token)).status, 200);
  const reply = await request(`${first.path}/messages`, { text: "Tomorrow afternoon please" });
  assert.deepEqual((await reply.json()).messages, []);
  assert.equal((await request(`${first.path}/operator-message`, { text: "I can help with your delivery." }, first.token)).status, 200);
  const chat = await (await request(first.path)).json();
  assert.equal(chat.owner, "operator");
  assert.equal(chat.messages.at(-1).sender, "operator");
  await request(`${first.path}/messages`, { text: "STOP" });
  assert.equal((await request(`${first.path}/operator-message`, { text: "Following up." }, first.token)).status, 409);
  sqlite.close();
});

test("sandbox demo creates a test shipment and books it once after customer confirmation", async (testContext) => {
  const { request, sqlite } = setup("sandbox-demo-key");
  const day = bookingWindow(Date.now()).find(({ sunday }) => !sunday)!;
  const calls: string[] = [];
  testContext.mock.method(globalThis, "fetch", async (input: string, init: RequestInit) => {
    const url = new URL(input);
    const headers = new Headers(init.headers);
    assert.equal(url.hostname, "d2fx6o52qv8n2b.cloudfront.net");
    assert.equal(headers.get("Authorization"), "Bearer sandbox-demo-key");
    calls.push(url.pathname);
    if (url.pathname === "/v1/sandbox/ndr") {
      assert.equal(init.method, "POST");
      assert.ok(headers.get("Idempotency-Key"));
      assert.deepEqual(JSON.parse(String(init.body)), {
        reason_code: "FUTURE_DELIVERY_REQUESTED", language: "ta", customer_name: "Demo Test",
      });
      return Response.json({ awb: "SANDBOX-42" }, { status: 201 });
    }
    if (url.pathname === "/v1/ndr") {
      assert.equal(url.searchParams.get("awb"), "SANDBOX-42");
      return Response.json({ data: [{
        awb: "SANDBOX-42", ndr_id: "sandbox-test-42", brand: "Demo", reason_code: "FUTURE_DELIVERY_REQUESTED",
        attempted_at: new Date().toISOString(), customer: { preferred_language: "en" }, address: { city: "Pune" },
      }], next_page: null });
    }
    assert.equal(url.pathname, "/v1/shipments/SANDBOX-42/reattempt");
    assert.equal(init.method, "POST");
    assert.deepEqual(JSON.parse(String(init.body)), {
      date: day.date, slot: "afternoon", note: "Customer confirmed in delivery chat",
    });
    assert.ok(headers.get("Idempotency-Key"));
    return Response.json({ status: "REATTEMPT_SCHEDULED" });
  });
  const opened = await request("conversations", { reason: "FUTURE_DELIVERY_REQUESTED", language: "ta", mode: "sandbox", failWrites: true });
  assert.equal(opened.status, 201);
  const { id, operatorToken, mode } = await opened.json();
  assert.equal(mode, "sandbox");
  const path = `conversations/${id}`;
  const initial = await (await request(path)).json();
  assert.match(initial.messages[0].text, /[\u0B80-\u0BFF]/u);
  assert.equal(initial.failWrites, false);
  await request(`${path}/messages`, { text: `${day.date} மதியம் அனுப்புங்கள்.` });
  assert.deepEqual(calls, ["/v1/sandbox/ndr", "/v1/ndr"]);
  const confirmed = await (await request(`${path}/messages`, { text: "ஆம், சரி" })).json();
  assert.match(confirmed.messages[0].text, /பதிவு செய்யப்பட்டது/u);
  await request(`${path}/messages`, { text: "ஆம், சரி" });
  assert.deepEqual(calls, ["/v1/sandbox/ndr", "/v1/ndr", "/v1/shipments/SANDBOX-42/reattempt"]);
  const ops = await (await request(`${path}/ops`, undefined, operatorToken)).json();
  assert.equal(ops.mode, "sandbox");
  assert.equal(ops.awb, "SANDBOX-42");
  assert.equal(ops.actions.length, 1);
  const { created_at, ...booking } = ops.actions[0];
  assert.ok(created_at);
  assert.deepEqual(booking, {
    action: "reattempt", status: "accepted", booking_date: day.date, booking_slot: "afternoon",
  });
  sqlite.close();
});

test("an unavailable sandbox cannot silently start a simulation", async () => {
  const { request, sqlite } = setup();
  const result = await request("conversations", { reason: "FUTURE_DELIVERY_REQUESTED", mode: "sandbox" });
  assert.equal(result.status, 503);
  assert.match((await result.json()).error, /select Simulated TMS/i);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM demo_sessions").get()?.count, 0);
  sqlite.close();
});

test("guided demos can start without a saved preference and reveal confirmation only after a proposal", async () => {
  const { sqlite, request, start } = setup();
  const { path } = await start(false, "");
  const opened = await (await request(path)).json();
  assert.match(opened.messages[0].text, /Reply in English/);
  assert.equal(opened.awaitingConfirmation, false);
  const dates = bookingWindow(Date.now()).filter(({ sunday }) => !sunday).map(({ date }) => date);
  assert.deepEqual(opened.bookingPicker, { dates, date: null, slot: null, proposed: false });
  await request(`${path}/messages`, { text: "தமிழ்" });
  await request(`${path}/messages`, { text: `${dates[0]} மதியம் அனுப்புங்கள்.` });
  const proposed = await (await request(path)).json();
  assert.equal(proposed.language, "ta");
  assert.equal(proposed.awaitingConfirmation, true);
  assert.deepEqual(proposed.bookingPicker, { dates, date: dates[0], slot: "afternoon", proposed: true });
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM actions").get()?.count, 0);
  sqlite.close();
});
