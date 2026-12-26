import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { confirmAction } from "../src/actions.ts";
import { pollOpenNdrs } from "../src/intake.ts";
import { TmsClient } from "../src/tms.ts";
import { createDatabase } from "./database.ts";

test("resumes a 40-page feed and deduplicates a complete second pass", async () => {
  const { db, sqlite } = createDatabase();
  const events = readFileSync(new URL("../ndr_events.jsonl", import.meta.url), "utf8")
    .trim().split("\n").map((entry) => JSON.parse(entry));
  const visited: number[] = [];
  let pageImports = 0;
  const countingDb = {
    ...db,
    prepare(sql: string) {
      if (sql.startsWith("INSERT INTO ndrs ")) pageImports++;
      return db.prepare(sql);
    },
  };
  const client = new TmsClient({
    apiKey: "fake-tenant",
    reserveRequest: async () => {},
    fetch: async (input) => {
      const url = new URL(String(input));
      const page = Number(url.searchParams.get("page"));
      visited.push(page);
      assert.equal(url.searchParams.get("per_page"), "50");
      const end = page * 50;
      return Response.json({ data: events.slice(end - 50, end), next_page: end < events.length ? page + 1 : null });
    },
  });

  for (let run = 0; run < 16; run++) await pollOpenNdrs(countingDb, "tenant", client, "fake-tenant");
  assert.deepEqual(visited, [...Array(80)].map((_, index) => index % 40 + 1));
  assert.equal(pageImports, 40);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS total FROM ndrs").get()?.total, 2_000);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS total FROM timeline").get()?.total, 2_000);
  assert.equal(sqlite.prepare("SELECT next_page FROM poll_state").get()?.next_page, 1);
  events[0] = { ...events[0], ndr_id: "new-event" };
  await pollOpenNdrs(countingDb, "tenant", client, "fake-tenant");
  assert.equal(pageImports, 41);
  assert.ok(sqlite.prepare("SELECT 1 FROM ndrs WHERE ndr_id = ?").get("new-event"));
  sqlite.close();
});

test("persists a confirmation and reuses its key after the TMS loses a successful response", async () => {
  const { db, sqlite } = createDatabase();
  const booked = new Set<string>();
  const observedKeys: string[] = [];
  let loseResponses = true;
  const client = new TmsClient({
    apiKey: "fake-tenant",
    reserveRequest: async () => {},
    fetch: async (_input, init) => {
      const key = new Headers(init?.headers).get("Idempotency-Key");
      assert.ok(key);
      booked.add(key);
      observedKeys.push(key);
      if (loseResponses) throw new Error("write succeeded, connection closed before response");
      return Response.json({ status: "REATTEMPT_SCHEDULED", timeline: [] });
    },
  });
  const confirmation = {
    tenant: "tenant",
    ndrId: "ndr",
    confirmationId: "customer-confirmation",
    awb: "123",
    action: "reattempt" as const,
    payload: { date: "2026-12-28", slot: "morning" },
  };

  assert.equal(await confirmAction(db, client, confirmation), "pending");
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS total FROM actions").get()?.total, 1);
  loseResponses = false;
  assert.equal(await confirmAction(db, client, confirmation), "accepted");
  assert.equal(await confirmAction(db, client, confirmation), "accepted");
  assert.equal(booked.size, 1);
  assert.equal(observedKeys.length, 5);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS total FROM timeline").get()?.total, 5);
  assert.equal(sqlite.prepare("SELECT detail FROM timeline WHERE event_type = 'action_pending'").get()?.detail, "connection");
  sqlite.close();
});

test("honors Retry-After and retries 5xx within the request budget", async () => {
  const reservations: (number | undefined)[] = [];
  const cooldowns: number[] = [];
  const replies = [
    new Response(null, { status: 429, headers: { "Retry-After": "3" } }),
    new Response(null, { status: 500 }),
    Response.json({ data: [], next_page: null }),
  ];
  const client = new TmsClient({
    apiKey: "fake-tenant",
    reserveRequest: async (time) => { reservations.push(time); },
    setCooldown: async (time) => { cooldowns.push(time); },
    now: () => 10_000,
    fetch: async () => replies.shift()!,
  });
  assert.deepEqual(await client.openNdrs(1), { data: [], next_page: null });
  assert.deepEqual(reservations, [undefined, 13_000, 11_000]);
  assert.deepEqual(cooldowns, [13_000]);
});

test("overlapping confirmations share one in-flight write", async () => {
  const { db, sqlite } = createDatabase();
  const sent = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let writes = 0;
  const client = new TmsClient({
    apiKey: "fake-tenant",
    reserveRequest: async () => {},
    fetch: async () => {
      writes++;
      sent.resolve();
      await release.promise;
      return Response.json({ status: "REATTEMPT_SCHEDULED", timeline: [] });
    },
  });
  const confirmation = {
    tenant: "tenant", ndrId: "ndr", confirmationId: "confirmation",
    awb: "123", action: "reattempt" as const, payload: { date: "2026-12-28", slot: "morning" },
  };

  const first = confirmAction(db, client, confirmation);
  await sent.promise;
  assert.equal(await confirmAction(db, client, confirmation), "pending");
  release.resolve();
  assert.equal(await first, "accepted");
  assert.equal(writes, 1);
  sqlite.close();
});
