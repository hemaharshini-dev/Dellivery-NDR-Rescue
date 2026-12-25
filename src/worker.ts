import type { D1Database } from "./db.ts";
import { createTmsClient, pollOpenNdrs, tenantForKey } from "./intake.ts";

interface Env {
  DB: D1Database;
  TMS_API_KEY: string;
}

export default {
  async fetch(request: Request): Promise<Response> {
    if (request.method === "GET" && new URL(request.url).pathname === "/health") {
      return Response.json({ status: "ok", phase: "intake" });
    }
    return new Response("Not found", { status: 404 });
  },

  async scheduled(_event: unknown, env: Env): Promise<void> {
    const tenant = await tenantForKey(env.TMS_API_KEY);
    await pollOpenNdrs(env.DB, tenant, createTmsClient(env.DB, tenant, env.TMS_API_KEY));
  },
};
