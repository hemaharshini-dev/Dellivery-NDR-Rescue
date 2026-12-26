import type { D1Database } from "./db.ts";

export function opsJson(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export async function operatorTurn(
  db: D1Database, tenant: string, id: string, action: "takeover" | "operator-message", request: Request,
): Promise<Response> {
  const now = Date.now();
  const at = new Date(now).toISOString();
  const key = crypto.randomUUID();
  // Share the customer turn lease so takeover cannot interrupt an in-flight action.
  const claim = await db.prepare(`UPDATE conversations SET lease = ?, lease_until = ?
    WHERE id = ? AND tenant = ? AND lease_until <= ? RETURNING ndr_id`)
    .bind(key, now + 15_000, id, tenant, now).first<{ ndr_id: string }>();
  if (!claim) {
    const exists = await db.prepare("SELECT id FROM conversations WHERE id = ? AND tenant = ?").bind(id, tenant).first();
    return exists ? opsJson({ error: "The chat is processing a message. Try again shortly." }, 409)
      : opsJson({ error: "Conversation unavailable." }, 404);
  }
  try {
    const row = await db.prepare(`SELECT c.status, n.owner,
      EXISTS(SELECT 1 FROM customer_opt_outs o WHERE o.tenant = n.tenant AND o.customer_key = n.customer_key) AS opted_out
      FROM conversations c JOIN ndrs n ON n.tenant = c.tenant AND n.ndr_id = c.ndr_id
      WHERE c.id = ? AND c.tenant = ? AND c.lease = ?`)
      .bind(id, tenant, key).first<{ status: string; owner: string; opted_out: number }>();
    if (!row || row.opted_out || row.status === "closed" || row.status === "opted_out") {
      return opsJson({ error: "This chat is closed to outreach." }, 409);
    }
    if (action === "takeover") {
      if (row.owner !== "operator") await db.batch([
        db.prepare("UPDATE ndrs SET owner = 'operator' WHERE tenant = ? AND ndr_id = ?").bind(tenant, claim.ndr_id),
        db.prepare("UPDATE conversations SET due_at = NULL WHERE id = ? AND lease = ?").bind(id, key),
        db.prepare(`INSERT INTO timeline (tenant, ndr_id, event_key, event_type, at)
          VALUES (?, ?, ?, 'ops_takeover', ?)`).bind(tenant, claim.ndr_id, key, at),
      ]);
      return opsJson({ owner: "operator" });
    }
    if (row.owner !== "operator") return opsJson({ error: "Take over the chat before replying." }, 409);
    const input = await request.json().catch(() => null) as { text?: unknown } | null;
    const text = typeof input?.text === "string" ? input.text.trim() : "";
    if (!text || text.length > 2_000) return opsJson({ error: "Enter a message of up to 2,000 characters." }, 400);
    await db.batch([
      db.prepare(`INSERT INTO messages (id, conversation_id, sender, text, at)
        SELECT ?, c.id, 'operator', ?, ? FROM conversations c
        JOIN ndrs n ON n.tenant = c.tenant AND n.ndr_id = c.ndr_id
        WHERE c.id = ? AND c.tenant = ? AND c.lease = ? AND c.status NOT IN ('closed','opted_out')
        AND n.owner = 'operator'
        AND NOT EXISTS (SELECT 1 FROM customer_opt_outs o WHERE o.tenant = n.tenant AND o.customer_key = n.customer_key)`)
        .bind(key, text, at, id, tenant, key),
      db.prepare(`INSERT INTO timeline (tenant, ndr_id, event_key, event_type, at)
        SELECT ?, ?, ?, 'operator_message', ? FROM messages WHERE id = ?`)
        .bind(tenant, claim.ndr_id, key, at, key),
    ]);
    const saved = await db.prepare("SELECT id FROM messages WHERE id = ?").bind(key).first();
    return saved ? opsJson({ sent: true }) : opsJson({ error: "This chat is closed to outreach." }, 409);
  } finally {
    await db.prepare("UPDATE conversations SET lease = NULL, lease_until = 0 WHERE id = ? AND lease = ?").bind(id, key).run();
  }
}
