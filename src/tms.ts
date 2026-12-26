const TMS_URL = "https://d2fx6o52qv8n2b.cloudfront.net";
const MAX_ATTEMPTS = 4;
const REQUEST_TIMEOUT_MS = 6_000;
const MAX_RETRY_WAIT_MS = 10_000;

export interface NdrEvent {
  ndr_id: string;
  awb: string;
  brand: string;
  reason_code: string;
  attempted_at: string;
  customer: { preferred_language: string | null; phone?: string };
  address?: { city?: string };
}

export interface NdrPage {
  data: NdrEvent[];
  next_page: number | null;
}

export interface Shipment {
  status: string;
  timeline: { at: string; event: string; detail: unknown }[];
  payment_mode?: string;
  address?: { pincode?: string };
  opted_out?: boolean;
}

export type ShipmentAction = "reattempt" | "address" | "payment-mode" | "rto" | "opt-out";

export class TmsError extends Error {
  readonly status: number | undefined;
  readonly retryable: boolean;

  constructor(status?: number) {
    super(status === undefined ? "TMS connection failed" : `TMS responded with HTTP ${status}`);
    this.status = status;
    this.retryable = status === undefined || status === 429 || status >= 500;
  }
}

interface ClientOptions {
  apiKey: string;
  reserveRequest: (notBefore?: number) => Promise<void>;
  setCooldown?: (until: number) => Promise<void>;
  fetch?: typeof fetch;
  now?: () => number;
}

function retryAfterMs(header: string | null, now: number): number {
  if (!header) return 0;
  if (/^\d+$/.test(header.trim())) return Number(header) * 1_000;
  const date = Date.parse(header);
  return Number.isFinite(date) ? Math.max(0, date - now) : 0;
}

export class TmsClient {
  private readonly options: ClientOptions;

  constructor(options: ClientOptions) {
    this.options = options;
  }

  async openNdrs(page: number): Promise<NdrPage> {
    return this.request<NdrPage>(`/v1/ndr?status=open&per_page=50&page=${page}`);
  }

  async ndrForAwb(awb: string): Promise<NdrEvent | undefined> {
    const page = await this.request<NdrPage>(`/v1/ndr?awb=${encodeURIComponent(awb)}`);
    return page.data.find((event) => event.awb === awb && event.ndr_id);
  }

  async createTestNdr(reason: string, language: string, idempotencyKey: string): Promise<{ awb: string }> {
    return this.request("/v1/sandbox/ndr", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": idempotencyKey },
      body: JSON.stringify({ reason_code: reason, language, customer_name: "Demo Test" }),
    });
  }

  async shipment(awb: string): Promise<Shipment> {
    return this.request<Shipment>(`/v1/shipments/${encodeURIComponent(awb)}`);
  }

  async pincode(pincode: string): Promise<{ serviceable: boolean }> {
    return this.request(`/v1/pincodes/${encodeURIComponent(pincode)}`);
  }

  async write(awb: string, action: ShipmentAction, body: unknown, idempotencyKey: string): Promise<Shipment> {
    if (!idempotencyKey) throw new Error("TMS writes require an idempotency key");
    return this.request<Shipment>(`/v1/shipments/${encodeURIComponent(awb)}/${action}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": idempotencyKey },
      body: JSON.stringify(body),
    });
  }

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    const send = this.options.fetch ?? fetch;
    const now = this.options.now ?? Date.now;
    let notBefore: number | undefined;
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      await this.options.reserveRequest(notBefore);
      let response: Response | undefined;
      try {
        response = await send(TMS_URL + path, {
          ...init,
          headers: { ...init?.headers, Authorization: `Bearer ${this.options.apiKey}` },
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        if (response.ok) return (await response.json()) as T;
      } catch {
        // A write can succeed upstream even if its response never arrives.
        response = undefined;
      }
      const error = new TmsError(response?.status);
      if (!error.retryable) throw error;
      const delay = Math.max(500 * 2 ** attempt, retryAfterMs(response?.headers.get("Retry-After") ?? null, now()));
      notBefore = now() + delay;
      if (response?.status === 429) await this.options.setCooldown?.(notBefore);
      if (delay > MAX_RETRY_WAIT_MS || attempt === MAX_ATTEMPTS - 1) {
        throw error;
      }
    }
    throw new TmsError();
  }
}
