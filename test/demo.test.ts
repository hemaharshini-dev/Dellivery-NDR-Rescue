import assert from "node:assert/strict";
import test from "node:test";
import { handleDemo } from "../src/demo.ts";
import { bookingWindow } from "../src/customer-input.ts";
import { createDatabase } from "./database.ts";

function setup() {
  const { db, sqlite } = createDatabase();
  async function request(path: string, body?: object, token?: string) {
    return handleDemo(new Request("https://demo.example/api/demo/" + path, {
      method: body ? "POST" : "GET",
      headers: {
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body && JSON.stringify(body),
    }), db);
  }
  async function start(failWrites = false) {
    const response = await request("conversations", {
      reason: "FUTURE_DELIVERY_REQUESTED", language: "en", failWrites,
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
