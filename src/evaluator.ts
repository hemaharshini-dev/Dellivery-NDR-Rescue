import { ConversationBusy, customerMessage, openConversation } from "./conversations.ts";
import type { D1Database } from "./db.ts";
import type { ModelBinding } from "./inference.ts";
import { createTmsClient, storeNdr, tenantForKey } from "./intake.ts";
import { preferredLanguage } from "./locale.ts";
import { TmsClient, TmsError } from "./tms.ts";

interface EvaluatorEnv {
  DB: D1Database;
  AI?: ModelBinding;
  ENABLE_EVAL?: string;
  EVAL_SESSION_KEY?: string;
}

type Transport = "live" | "test";
type TestClient = (key: string) => TmsClient;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

function decode(value: string): Uint8Array {
  return Uint8Array.from(atob(value), (byte) => byte.charCodeAt(0));
}

function encode(value: Uint8Array): string {
  return btoa(String.fromCharCode(...value));
}

async function sessionKey(value: string): Promise<CryptoKey> {
  const raw = decode(value);
  if (raw.length !== 32) throw new Error("Invalid evaluator session key");
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

function authenticatedData(id: string, transport: Transport): Uint8Array {
  return encoder.encode(`dellivery-eval:${transport}:${id}`);
}

async function seal(key: CryptoKey, id: string, transport: Transport, credential: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: authenticatedData(id, transport) }, key, encoder.encode(credential),
  );
  return `${encode(iv)}.${encode(new Uint8Array(ciphertext))}`;
}

async function unseal(key: CryptoKey, id: string, transport: Transport, credential: string): Promise<string> {
  const [iv, ciphertext] = credential.split(".");
  const bytes = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: decode(iv), additionalData: authenticatedData(id, transport) }, key, decode(ciphertext),
  );
  return decoder.decode(bytes);
}

export async function handleEvaluator(request: Request, env: EvaluatorEnv, testClient?: TestClient): Promise<Response> {
  const path = new URL(request.url).pathname;
  const start = path === "/api/eval/conversations";
  const message = /^\/api\/eval\/conversations\/([a-f0-9-]{36})\/messages$/u.exec(path);
  if (env.ENABLE_EVAL !== "true" || request.method !== "POST" || (!start && !message)) {
    return json({ error: "Not found." }, 404);
  }
  if (!env.EVAL_SESSION_KEY) return json({ error: "Evaluator unavailable." }, 503);
  const body = await request.json().catch(() => null) as { awb?: unknown; tms_api_key?: unknown; text?: unknown } | null;
  const transport: Transport = testClient ? "test" : "live";
  try {
    if (start) {
      const awb = typeof body?.awb === "string" ? body.awb.trim() : "";
      const credential = typeof body?.tms_api_key === "string" ? body.tms_api_key.trim() : "";
      if (!awb || awb.length > 128 || !credential || credential.length > 256) {
        return json({ error: "awb and tms_api_key are required." }, 400);
      }
      const encryptionKey = await sessionKey(env.EVAL_SESSION_KEY);
      const digest = await tenantForKey(credential);
      const tenant = testClient ? `eval-test:${digest}` : digest;
      const client = testClient ? testClient(credential) : createTmsClient(env.DB, tenant, credential);
      const event = await client.ndrForAwb(awb);
      if (!event) return json({ error: "Shipment NDR unavailable." }, 404);
      await storeNdr(env.DB, tenant, credential, event);
      let conversation = await openConversation(env.DB, tenant, event.ndr_id);
      if (!conversation) {
        // An opted-out shipment still gets an evaluator ID with no outbound messages.
        const at = new Date().toISOString();
        await env.DB.prepare(`INSERT OR IGNORE INTO conversations (id, tenant, ndr_id, language, status, started_at, resolved_at)
          SELECT ?, n.tenant, n.ndr_id, ?, 'opted_out', ?, o.at
          FROM ndrs n JOIN customer_opt_outs o ON o.tenant = n.tenant AND o.customer_key = n.customer_key
          WHERE n.tenant = ? AND n.ndr_id = ?`)
          .bind(crypto.randomUUID(), preferredLanguage(event.customer?.preferred_language) ?? "en", at, tenant, event.ndr_id)
          .run();
        const row = await env.DB.prepare("SELECT id FROM conversations WHERE tenant = ? AND ndr_id = ?")
          .bind(tenant, event.ndr_id).first<{ id: string }>();
        if (!row) return json({ error: "Conversation unavailable." }, 404);
        conversation = { id: row.id, messages: [] };
      }
      const encrypted = await seal(encryptionKey, conversation.id, transport, credential);
      await env.DB.prepare(`INSERT INTO evaluator_sessions (conversation_id, transport, credential) VALUES (?, ?, ?)
        ON CONFLICT (conversation_id) DO UPDATE SET credential = excluded.credential
        WHERE evaluator_sessions.transport = excluded.transport`)
        .bind(conversation.id, transport, encrypted).run();
      return json({ conversation_id: conversation.id, messages: conversation.messages });
    }

    const text = typeof body?.text === "string" ? body.text.trim() : "";
    if (!text || text.length > 2_000) return json({ error: "text is required and must be at most 2,000 characters." }, 400);
    const id = message![1];
    const session = await env.DB.prepare(`SELECT s.credential, c.tenant FROM evaluator_sessions s
      JOIN conversations c ON c.id = s.conversation_id WHERE s.conversation_id = ? AND s.transport = ?`)
      .bind(id, transport).first<{ credential: string; tenant: string }>();
    if (!session) return json({ error: "Conversation unavailable." }, 404);
    const credential = await unseal(await sessionKey(env.EVAL_SESSION_KEY), id, transport, session.credential);
    const client = testClient ? testClient(credential) : createTmsClient(env.DB, session.tenant, credential);
    const messages = await customerMessage(env.DB, client, env.AI, session.tenant, id, text);
    return messages === null ? json({ error: "Conversation unavailable." }, 404) : json({ messages });
  } catch (error) {
    if (error instanceof ConversationBusy) return json({ error: "Conversation is busy." }, 409);
    if (error instanceof TmsError && (error.status === 401 || error.status === 403)) {
      return json({ error: "The supplied TMS key was rejected." }, 401);
    }
    // Never reflect TMS response bodies, customer details, or credentials into errors.
    return json({ error: "The evaluator could not process this request." }, 502);
  }
}
