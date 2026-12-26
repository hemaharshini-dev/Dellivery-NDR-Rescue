import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { D1Database, D1Statement } from "../src/db.ts";

export function createDatabase() {
  const sqlite = new DatabaseSync(":memory:");
  for (const file of ["0001_intake.sql", "0002_action_lease.sql", "0003_conversations.sql", "0004_opening_queue.sql",
    "0005_hosted_demo.sql", "0006_ops_queue.sql", "0007_evaluator_sessions.sql", "0008_poll_page_signatures.sql",
    "0009_shipment_outcomes.sql", "0010_sandbox_demo.sql", "0011_brand_policies.sql"]) {
    sqlite.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), "utf8"));
  }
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
        async all<T>() {
          return { results: statement.all(...values) as T[] };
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
