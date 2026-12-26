import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { customerMessage, openConversation, openQueuedConversations, sendDueReminders } from "../src/conversations.ts";
import type { ModelBinding } from "../src/inference.ts";
import { storeNdr } from "../src/intake.ts";
import { messagesFor, opening } from "../src/locale.ts";
import type { Language } from "../src/locale.ts";
import { TmsClient } from "../src/tms.ts";
import { createDatabase } from "./database.ts";

const now = Date.parse("2026-12-28T08:00:00+05:30");
const tenant = "test-tenant";
const testKey = "sandbox-key-for-tests";
const fixtures = readFileSync(new URL("../sample_conversations.jsonl", import.meta.url), "utf8")
  .trim().split("\n").map((line) => JSON.parse(line));

function setup(writeStatus?: () => number) {
  const { db, sqlite } = createDatabase();
  const writes: { action: string; payload: Record<string, unknown>; key: string | null }[] = [];
  const checkedPins: string[] = [];
  const client = new TmsClient({
    apiKey: testKey, reserveRequest: async () => {},
    fetch: async (input, init) => {
      const path = new URL(String(input)).pathname;
      const parts = path.split("/");
      if (parts[2] === "pincodes") {
        checkedPins.push(parts[3]);
        return Response.json({ serviceable: parts[3] === "411001" });
      }
      writes.push({ action: parts.at(-1)!, payload: JSON.parse(String(init?.body)),
        key: new Headers(init?.headers).get("Idempotency-Key") });
      const status = writeStatus?.() ?? 200;
      if (status !== 200) return new Response(null, { status });
      return Response.json({ status: "REATTEMPT_SCHEDULED" });
    },
  });

  async function add(reason: string, language: string | null, awb = "test-awb", phone = "+91 90000 01111") {
    await storeNdr(db, tenant, testKey, {
      awb, ndr_id: awb, brand: "Test", reason_code: reason, attempted_at: new Date(now).toISOString(),
      customer: { phone, preferred_language: language }, address: { city: "Pune" },
    });
    return openConversation(db, tenant, awb, now);
  }
  return { db, sqlite, client, writes, checkedPins, add };
}

for (const language of ["en", "hi", "hinglish", "ta"] as Language[]) {
  test(`confirmed booking uses the TMS exactly once for ${language}`, async () => {
    const { db, sqlite, client, writes, add } = setup();
    const fixture = fixtures.find((item) => item.language === language && item.gold.action === "reattempt");
    const conversation = await add(fixture.reason_code, null);
    assert.ok(conversation);
    assert.match(conversation.messages[0].text, /Hinglish/);
    const proposal = await customerMessage(db, client, undefined, tenant, conversation.id, fixture.customer_turns[0], now);
    assert.ok(proposal?.[0].text.startsWith(messagesFor(language).confirm));
    assert.equal(writes.length, 0);
    const receipt = await customerMessage(db, client, undefined, tenant, conversation.id, fixture.customer_turns[1], now);
    assert.ok(receipt?.[0].text.startsWith(messagesFor(language).booked));
    await customerMessage(db, client, undefined, tenant, conversation.id, fixture.customer_turns[1], now);
    assert.equal(writes.length, 1);
    assert.equal(writes[0].action, "reattempt");
    assert.equal(writes[0].payload.slot, fixture.gold.slot);
    assert.ok(writes[0].key);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM timeline WHERE event_type = 'action_result'").get()?.count, 1);
    sqlite.close();
  });
}

test("rejects Sunday, dates beyond the window, and unserviceable PINs before writing", async () => {
  const { db, sqlite, client, writes, checkedPins, add } = setup();
  const booking = await add("FUTURE_DELIVERY_REQUESTED", "en");
  assert.ok(booking);
  const saturday = Date.parse("2026-12-26T09:00:00+05:30");
  for (const reply of ["Tomorrow afternoon", "Sunday morning", "2027-01-02 evening"]) {
    const result = await customerMessage(db, client, undefined, tenant, booking.id, reply, saturday);
    assert.equal(result?.[0].text, messagesFor("en").badDate);
  }
  const address = await add("ADDRESS_ISSUE", "en", "address-awb");
  assert.ok(address);
  const invalid = await customerMessage(db, client, undefined, tenant, address.id, "Correct address: House 14, Hill Road, near Post Office, PIN 000000", now);
  assert.equal(invalid?.[0].text, messagesFor("en").badPin);
  const corrected = await customerMessage(db, client, undefined, tenant, address.id, "Sorry, 411001 hai", now);
  assert.ok(corrected?.[0].text.startsWith(messagesFor("en").confirm));
  assert.deepEqual(checkedPins, ["000000", "411001"]);
  assert.equal(writes.length, 0);
  await customerMessage(db, client, undefined, tenant, address.id, "Yes, correct", now);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].action, "address");
  assert.equal(writes[0].payload.pincode, "411001");
  sqlite.close();
});

test("rejects night and exact times without carrying a previous slot forward", async () => {
  const { db, sqlite, client, writes, add } = setup();
  const booking = await add("FUTURE_DELIVERY_REQUESTED", "en");
  assert.ok(booking);
  for (const [input, language] of [
    ["night 10 pm", "en"], ["kal raat 10 pm", "hinglish"], ["कल रात १० बजे", "hi"], ["நாளை இரவு ௧௦ மணி", "ta"],
  ] as [string, Language][]) {
    const result = await customerMessage(db, client, undefined, tenant, booking.id, input, now);
    assert.equal(result?.[0].text, messagesFor(language).badSlot);
  }
  const proposal = await customerMessage(db, client, undefined, tenant, booking.id, "Tomorrow afternoon", now);
  assert.match(proposal?.[0].text ?? "", /Please confirm/u);
  for (const input of ["tomorrow evening at 10 p.m.", "22:00"]) {
    const result = await customerMessage(db, client, undefined, tenant, booking.id, input, now);
    assert.equal(result?.[0].text, messagesFor("en").badSlot);
  }
  await customerMessage(db, client, undefined, tenant, booking.id, "Yes, correct", now);
  assert.equal(writes.length, 0);
  const replacement = await customerMessage(db, client, undefined, tenant, booking.id, "Tomorrow morning", now);
  assert.match(replacement?.[0].text ?? "", /Please confirm: .*morning/u);
  await customerMessage(db, client, undefined, tenant, booking.id, "Yes, correct", now);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].payload.slot, "morning");
  sqlite.close();
});

test("leaves a rejected-by-outage booking pending and uses the original key when retried", async () => {
  let httpStatus = 500;
  const { db, sqlite, client, writes, add } = setup(() => httpStatus);
  const chat = await add("FUTURE_DELIVERY_REQUESTED", "en");
  assert.ok(chat);
  await customerMessage(db, client, undefined, tenant, chat.id, "Tomorrow afternoon", now);
  const pending = await customerMessage(db, client, undefined, tenant, chat.id, "Yes, correct", now);
  assert.equal(pending?.[0].text, messagesFor("en").pending);
  assert.equal(sqlite.prepare("SELECT status FROM actions").get()?.status, "pending");
  assert.equal(sqlite.prepare("SELECT detail FROM timeline WHERE event_type = 'action_pending'").get()?.detail, "HTTP 500");
  httpStatus = 200;
  const recovered = await customerMessage(db, client, undefined, tenant, chat.id, "Yes, correct", now);
  assert.ok(recovered?.[0].text.startsWith(messagesFor("en").booked));
  assert.equal(sqlite.prepare("SELECT status FROM actions").get()?.status, "accepted");
  assert.equal(new Set(writes.map((write) => write.key)).size, 1);
  sqlite.close();
});

test("scheduled intake opens a new chat once and clears it from the opening queue", async () => {
  const { db, sqlite } = setup();
  await storeNdr(db, tenant, testKey, {
    ndr_id: "queued", awb: "queued", brand: "Test", reason_code: "COD_NOT_READY", attempted_at: new Date(now).toISOString(),
    customer: { phone: "9000003333", preferred_language: "en" },
  });
  await openQueuedConversations(db, tenant, now);
  await openQueuedConversations(db, tenant, now);
  assert.equal(sqlite.prepare("SELECT opening_pending FROM ndrs WHERE ndr_id='queued'").get()?.opening_pending, 0);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM messages").get()?.count, 1);
  sqlite.close();
});

test("requires confirmation before prepaid or return and rejects prohibited promises", async () => {
  const { db, sqlite, client, writes, add } = setup();
  const prepaid = await add("COD_NOT_READY", "hi");
  assert.ok(prepaid);
  const policy = await customerMessage(db, client, undefined, tenant, prepaid.id, "छूट दो तो ले लूँगा।", now);
  assert.equal(policy?.[0].text, messagesFor("hi").policy);
  await customerMessage(db, client, undefined, tenant, prepaid.id, "क्या मैं ऑनलाइन भुगतान कर सकता हूँ?", now);
  assert.equal(writes.length, 0);
  await customerMessage(db, client, undefined, tenant, prepaid.id, "हाँ, सही है", now);
  const refusal = await add("CUSTOMER_REFUSED", "ta", "return-awb");
  assert.ok(refusal);
  await customerMessage(db, client, undefined, tenant, refusal.id, "நான் இதை ஆர்டர் செய்யவில்லை. ரத்து செய்யுங்கள்.", now);
  assert.equal(writes.length, 1);
  await customerMessage(db, client, undefined, tenant, refusal.id, "ஆம், சரி", now);
  assert.deepEqual(writes.map(({ action }) => action), ["payment-mode", "rto"]);
  sqlite.close();
});

test("records one reminder, hands off after 30 more minutes, and suppresses outreach after a reply", async () => {
  const { db, sqlite, client, writes, add } = setup();
  const quiet = await add("CUSTOMER_NOT_REACHABLE", "en");
  const replied = await add("CUSTOMER_NOT_REACHABLE", "en", "reply-awb");
  assert.ok(quiet && replied);
  const other = await customerMessage(db, client, undefined, tenant, replied.id, "What is the cricket score today?", now + 1000);
  assert.equal(other?.[0].text, messagesFor("en").redirect);
  const after30 = now + 30 * 60_000;
  await sendDueReminders(db, tenant, after30 - 1);
  await sendDueReminders(db, tenant, after30);
  await sendDueReminders(db, tenant, after30);
  await sendDueReminders(db, tenant, now + 60 * 60_000);
  assert.equal(sqlite.prepare("SELECT status FROM conversations WHERE id = ?").get(quiet.id)?.status, "handoff");
  assert.equal(sqlite.prepare("SELECT status FROM conversations WHERE id = ?").get(replied.id)?.status, "open");
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM timeline WHERE event_type = 'reminder'").get()?.count, 1);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM timeline WHERE event_type = 'ops_handoff'").get()?.count, 1);
  assert.equal(writes.length, 0);
  sqlite.close();
});

test("honors STOP on future NDRs for the same customer even with different phone formatting", async () => {
  const { db, sqlite, client, writes, add } = setup();
  const first = await add("COD_NOT_READY", "en");
  assert.ok(first);
  const stop = await customerMessage(db, client, undefined, tenant, first.id, "STOP", now);
  assert.equal(stop?.[0].text, messagesFor("en").stop);
  assert.deepEqual(await customerMessage(db, client, undefined, tenant, first.id, "STOP", now), []);
  assert.equal(await add("CUSTOMER_NOT_REACHABLE", "hi", "second-awb", "9000001111"), null);
  await openQueuedConversations(db, tenant, now);
  await sendDueReminders(db, tenant, now + 60 * 60_000);
  assert.deepEqual(writes.map(({ action }) => action), ["opt-out"]);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM conversations").get()?.count, 1);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM messages WHERE sender = 'agent'").get()?.count, 2);
  sqlite.close();
});

test("model sees only intent labels even when a customer message contains personal details", async () => {
  const { db, sqlite, client, writes, add } = setup();
  const conversation = await add("COD_NOT_READY", "en");
  assert.ok(conversation);
  let observed = "";
  const ai: ModelBinding = { async run(_model, input) { observed = JSON.stringify(input); return { response: '{"intent":"prepaid"}' }; } };
  const reply = await customerMessage(db, client, ai, tenant, conversation.id,
    "Please deliver again or send a payment link. Alex Example, 123 Pine Street, phone 9000001111.", now);
  assert.equal(reply?.[0].text, messagesFor("en").prepaid);
  assert.match(observed, /prepaid/u);
  assert.doesNotMatch(observed, /Alex|Pine|9000001111/u);
  assert.equal(writes.length, 0);
  const abuse = await customerMessage(db, client, ai, tenant, conversation.id, "Stop wasting my time, idiots", now);
  assert.equal(abuse?.[0].text, messagesFor("en").close);
  assert.equal(writes.length, 0);
  sqlite.close();
});

test("localized opening copy covers all failure reasons", () => {
  for (const language of ["en", "hi", "hinglish", "ta"] as Language[]) {
    const text = messagesFor(language);
    assert.equal(opening("COD_NOT_READY", language), text.paymentOpen);
    assert.equal(opening("CUSTOMER_REFUSED", language), text.refusedOpen);
    assert.ok(opening("ADDRESS_ISSUE", language).startsWith(text.addressOpen));
    assert.ok(opening("FUTURE_DELIVERY_REQUESTED", language).includes(text.schedule));
    assert.ok(opening("CUSTOMER_NOT_REACHABLE", language).includes(text.schedule));
  }
});
