import type { D1Database } from "./db.ts";
import { handleCustomerChat } from "./customer-chat.ts";
import { handleDemo } from "./demo.ts";
import { handleEvaluator } from "./evaluator.ts";
import {
  ConversationBusy, customerMessage, openConversation, openQueuedConversations, retryOptOuts, sendDueReminders,
} from "./conversations.ts";
import type { ModelBinding } from "./inference.ts";
import { createTmsClient, pollOpenNdrs, storeNdr, tenantForKey } from "./intake.ts";
import { handleOps } from "./ops.ts";
import { checkShipmentOutcome } from "./outcomes.ts";

interface Env {
  DB: D1Database;
  AI: ModelBinding;
  TMS_API_KEY: string;
  DEMO_TMS_API_KEY?: string;
  PHASE3_TEST_TOKEN?: string;
  OPS_TOKEN?: string;
  PILOT_COST_INR?: string;
  ENABLE_EVAL?: string;
  EVAL_SESSION_KEY?: string;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (request.method === "GET" && path === "/health") {
      return Response.json({ status: "ok", phase: "conversations" });
    }
    if (path.startsWith("/api/demo/")) {
      return handleDemo(request, env.DB, env.DEMO_TMS_API_KEY === env.TMS_API_KEY ? undefined : env.DEMO_TMS_API_KEY, env.AI);
    }
    if (path.startsWith("/api/customer/")) return handleCustomerChat(request, env.DB, env.TMS_API_KEY, env.OPS_TOKEN, env.AI);
    if (path.startsWith("/api/ops/")) return handleOps(request, env.DB, env.TMS_API_KEY, env.OPS_TOKEN, env.PILOT_COST_INR);
    if (path.startsWith("/api/eval/")) return handleEvaluator(request, env);
    if (request.method === "POST" && path.startsWith("/api/phase3/")
      && env.PHASE3_TEST_TOKEN && request.headers.get("Authorization") === `Bearer ${env.PHASE3_TEST_TOKEN}`) {
      const body = await request.json().catch(() => null) as { awb?: unknown; text?: unknown; reason?: unknown } | null;
      const key = env.TMS_API_KEY;
      const tenant = await tenantForKey(key);
      const client = createTmsClient(env.DB, tenant, key);
      if (path === "/api/phase3/start" && typeof body?.reason === "string") {
        const page = await client.openNdrs(1);
        const event = page.data.find((entry) => entry.reason_code === body.reason);
        if (!event) return new Response("Shipment unavailable", { status: 404 });
        await storeNdr(env.DB, tenant, key, event);
        const conversation = await openConversation(env.DB, tenant, event.ndr_id);
        return Response.json(conversation ? { ...conversation, awb: event.awb } : null);
      }
      if (path === "/api/phase3/shipment" && typeof body?.awb === "string") {
        const shipment = await client.shipment(body.awb);
        return Response.json({ status: shipment.status, events: shipment.timeline.map((event) => event.event),
          payment_mode: shipment.payment_mode, pincode: shipment.address?.pincode, opted_out: shipment.opted_out });
      }
      const match = /^\/api\/phase3\/([a-f0-9-]+)\/messages$/u.exec(path);
      if (match && typeof body?.text === "string" && body.text.trim().length > 0 && body.text.length <= 2_000) {
        try {
          const replies = await customerMessage(env.DB, client, env.AI, tenant, match[1], body.text.trim());
          return replies === null ? new Response("Conversation unavailable", { status: 404 }) : Response.json({ messages: replies });
        } catch (error) {
          if (error instanceof ConversationBusy) return new Response("Conversation is busy", { status: 409 });
          throw error;
        }
      }
      return new Response("Invalid request", { status: 400 });
    }
    return new Response("Not found", { status: 404 });
  },

  async scheduled(_event: unknown, env: Env): Promise<void> {
    const tenant = await tenantForKey(env.TMS_API_KEY);
    const client = createTmsClient(env.DB, tenant, env.TMS_API_KEY);
    try {
      await pollOpenNdrs(env.DB, tenant, client, env.TMS_API_KEY);
    } finally {
      await openQueuedConversations(env.DB, tenant);
      await sendDueReminders(env.DB, tenant);
      await retryOptOuts(env.DB, tenant, client);
      await checkShipmentOutcome(env.DB, tenant, client);
    }
  },
};
