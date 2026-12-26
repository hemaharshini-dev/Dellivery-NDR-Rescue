import { TmsClient } from "../src/tms.ts";

export function evaluatorFixture(mode: "recover" | "outage") {
  const writes: { awb: string; key: string; date: string; slot: string }[] = [];
  const accepted = new Set<string>();
  const readKeys = new Set<string>();
  const writeKeys = new Set<string>();

  function client(credential: string): TmsClient {
    return new TmsClient({
      apiKey: credential,
      reserveRequest: async () => {},
      fetch: async (input, init) => {
        const url = new URL(String(input));
        const headers = new Headers(init?.headers);
        if (headers.get("Authorization") !== `Bearer ${credential}`) return new Response(null, { status: 401 });
        if (url.pathname === "/v1/ndr") {
          readKeys.add(credential);
          const awb = url.searchParams.get("awb");
          if (!awb?.startsWith("EVAL-VERIFY-")) return Response.json({ data: [], next_page: null });
          return Response.json({ data: [{
            awb, ndr_id: awb, brand: "Evaluator fixture", reason_code: "FUTURE_DELIVERY_REQUESTED",
            attempted_at: new Date().toISOString(), customer: {
              preferred_language: awb.startsWith("EVAL-VERIFY-TA-") ? "ta" : "en", phone: "+919000001234",
            },
          }], next_page: null });
        }
        const path = /^\/v1\/shipments\/(EVAL-VERIFY-[A-Za-z0-9-]+)\/reattempt$/u.exec(url.pathname);
        if (init?.method !== "POST" || !path) return new Response(null, { status: 404 });
        const key = headers.get("Idempotency-Key");
        if (!key) return new Response(null, { status: 400 });
        const payload = JSON.parse(String(init.body));
        writes.push({ awb: path[1], key, date: payload.date, slot: payload.slot });
        writeKeys.add(credential);
        if (mode === "outage" || writes.length === 1) return new Response(null, { status: 500 });
        if (!accepted.has(key)) {
          accepted.add(key);
          // The simulator applied the booking before the connection dropped.
          throw new Error("Simulated lost response after an accepted booking");
        }
        return Response.json({ status: "REATTEMPT_SCHEDULED", timeline: [{ event: "REATTEMPT_SCHEDULED" }] });
      },
    });
  }
  return { client, writes, accepted, readKeys, writeKeys };
}
