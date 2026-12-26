import type { D1Database } from "./db.ts";
import { brandPolicy, parseBrandPolicy } from "./brand-policy.ts";
import { customerChatLink } from "./customer-chat.ts";
import { tenantForKey } from "./intake.ts";
import { operatorTurn, opsJson as json } from "./operator.ts";

const PAGE_SIZE = 24;
const queueStates = ["queued", "open", "pending", "handoff", "closed", "opted_out"];

const queueFields = `
  SELECT n.ndr_id, n.awb, n.brand, n.reason_code, n.attempted_at, n.owner, c.id,
    c.language, c.started_at, c.resolved_at,
    CASE WHEN EXISTS (
      SELECT 1 FROM customer_opt_outs o WHERE o.tenant = n.tenant AND o.customer_key = n.customer_key
    ) THEN 'opted_out' ELSE COALESCE(c.status, 'queued') END AS state
  FROM ndrs n LEFT JOIN conversations c ON c.tenant = n.tenant AND c.ndr_id = n.ndr_id`;

async function readQueue(db: D1Database, tenant: string, url: URL): Promise<Response> {
  const state = url.searchParams.get("state") ?? "";
  const reason = url.searchParams.get("reason")?.trim().slice(0, 50) || null;
  const awb = url.searchParams.get("awb")?.trim().slice(0, 64) || null;
  const rawPage = url.searchParams.get("page") ?? "1";
  if (!/^\d{1,3}$/u.test(rawPage) || Number(rawPage) < 1 || (state && !queueStates.includes(state))) {
    return json({ error: "Invalid queue filter." }, 400);
  }
  const page = Number(rawPage);
  const { results } = await db.prepare(`SELECT * FROM (${queueFields}
      WHERE n.tenant = ? AND (? IS NULL OR n.reason_code = ?) AND (? IS NULL OR n.awb = ?)
    ) q WHERE (? = '' OR q.state = ?)
    ORDER BY q.attempted_at DESC, q.ndr_id DESC LIMIT ? OFFSET ?`)
    .bind(tenant, reason, reason, awb, awb, state, state, PAGE_SIZE + 1, (page - 1) * PAGE_SIZE).all();
  return json({ shipments: results.slice(0, PAGE_SIZE), page, hasNext: results.length > PAGE_SIZE && page < 999 });
}

export async function readOpsMetrics(db: D1Database, tenant: string, trackedCostInr: number | null = null) {
  const result = await db.prepare(`WITH conversations_and_times AS (
    SELECT c.status, c.resolved_at,
      ROUND((julianday(c.started_at) - julianday(n.attempted_at)) * 86400000) AS outreach_ms,
      ROUND((julianday(c.resolved_at) - julianday(n.attempted_at)) * 86400000) AS resolution_ms
    FROM conversations c JOIN ndrs n ON n.tenant = c.tenant AND n.ndr_id = c.ndr_id
    WHERE c.tenant = ?
  ), outcome_totals AS (
    SELECT COUNT(CASE WHEN outcome = 'delivered' THEN 1 END) AS delivered, COUNT(outcome) AS total
    FROM shipment_outcomes WHERE tenant = ?
  ), resolution_ranks AS (
    SELECT resolution_ms, ROW_NUMBER() OVER (ORDER BY resolution_ms) AS seq, COUNT(*) OVER () AS total
    FROM conversations_and_times WHERE resolution_ms >= 0
  )
  SELECT COUNT(*) AS contacted, COUNT(resolved_at) AS resolved,
    COUNT(CASE WHEN status = 'pending' THEN 1 END) AS pending,
    COUNT(CASE WHEN outreach_ms >= 0 THEN 1 END) AS outreachMeasured,
    COUNT(CASE WHEN outreach_ms BETWEEN 0 AND 1800000 THEN 1 END) AS outreachWithin30m,
    (SELECT ROUND(AVG(resolution_ms) / 60000, 1) FROM resolution_ranks
     WHERE seq IN ((total + 1) / 2, (total + 2) / 2)) AS medianResolutionMinutes,
    (SELECT COUNT(*) FROM actions WHERE tenant = ? AND action = 'reattempt' AND status = 'accepted') AS reattemptsBooked,
    (SELECT ROUND(100.0 * delivered / NULLIF(total, 0), 1) FROM outcome_totals) AS confirmedRescueRate,
    (SELECT delivered FROM outcome_totals) AS confirmedRescues
  FROM conversations_and_times`).bind(tenant, tenant, tenant)
    .first<{ contacted: number; resolved: number; pending: number; outreachMeasured: number;
      outreachWithin30m: number; medianResolutionMinutes: number | null; reattemptsBooked: number;
      confirmedRescueRate: number | null; confirmedRescues: number }>();
  if (!result) throw new Error("Operations metrics are unavailable");
  const costPerRescueInr = trackedCostInr !== null && result.confirmedRescues
    ? Math.round(trackedCostInr / result.confirmedRescues * 100) / 100 : null;
  return { ...result, trackedCostInr, costPerRescueInr, measuredAt: new Date().toISOString() };
}

// Reuse a recent calculation for operators sharing the same Worker isolate.
let cachedMetrics: { db: D1Database; tenant: string; trackedCostInr: number | null; expires: number; value: ReturnType<typeof readOpsMetrics> } | undefined;

async function getMetrics(db: D1Database, tenant: string, configuredCost?: string): Promise<Response> {
  const now = Date.now();
  const cost = configuredCost?.trim() ? Number(configuredCost) : NaN;
  const trackedCostInr = Number.isFinite(cost) && cost >= 0 ? cost : null;
  if (!cachedMetrics || cachedMetrics.db !== db || cachedMetrics.tenant !== tenant
      || cachedMetrics.trackedCostInr !== trackedCostInr || cachedMetrics.expires <= now) {
    const value = readOpsMetrics(db, tenant, trackedCostInr);
    cachedMetrics = { db, tenant, trackedCostInr, expires: now + 45_000, value };
    value.catch(() => { if (cachedMetrics?.value === value) cachedMetrics = undefined; });
  }
  return json(await cachedMetrics.value);
}

async function brandSettings(request: Request, db: D1Database, tenant: string, url: URL) {
  if (request.method !== "GET" && request.method !== "POST") return json({ error: "Route unavailable." }, 404);
  const body = request.method === "POST" ? await request.json().catch(() => null) as { brand?: unknown; policy?: unknown } | null : null;
  const name = request.method === "GET" ? url.searchParams.get("brand") : body?.brand;
  const brand = typeof name === "string" ? name.trim().replace(/[A-Z]/gu, (letter) => letter.toLowerCase()) : "";
  if (!brand || brand.length > 100) return json({ error: "Enter a brand name of up to 100 characters." }, 400);
  if (request.method === "GET") {
    const row = await db.prepare("SELECT settings FROM brand_policies WHERE tenant = ? AND brand = ?")
      .bind(tenant, brand).first<{ settings: string }>();
    return json({ brand, policy: brandPolicy(row?.settings ?? null) });
  }
  const policy = parseBrandPolicy(body?.policy);
  if (!policy) return json({ error: "Choose a tone, at least one language, and the allowed actions." }, 400);
  await db.prepare(`INSERT INTO brand_policies (tenant, brand, settings) VALUES (?, ?, ?)
    ON CONFLICT (tenant, brand) DO UPDATE SET settings = excluded.settings`).bind(tenant, brand, JSON.stringify(policy)).run();
  return json({ brand, policy });
}

async function details(db: D1Database, tenant: string, id: string): Promise<Response> {
  const shipment = await db.prepare(`${queueFields} WHERE n.tenant = ? AND c.id = ?`).bind(tenant, id)
    .first<{ ndr_id: string; id: string }>();
  if (!shipment) return json({ error: "Conversation unavailable." }, 404);
  const [{ results: messages }, { results: timeline }, { results: actions }] = await Promise.all([
    db.prepare("SELECT sender, text, at FROM messages WHERE conversation_id = ? ORDER BY at DESC, rowid DESC LIMIT 120").bind(id).all(),
    db.prepare(`SELECT event_type, at, detail FROM timeline
      WHERE tenant = ? AND ndr_id = ? ORDER BY at DESC, rowid DESC LIMIT 150`).bind(tenant, shipment.ndr_id).all(),
    db.prepare(`SELECT action, status, created_at FROM actions WHERE tenant = ? AND ndr_id = ?
      ORDER BY created_at DESC LIMIT 30`).bind(tenant, shipment.ndr_id).all(),
  ]);
  return json({ shipment, messages: messages.reverse(), timeline, actions });
}

export async function handleOps(request: Request, db: D1Database, tmsApiKey: string, opsToken?: string, configuredCost?: string): Promise<Response> {
  if (!opsToken) return json({ error: "Live operator access is not configured." }, 503);
  const supplied = request.headers.get("Authorization");
  if (supplied !== `Bearer ${opsToken}`) return json({ error: "Operator access required." }, 401);
  const tenant = await tenantForKey(tmsApiKey);
  const url = new URL(request.url);
  if (request.method === "GET" && url.pathname === "/api/ops/queue") return readQueue(db, tenant, url);
  if (request.method === "GET" && url.pathname === "/api/ops/metrics") return getMetrics(db, tenant, configuredCost);
  if (url.pathname === "/api/ops/brand-policy") return brandSettings(request, db, tenant, url);
  const match = /^\/api\/ops\/conversations\/([a-f0-9-]{36})(?:\/(takeover|operator-message|customer-link))?$/u.exec(url.pathname);
  if (match) {
    const [, id, action] = match;
    if (request.method === "GET" && !action) return details(db, tenant, id);
    if (request.method === "GET" && action === "customer-link") {
      const row = await db.prepare("SELECT id FROM conversations WHERE id = ? AND tenant = ?").bind(id, tenant).first();
      return row ? json({ url: await customerChatLink(tenant, id, opsToken) }) : json({ error: "Conversation unavailable." }, 404);
    }
    if (request.method === "POST" && (action === "takeover" || action === "operator-message")) {
      return operatorTurn(db, tenant, id, action, request);
    }
  }
  return json({ error: "Route unavailable." }, 404);
}
