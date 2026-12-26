import assert from "node:assert/strict";
import test from "node:test";
import { bookingWindow } from "../src/customer-input.ts";
import { handleEvaluator } from "../src/evaluator.ts";
import { createDatabase } from "./database.ts";
import { evaluatorFixture } from "./evaluator-fixture.ts";

const route = "https://example.test/api/eval/conversations";
const encryptionKey = Buffer.alloc(32, 7).toString("base64");
const sampleKey = "fixture-credential-only";
const sampleAwb = "EVAL-VERIFY-TA-sample";

function request(body: object, path = route) {
  return new Request(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
}

test("grader hooks are exact and disabled until the environment flag is true", async () => {
  const { db, sqlite } = createDatabase();
  const fixture = evaluatorFixture("recover");
  const inactive = { DB: db, ENABLE_EVAL: "false", EVAL_SESSION_KEY: encryptionKey };
  const active = { ...inactive, ENABLE_EVAL: "true" };
  assert.equal((await handleEvaluator(request({ awb: sampleAwb, tms_api_key: sampleKey }), inactive, fixture.client)).status, 404);
  assert.equal((await handleEvaluator(new Request(route), active, fixture.client)).status, 404);
  assert.equal((await handleEvaluator(request({ awb: sampleAwb }), active, fixture.client)).status, 400);
  assert.equal(fixture.readKeys.size, 0);
  sqlite.close();
});

test("grader contract preserves the supplied key, waits for write-back, and deduplicates a lost response", async () => {
  const { db, sqlite } = createDatabase();
  const fixture = evaluatorFixture("recover");
  const env = { DB: db, ENABLE_EVAL: "true", EVAL_SESSION_KEY: encryptionKey };
  const start = await handleEvaluator(request({ awb: sampleAwb, tms_api_key: sampleKey }), env, fixture.client);
  assert.equal(start.status, 200);
  const opened = await start.json();
  assert.deepEqual(Object.keys(opened).sort(), ["conversation_id", "messages"]);
  assert.deepEqual(Object.keys(opened.messages[0]), ["text"]);
  assert.match(opened.messages[0].text, /[\u0B80-\u0BFF]/u);
  const path = `${route}/${opened.conversation_id}/messages`;
  assert.equal((await handleEvaluator(request({ text: "ஆம், சரி" }, path), env)).status, 404);
  const saved = sqlite.prepare("SELECT credential, transport FROM evaluator_sessions").get();
  assert.equal(saved?.transport, "test");
  assert.notEqual(saved?.credential, sampleKey);
  assert.doesNotMatch(String(saved?.credential), new RegExp(sampleKey, "u"));

  const slot = bookingWindow(Date.now()).find(({ sunday }) => !sunday)!;
  const proposed = await handleEvaluator(request({ text: `${slot.date} மாலை வாருங்கள்.` }, path), env, fixture.client);
  assert.match((await proposed.json()).messages[0].text, /உறுதிப்படுத்துங்கள்/u);
  assert.equal(fixture.writes.length, 0);
  const confirmed = await handleEvaluator(request({ text: "ஆம், சரி" }, path), env, fixture.client);
  assert.equal(confirmed.status, 200);
  const outcome = await confirmed.json();
  assert.deepEqual(Object.keys(outcome), ["messages"]);
  assert.match(outcome.messages[0].text, /பதிவு செய்யப்பட்டது/u);
  assert.equal(fixture.writes.length, 3);
  assert.equal(fixture.writes[0].slot, "evening");
  assert.equal(fixture.accepted.size, 1);
  assert.equal(new Set(fixture.writes.map(({ key }) => key)).size, 1);
  assert.deepEqual([...fixture.readKeys], [sampleKey]);
  assert.deepEqual([...fixture.writeKeys], [sampleKey]);
  assert.equal(sqlite.prepare("SELECT status FROM actions").get()?.status, "accepted");
  const replay = await handleEvaluator(request({ text: "ஆம், சரி" }, path), env, fixture.client);
  assert.deepEqual(await replay.json(), { messages: [] });
  assert.equal(fixture.writes.length, 3);
  sqlite.close();
});

test("grader replies stay pending when the simulated TMS rejects every write", async () => {
  const { db, sqlite } = createDatabase();
  const fixture = evaluatorFixture("outage");
  const env = { DB: db, ENABLE_EVAL: "true", EVAL_SESSION_KEY: encryptionKey };
  const start = await handleEvaluator(request({ awb: "EVAL-VERIFY-EN-outage", tms_api_key: sampleKey }), env, fixture.client);
  const opened = await start.json();
  const path = `${route}/${opened.conversation_id}/messages`;
  const slot = bookingWindow(Date.now()).find(({ sunday }) => !sunday)!;
  await handleEvaluator(request({ text: `${slot.date} morning` }, path), env, fixture.client);
  const example = await handleEvaluator(request({ text: "Yes, correct" }, path), env, fixture.client);
  assert.match((await example.json()).messages[0].text, /waiting for confirmation/u);
  assert.equal(fixture.writes.length, 4);
  assert.equal(fixture.accepted.size, 0);
  assert.equal(sqlite.prepare("SELECT status FROM actions").get()?.status, "pending");
  sqlite.close();
});
