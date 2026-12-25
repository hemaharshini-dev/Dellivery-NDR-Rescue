import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { confirmAction } from "../src/actions.ts";
import type { D1Database, D1Statement } from "../src/db.ts";
import { pollOpenNdrs } from "../src/intake.ts";
import { TmsClient } from "../src/tms.ts";

function createDatabase() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(readFileSync(new URL("../migrations/0001_intake.sql", import.meta.url), "utf8"));
  sqlite.exec(readFileSync(new URL("../migrations/0002_action_lease.sql", import.meta.url), "utf8"));
  const db: D1Database = {
    prepare(sql) {
      const statement = sqlite.prepare(sql);
      let values: (string | number | null)[] = [];
      const bound: D1Statement = {
        bind(...bindings) {
          values = bindings;
          return bound;
        },
        async first<T>() {
          return (statement.get(...values) as T | undefined) ?? null;
        },
        async run() {
          statement.run(...values);
          return { success: true };
        },
      };
      return bound;
    },
    async batch(statements) {
      sqlite.exec("BEGIN");
      try {
        const results = [];
        for (const statement of statements) results.push(await statement.run());
        sqlite.exec("COMMIT");
        return results;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  };
  return { db, sqlite };
}

test("resumes a 40-page feed and deduplicates a complete second pass", async () => {
  const { db, sqlite } = createDatabase();
  const events = readFileSync(new URL("../ndr_events.jsonl", import.meta.url), "utf8")
    .trim().split("\n").map((entry) => JSON.parse(entry));
  const visited: number[] = [];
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

  for (let run = 0; run < 16; run++) await pollOpenNdrs(db, "tenant", client);
  assert.deepEqual(visited, [...Array(80)].map((_, index) => index % 40 + 1));
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS total FROM ndrs").get()?.total, 2_000);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS total FROM timeline").get()?.total, 2_000);
  assert.equal(sqlite.prepare("SELECT next_page FROM poll_state").get()?.next_page, 1);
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
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS total FROM timeline").get()?.total, 2);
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
