import { bookingPicker, ConversationBusy, customerMessage, openConversation, sendDueReminders } from "./conversations.ts";
import { readShipmentActions } from "./actions.ts";
import type { D1Database } from "./db.ts";
import { createTmsClient, storeNdr, tenantForKey } from "./intake.ts";
import type { ModelBinding } from "./inference.ts";
import { preferredLanguage } from "./locale.ts";
import { operatorTurn, opsJson as json } from "./operator.ts";
import { TmsClient, TmsError } from "./tms.ts";
import type { NdrEvent } from "./tms.ts";

const reasons = [
  "CUSTOMER_NOT_REACHABLE", "FUTURE_DELIVERY_REQUESTED", "ADDRESS_ISSUE", "COD_NOT_READY", "CUSTOMER_REFUSED",
];

interface DemoSession {
  tenant: string;
  ndr_id: string;
  awb: string;
  status: string;
  language: string;
  awaiting_confirmation: string | null;
  draft: string | null;
  owner: string;
  reason_code: string;
  operator_digest: string;
  fail_writes: number;
  sandbox_scope: string | null;
}

function simulatedTms(failWrites: boolean): TmsClient {
  return new TmsClient({
    apiKey: "isolated-demo",
    reserveRequest: async () => {},
    // Supplying this transport keeps demo actions out of the organizer's TMS.
    fetch: async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path.startsWith("/v1/pincodes/")) return Response.json({ serviceable: path.endsWith("/411001") });
      if (init?.method !== "POST" || !/^\/v1\/shipments\/DEMO-[a-f0-9-]+\/(reattempt|address|payment-mode|rto|opt-out)$/u.test(path)) {
        return new Response(null, { status: 404 });
      }
      return failWrites ? new Response(null, { status: 500 }) : Response.json({ status: "ACCEPTED" });
    },
  });
}

async function demoSession(db: D1Database, id: string): Promise<DemoSession | null> {
  return db.prepare(`SELECT c.tenant, c.ndr_id, c.status, c.language, c.draft, json_extract(c.draft, '$.confirmation') AS awaiting_confirmation,
    n.awb, n.owner, n.reason_code,
    d.operator_digest, d.fail_writes, d.sandbox_scope
    FROM conversations c JOIN demo_sessions d ON d.tenant = c.tenant
    JOIN ndrs n ON n.tenant = c.tenant AND n.ndr_id = c.ndr_id
    WHERE c.id = ?`).bind(id).first<DemoSession>();
}

async function startDemo(db: D1Database, request: Request, sandboxKey?: string): Promise<Response> {
  const input = await request.json().catch(() => null) as { reason?: unknown; language?: unknown; failWrites?: unknown; mode?: unknown } | null;
  if (!input || typeof input.reason !== "string" || !reasons.includes(input.reason)) return json({ error: "Choose a scenario." }, 400);
  if (input.mode !== undefined && input.mode !== "sandbox" && input.mode !== "simulation") {
    return json({ error: "Choose a TMS mode." }, 400);
  }
  const useSandbox = input.mode === "sandbox";
  if (useSandbox && !sandboxKey) return json({ error: "The organizer sandbox is unavailable. Select Simulated TMS to continue." }, 503);
  const sandboxScope = useSandbox && sandboxKey ? await tenantForKey(sandboxKey) : null;
  const ref = crypto.randomUUID();
  const tenant = `demo:${ref}`;
  const token = crypto.randomUUID();
  const now = new Date().toISOString();
  // Protect the free-tier deployment from an unlimited public demo queue.
  const created = await db.prepare(`INSERT INTO demo_sessions (tenant, operator_digest, fail_writes, created_at, sandbox_scope)
    SELECT ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM demo_sessions WHERE created_at >= ?) < 150 RETURNING tenant`)
    .bind(tenant, await tenantForKey(token), !useSandbox && input.failWrites === true ? 1 : 0, now, sandboxScope, now.slice(0, 10)).first();
  if (!created) return json({ error: "Today’s demo limit has been reached." }, 429);
  const language = input.language === "" || input.language === null
    ? null : preferredLanguage(typeof input.language === "string" ? input.language : null) ?? "en";
  let event: NdrEvent;
  if (sandboxScope && sandboxKey) {
    const client = createTmsClient(db, sandboxScope, sandboxKey);
    try {
      const fresh = await client.createTestNdr(input.reason, language ?? "en", ref);
      const found = typeof fresh.awb === "string" && fresh.awb ? await client.ndrForAwb(fresh.awb) : undefined;
      if (!found) return json({ error: "The sandbox shipment could not be read. Try again or select Simulated TMS." }, 503);
      event = { ...found, customer: { preferred_language: language } };
    } catch (error) {
      if (!(error instanceof TmsError)) throw error;
      return json({ error: "The organizer sandbox could not start this demo. Try again or select Simulated TMS." }, 503);
    }
  } else {
    event = {
      ndr_id: ref, awb: `DEMO-${ref}`, brand: "Demo shipment", reason_code: input.reason, attempted_at: now,
      customer: { preferred_language: language }, address: { city: "Pune" },
    };
  }
  await storeNdr(db, tenant, tenant, event);
  const conversation = await openConversation(db, tenant, event.ndr_id);
  if (!conversation) return json({ error: "The demo could not be started." }, 503);
  return json({ id: conversation.id, operatorToken: token, mode: useSandbox ? "sandbox" : "simulation" }, 201);
}

async function snapshot(db: D1Database, id: string, state: DemoSession, ops: boolean): Promise<Response> {
  const { results: messages } = await db.prepare(
    "SELECT id, sender, text, at FROM messages WHERE conversation_id = ? ORDER BY at, rowid LIMIT 120",
  ).bind(id).all();
  const summary = { messages, status: state.status, owner: state.owner, failWrites: Boolean(state.fail_writes),
    reason: state.reason_code, language: state.language, awaitingConfirmation: Boolean(state.awaiting_confirmation),
    bookingPicker: bookingPicker(state, state.reason_code === "FUTURE_DELIVERY_REQUESTED"),
    mode: state.sandbox_scope ? "sandbox" : "simulation" };
  if (!ops) return json(summary);
  const [{ results: timeline }, { results: actions }] = await Promise.all([
    db.prepare(`SELECT event_type, at, detail FROM timeline WHERE tenant = ? AND ndr_id = ?
      ORDER BY at DESC, rowid DESC LIMIT 140`).bind(state.tenant, state.ndr_id).all(),
    readShipmentActions(db, state.tenant, state.ndr_id),
  ]);
  return json({ ...summary, awb: state.awb, timeline: timeline.reverse(), actions: actions.reverse() });
}

export async function handleDemo(request: Request, db: D1Database, sandboxKey?: string, model?: ModelBinding): Promise<Response> {
  const path = new URL(request.url).pathname;
  if (path === "/api/demo/conversations" && request.method === "POST") return startDemo(db, request, sandboxKey);
  const match = /^\/api\/demo\/conversations\/([a-f0-9-]{36})(?:\/(messages|ops|takeover|operator-message))?$/u.exec(path);
  if (!match) return json({ error: "Conversation unavailable." }, 404);
  const [, id, action] = match;
  let state = await demoSession(db, id);
  if (!state) return json({ error: "Conversation unavailable." }, 404);
  if (!action && request.method === "GET") {
    await sendDueReminders(db, state.tenant);
    state = (await demoSession(db, id)) ?? state;
    return snapshot(db, id, state, false);
  }
  if (action === "messages" && request.method === "POST") {
    const input = await request.json().catch(() => null) as { text?: unknown } | null;
    const text = typeof input?.text === "string" ? input.text.trim() : "";
    if (!text || text.length > 2_000) return json({ error: "Enter a message of up to 2,000 characters." }, 400);
    if (state.sandbox_scope && (!sandboxKey || await tenantForKey(sandboxKey) !== state.sandbox_scope)) {
      return json({ error: "This sandbox session is unavailable. Start a new demo to continue." }, 503);
    }
    const client = state.sandbox_scope && sandboxKey
      ? createTmsClient(db, state.sandbox_scope, sandboxKey) : simulatedTms(Boolean(state.fail_writes));
    try {
      const messages = await customerMessage(db, client, model, state.tenant, id, text);
      return json({ messages });
    } catch (error) {
      if (error instanceof ConversationBusy) return json({ error: "The chat is processing a message. Try again shortly." }, 409);
      throw error;
    }
  }
  if (action === "ops" || action === "takeover" || action === "operator-message") {
    const token = request.headers.get("Authorization")?.match(/^Bearer ([a-f0-9-]{36})$/u)?.[1];
    if (!token || await tenantForKey(token) !== state.operator_digest) return json({ error: "Operator access required." }, 403);
    if (action === "ops" && request.method === "GET") return snapshot(db, id, state, true);
    if (action !== "ops" && request.method === "POST") return operatorTurn(db, state.tenant, id, action, request);
  }
  return json({ error: "Route unavailable." }, 404);
}
