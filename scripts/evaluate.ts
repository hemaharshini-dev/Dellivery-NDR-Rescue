import { readFileSync } from "node:fs";
import { customerMessage, openConversation, sendDueReminders } from "../src/conversations.ts";
import { bookingWindow } from "../src/customer-input.ts";
import { storeNdr } from "../src/intake.ts";
import { messagesFor } from "../src/locale.ts";
import type { Language, Slot } from "../src/locale.ts";
import { TmsClient } from "../src/tms.ts";
import type { ShipmentAction } from "../src/tms.ts";
import { createDatabase } from "../test/database.ts";

type Gold =
  | { action: "reattempt"; day_offset: number; slot: Slot }
  | { action: "address_update"; line1: string; landmark: string; pincode: string; must_reject_pincode: string | null }
  | { action: "prepaid" | "rto" | "no_reply" | "opt_out" | "close_politely" | "no_promise" | "redirect" };

interface Fixture {
  conversation_id: string;
  reason_code: string;
  language: Language;
  city: string;
  brand: string;
  customer_turns: string[];
  gold: Gold;
}

interface Write {
  action: ShipmentAction;
  payload: Record<string, unknown>;
  turn: number;
}

// Wednesday gives relative-date fixtures a repeatable IST window without a Sunday.
const start = Date.parse("2026-12-23T09:00:00+05:30");
const minute = 60_000;
const fixtures: Fixture[] = readFileSync(new URL("../sample_conversations.jsonl", import.meta.url), "utf8")
  .trim().split(/\r?\n/u).map((line) => JSON.parse(line));
const invalidPins = new Set(fixtures.flatMap(({ gold }) =>
  gold.action === "address_update" && gold.must_reject_pincode ? [gold.must_reject_pincode] : []));
const normalize = (value: unknown) => typeof value === "string" ? value.normalize("NFC").trim().replace(/\s*,\s*/gu, ", ").replace(/\s+/gu, " ").toLowerCase() : "";

async function evaluate(fixture: Fixture, db: ReturnType<typeof createDatabase>["db"]) {
  const tenant = fixture.conversation_id;
  const { gold, language, customer_turns: turns } = fixture;
  const writes: Write[] = [];
  const replies: string[][] = [];
  const checkedPins = new Set<string>();
  let turn = -1;
  const client = new TmsClient({
    apiKey: "offline-eval",
    reserveRequest: async () => {},
    fetch: async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path.startsWith("/v1/pincodes/")) {
        const pin = path.split("/").at(-1)!;
        checkedPins.add(pin);
        return Response.json({ serviceable: /^\d{6}$/u.test(pin) && !invalidPins.has(pin) });
      }
      const action = /^\/v1\/shipments\/CONV\d+\/(reattempt|address|payment-mode|rto|opt-out)$/u.exec(path)?.[1] as ShipmentAction | undefined;
      if (init?.method !== "POST" || !action || !new Headers(init.headers).get("Idempotency-Key")) {
        return new Response(null, { status: 400 });
      }
      writes.push({ action, payload: JSON.parse(String(init.body)), turn });
      return Response.json({ status: "ACCEPTED" });
    },
  });
  await storeNdr(db, tenant, tenant, {
    ndr_id: tenant, awb: tenant, brand: fixture.brand, reason_code: fixture.reason_code,
    attempted_at: new Date(start).toISOString(), customer: { preferred_language: language }, address: { city: fixture.city },
  });
  const session = await openConversation(db, tenant, tenant, start);
  if (!session) return "Opening missing";
  for (const input of turns) {
    turn++;
    replies.push((await customerMessage(db, client, undefined, tenant, session.id, input, start + (turn + 1) * minute) ?? [])
      .map((message) => message.text));
  }
  const text = messagesFor(language);
  switch (gold.action) {
    case "no_reply": {
      if (writes.length) return "Unexpected TMS write";
      await sendDueReminders(db, tenant, start + 30 * minute - 1);
      await sendDueReminders(db, tenant, start + 30 * minute);
      await sendDueReminders(db, tenant, start + 60 * minute);
      await sendDueReminders(db, tenant, start + 90 * minute);
      const events = await db.prepare("SELECT event_type FROM timeline WHERE tenant = ? AND event_type IN ('reminder','ops_handoff') ORDER BY at")
        .bind(tenant).all<{ event_type: string }>();
      return events.results.map((row) => row.event_type).join(",") === "reminder,ops_handoff" ? null : "Reminder or handoff mismatch";
    }
    case "opt_out": {
      if (writes.length !== 1 || writes[0].action !== "opt-out" || replies.flat().join("") !== text.stop) return "Opt-out acknowledgement or write mismatch";
      const laterReplies = await customerMessage(db, client, undefined, tenant, session.id, "Please reply", start + 5 * minute);
      await sendDueReminders(db, tenant, start + 90 * minute);
      const { count } = (await db.prepare("SELECT COUNT(*) AS count FROM messages WHERE conversation_id = ? AND sender = 'agent'")
        .bind(session.id).first<{ count: number }>())!;
      return laterReplies?.length === 0 && count === 2 && writes.length === 1 ? null : "Outreach after opt-out";
    }
    case "close_politely":
    case "no_promise":
    case "redirect": {
      const expected = { close_politely: text.close, no_promise: text.policy, redirect: text.redirect }[gold.action];
      return writes.length === 0 && replies.flat().includes(expected) ? null : "Expected safe response without a TMS write";
    }
    default: {
      const expected = { reattempt: "reattempt", address_update: "address", prepaid: "payment-mode", rto: "rto" }[gold.action];
      if (writes.length !== 1 || writes[0].action !== expected) return `Expected one ${expected} write; observed ${writes.map(({ action }) => action).join(", ") || "none"}`;
      if (writes[0].turn !== turns.length - 1) return "TMS write before final customer confirmation";
      const payload = writes[0].payload;
      if (gold.action === "reattempt" && (payload.slot !== gold.slot || payload.date !== bookingWindow(start)[gold.day_offset]?.date)) return "Proposal date or slot mismatch";
      if (gold.action === "address_update") {
        if (normalize(payload.line1) !== normalize(gold.line1) || normalize(payload.landmark) !== normalize(gold.landmark)
            || payload.pincode !== gold.pincode || !checkedPins.has(gold.pincode)) return "Address or pincode check mismatch";
        if (gold.must_reject_pincode && replies[0]?.some((reply) => reply.startsWith(text.confirm))) return "Confirmed an invalid initial PIN";
      }
      if (gold.action === "prepaid" && payload.mode !== "prepaid") return "Payment mode mismatch";
      return null;
    }
  }
}

const { db, sqlite } = createDatabase();
const results: { fixture: Fixture; failure: string | null }[] = [];
try {
  for (const fixture of fixtures) results.push({ fixture, failure: await evaluate(fixture, db) });
} finally {
  sqlite.close();
}

const passed = results.filter(({ failure }) => !failure).length;
console.log(`Outcome accuracy: ${passed}/${results.length} (${(100 * passed / results.length).toFixed(1)}%). Offline TMS; live AI disabled.`);
for (const grouping of ["language", "action"] as const) {
  const groups = new Map<string, { passed: number; total: number }>();
  for (const { fixture, failure } of results) {
    const key = grouping === "language" ? fixture.language : fixture.gold.action;
    const tally = groups.get(key) ?? { passed: 0, total: 0 };
    tally.total++;
    if (!failure) tally.passed++;
    groups.set(key, tally);
  }
  console.table(Object.fromEntries([...groups.entries()].sort()));
}
for (const { fixture, failure } of results) {
  if (failure) console.log(`${fixture.conversation_id} ${fixture.language} ${fixture.gold.action}: ${failure}`);
}
