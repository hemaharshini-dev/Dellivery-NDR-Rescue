import { brandPolicy } from "./brand-policy.ts";
import { bookingPicker, ConversationBusy, customerMessage } from "./conversations.ts";
import type { D1Database } from "./db.ts";
import type { ModelBinding } from "./inference.ts";
import { createTmsClient, tenantForKey } from "./intake.ts";
import { opsJson as json } from "./operator.ts";

const encoder = new TextEncoder();

async function linkKey(credential: string) {
  return crypto.subtle.importKey("raw", encoder.encode(credential), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

function linkClaim(tenant: string, id: string) {
  return encoder.encode(`customer-chat:v1:${tenant}:${id}`);
}

export async function customerChatLink(tenant: string, id: string, credential: string) {
  const signature = await crypto.subtle.sign("HMAC", await linkKey(credential), linkClaim(tenant, id));
  const token = Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `/?chat=${id}&live=1#${token}`;
}

export async function handleCustomerChat(
  request: Request, db: D1Database, tmsKey: string, credential?: string, model?: ModelBinding,
): Promise<Response> {
  const match = /^\/api\/customer\/conversations\/([a-f0-9-]{36})(\/messages)?$/u.exec(new URL(request.url).pathname);
  const token = request.headers.get("Authorization")?.match(/^Bearer ([a-f0-9]{64})$/u)?.[1];
  if (!match || !token || !credential || !tmsKey) return json({ error: "Conversation unavailable." }, 404);
  const [, id, messagesPath] = match;
  const tenant = await tenantForKey(tmsKey);
  const signature = Uint8Array.from(token.match(/../g) ?? [], (pair) => parseInt(pair, 16));
  if (!await crypto.subtle.verify("HMAC", await linkKey(credential), signature, linkClaim(tenant, id))) {
    return json({ error: "Conversation unavailable." }, 404);
  }
  const state = await db.prepare(`SELECT c.status, c.language, c.draft, n.owner, n.reason_code, p.settings AS policy,
    EXISTS (SELECT 1 FROM customer_opt_outs o WHERE o.tenant = n.tenant AND o.customer_key = n.customer_key) AS opted_out
    FROM conversations c JOIN ndrs n ON n.tenant = c.tenant AND n.ndr_id = c.ndr_id
    LEFT JOIN brand_policies p ON p.tenant = n.tenant AND p.brand = lower(trim(n.brand))
    WHERE c.id = ? AND c.tenant = ?`).bind(id, tenant).first<{
      status: string; language: string; draft: string | null; owner: string; reason_code: string; policy: string | null; opted_out: number;
    }>();
  if (!state) return json({ error: "Conversation unavailable." }, 404);
  if (request.method === "GET" && !messagesPath) {
    const { results } = await db.prepare(`SELECT id, sender, text, at FROM messages
      WHERE conversation_id = ? ORDER BY at DESC, rowid DESC LIMIT 120`).bind(id).all();
    const canReschedule = !state.opted_out && brandPolicy(state.policy).actions.includes("reattempt");
    return json({ messages: results.reverse(), owner: state.owner, language: state.language,
      status: state.opted_out ? "opted_out" : state.status,
      bookingPicker: canReschedule ? bookingPicker(state,
        ["FUTURE_DELIVERY_REQUESTED", "CUSTOMER_NOT_REACHABLE"].includes(state.reason_code)) : null });
  }
  if (request.method === "POST" && messagesPath) {
    const input = await request.json().catch(() => null) as { text?: unknown } | null;
    const text = typeof input?.text === "string" ? input.text.trim() : "";
    if (!text || text.length > 2_000) return json({ error: "Enter a message of up to 2,000 characters." }, 400);
    try {
      const messages = await customerMessage(db, createTmsClient(db, tenant, tmsKey), model, tenant, id, text);
      return messages === null ? json({ error: "Conversation unavailable." }, 404) : json({ messages });
    } catch (error) {
      if (error instanceof ConversationBusy) return json({ error: "The chat is processing a message. Try again shortly." }, 409);
      throw error;
    }
  }
  return json({ error: "Route unavailable." }, 404);
}
