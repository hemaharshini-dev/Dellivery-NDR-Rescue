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
        return Response.json({ serviceable: ["411001", "400021"].includes(parts[3]) });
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

test("the fallback menu accepts its own option wording without writing to the TMS", async () => {
  const { db, sqlite, client, writes, add } = setup();
  const copy = messagesFor("en");
  for (const [choice, expected] of [
    ["new slot", copy.schedule],
    ["address update", copy.addressLine],
    ["online payment", copy.prepaid],
    ["a return", copy.rto],
  ]) {
    const chat = await add("CUSTOMER_NOT_REACHABLE", "en", choice);
    assert.ok(chat);
    const send = (text: string) => customerMessage(db, client, undefined, tenant, chat.id, text, now);
    assert.equal((await send("weather"))?.[0].text, copy.redirect);
    assert.equal((await send(choice))?.[0].text, expected);
  }
  assert.deepEqual(writes, []);
  sqlite.close();
});

test("reads day-first dates and applies the same booking rules as ISO dates", async () => {
  const { db, sqlite, client, writes, add } = setup();
  const chat = await add("CUSTOMER_NOT_REACHABLE", "en");
  assert.ok(chat);
  const saturday = Date.parse("2026-12-26T09:00:00+05:30");
  const send = (text: string) => customerMessage(db, client, undefined, tenant, chat.id, text, saturday);
  assert.equal((await send("27/12/2026 evening"))?.[0].text, messagesFor("en").badDate);
  assert.equal((await send("31/02/2026 evening"))?.[0].text, messagesFor("en").badDate);
  assert.equal((await send("28/12/2026 evening"))?.[0].text, "Please confirm: 2026-12-28, evening.");
  assert.equal((await send("29-12-2026 morning"))?.[0].text, "Please confirm: 2026-12-29, morning.");
  assert.deepEqual(writes, []);
  sqlite.close();
});

for (const [language, initial, dateCorrection, slotCorrection, confirm] of [
  ["en", "2026-12-29 evening", "30th Dec 2026", "Morning instead", "Yes, correct"],
  ["hi", "२९/१२/२०२६ शाम", "३०-१२-२०२६", "सुबह", "हाँ, सही है"],
  ["hinglish", "Kal shaam", "30/12/2026", "Subah", "Haan sahi hai"],
  ["ta", "௨௯/௧௨/௨௦௨௬ மாலை", "நாளை மறுநாள்", "காலை", "ஆம், சரி"],
] as const) {
  test(`date and slot corrections preserve the other field in ${language}`, async () => {
    const { db, sqlite, client, writes, add } = setup();
    const chat = await add("FUTURE_DELIVERY_REQUESTED", language);
    assert.ok(chat);
    const send = (text: string) => customerMessage(db, client, undefined, tenant, chat.id, text, now);
    const localized = messagesFor(language);
    assert.equal((await send(initial))?.[0].text, `${localized.confirm} 2026-12-29, ${localized.slots.evening}.`);
    assert.equal((await send(dateCorrection))?.[0].text, `${localized.confirm} 2026-12-30, ${localized.slots.evening}.`);
    assert.equal((await send(slotCorrection))?.[0].text, `${localized.confirm} 2026-12-30, ${localized.slots.morning}.`);
    assert.deepEqual(writes, []);
    await send(confirm);
    await send(confirm);
    assert.deepEqual(writes.map(({ action, payload }) => [action, payload.date, payload.slot]), [
      ["reattempt", "2026-12-30", "morning"],
    ]);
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

test("asks only for a nearby landmark after a comma-delimited address and keeps the other fields", async () => {
  const { db, sqlite, client, writes, checkedPins, add } = setup();
  const chat = await add("ADDRESS_ISSUE", "en");
  assert.ok(chat);
  const send = (text: string) => customerMessage(db, client, undefined, tenant, chat.id, text, now);

  const followup = await send("H-305/A, Sample Residency, Fort, Mumbai, 400021");
  assert.equal(followup?.[0].text, messagesFor("en").addressLandmark);
  const vague = await send("a lake");
  assert.equal(vague?.[0].text, messagesFor("en").addressSpecificLandmark);
  assert.deepEqual(checkedPins, []);
  const proposal = await send("Central Library");
  assert.equal(proposal?.[0].text, [
    "Please confirm:", "Address: H-305/A, Sample Residency, Fort", "Landmark: Central Library", "City: Mumbai", "PIN: 400021",
  ].join("\n"));
  assert.deepEqual(checkedPins, ["400021"]);
  assert.deepEqual(writes, []);
  await send("Yes, correct");
  assert.equal(writes.length, 1);
  assert.equal(writes[0].action, "address");
  assert.deepEqual(writes[0].payload, {
    line1: "H-305/A, Sample Residency, Fort", landmark: "Central Library", city: "Mumbai", pincode: "400021",
  });
  sqlite.close();
});

test("hands off an address when the customer cannot provide a landmark", async () => {
  const { db, sqlite, client, writes, checkedPins, add } = setup();
  const chat = await add("ADDRESS_ISSUE", "en");
  assert.ok(chat);
  const send = (text: string) => customerMessage(db, client, undefined, tenant, chat.id, text, now);

  await send("H-305/A, Sample Residency, Fort, Mumbai, 400021");
  const vague = await send("near a lake");
  assert.equal(vague?.[0].text, messagesFor("en").addressSpecificLandmark);
  const reply = await send("I can't give one");
  assert.equal(reply?.[0].text, messagesFor("en").handoff);
  const saved = sqlite.prepare("SELECT status, draft FROM conversations WHERE id = ?").get(chat.id);
  assert.equal(saved?.status, "handoff");
  assert.deepEqual(JSON.parse(String(saved?.draft)).fields, {
    line1: "H-305/A, Sample Residency, Fort", city: "Mumbai", pincode: "400021",
  });
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM timeline WHERE event_type = 'ops_handoff'").get()?.count, 1);
  assert.deepEqual(checkedPins, []);
  assert.deepEqual(writes, []);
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

test("Gemma gets only delivery words and app context, with likely address and contact details kept local", async () => {
  const { db, sqlite, client, writes, add } = setup();
  const conversation = await add("COD_NOT_READY", "en");
  assert.ok(conversation);
  const observed: string[] = [];
  const ai: ModelBinding = { async run(_model, input) { observed.push(JSON.stringify(input)); return { response: '{"intent":"prepaid"}' }; } };
  const reply = await customerMessage(db, client, ai, tenant, conversation.id,
    "Please deliver again or send a payment link. Alex Example.", now);
  assert.equal(reply?.[0].text, messagesFor("en").prepaid);
  assert.match(observed[0], /please deliver again or send a payment link \[redacted\]/u);
  assert.doesNotMatch(observed[0], /alex|example/iu);
  const privateDetails = await customerMessage(db, client, ai, tenant, conversation.id,
    "Please deliver again or send a payment link. Alex Example, 123 Pine Street, phone 9000001111.", now);
  assert.equal(privateDetails?.[0].text, messagesFor("en").change);
  assert.equal(observed.length, 1);
  assert.equal(writes.length, 0);
  const abuse = await customerMessage(db, client, ai, tenant, conversation.id, "Stop wasting my time, idiots", now);
  assert.equal(abuse?.[0].text, messagesFor("en").close);
  assert.equal(writes.length, 0);
  sqlite.close();
});

test("an AI slot suggestion preserves the date and a later correction still needs confirmation", async () => {
  const { db, sqlite, client, writes, add } = setup();
  const chat = await add("CUSTOMER_NOT_REACHABLE", "en");
  assert.ok(chat);
  let calls = 0;
  const ai: ModelBinding = { async run(_model, input) {
    calls++;
    assert.match(JSON.stringify(input), /after i get off work/u);
    assert.match(JSON.stringify(input), /hasDate.{1,4}true/u);
    return { response: '{"intent":"reattempt","slot":"evening","date":"2030-01-01","confirmed":true}' };
  } };
  const send = (text: string) => customerMessage(db, client, ai, tenant, chat.id, text, now);
  assert.equal((await send("Tomorrow please"))?.[0].text, messagesFor("en").pickSlot);
  assert.equal((await send("After I get off work"))?.[0].text, "Please confirm: 2026-12-29, evening.");
  assert.equal((await send("Actually, morning or afternoon"))?.[0].text, messagesFor("en").pickSlot);
  assert.equal((await send("Actually, make it morning"))?.[0].text, "Please confirm: 2026-12-29, morning.");
  assert.equal(calls, 1);
  assert.deepEqual(writes, []);
  await send("Yes, correct");
  assert.equal(writes.length, 1);
  assert.equal(writes[0].payload.date, "2026-12-29");
  assert.equal(writes[0].payload.slot, "morning");
  sqlite.close();
});

test("malformed inference keeps a known date and asks only for the slot", async () => {
  const { db, sqlite, client, writes, add } = setup();
  const chat = await add("CUSTOMER_NOT_REACHABLE", "en");
  assert.ok(chat);
  const ai: ModelBinding = { async run() { return { response: "unavailable" }; } };
  const send = (text: string) => customerMessage(db, client, ai, tenant, chat.id, text, now);
  await send("Tomorrow please");
  assert.equal((await send("After work"))?.[0].text, messagesFor("en").pickSlot);
  assert.equal((await send("Evening"))?.[0].text, "Please confirm: 2026-12-29, evening.");
  assert.deepEqual(writes, []);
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
