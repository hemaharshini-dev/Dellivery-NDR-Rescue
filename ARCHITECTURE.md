# Dellivery NDR Rescue architecture

Dellivery NDR Rescue is a shared conversation engine running in a Cloudflare Worker. The public demo, signed customer chat, and automated grader use that engine. Live Ops reads the resulting state and lets operators take over. Cloudflare D1 stores the workflow, and the organizer’s TMS sandbox is the source of shipment data and write outcomes.

## System diagram

```mermaid
flowchart LR
    Cron["Cloudflare Cron"] --> Intake["Scheduled NDR intake"]
    Intake -->|"Poll open NDRs"| TMS["Organizer TMS sandbox"]
    Intake -->|"Save NDR and open chat"| DB[("Cloudflare D1")]
    Ops["Authenticated Live Ops"] -->|"Queue, timeline, takeover"| DB
    Ops -. "Operator shares signed link" .-> Customer["Private customer chat"]
    Customer --> Agent["Shared conversation engine"]
    Demo["Public demo"] --> Agent
    Grader["Automated grader"] --> Agent
    Agent <-->|"Conversation state and proposed action"| DB
    Agent -. "Masked intent clarification when needed" .-> AI["Workers AI / Gemma"]
    Agent -->|"Confirmed shipment action"| Action["Idempotent TMS client"]
    Action -->|"Scheduled tenant, demo tenant, or grader tenant"| TMS
    Action -->|"Simulated mode only"| Sim["Simulated TMS"]
    Action -->|"Write result and timeline"| DB
```

## How a re-attempt is booked

1. [Intake](src/intake.ts) polls open NDRs each minute, follows the TMS pagination cursor, and deduplicates each report by tenant and NDR ID. The Worker posts a reason-specific opening and the operator can share the signed customer link.
2. The [conversation engine](src/conversations.ts) treats a typed reply and a picker selection as customer input. It keeps partial choices across turns and shows the proposed date and slot for confirmation. Booking dates are validated in IST, from today through three days ahead, with Sundays excluded.
3. [Actions](src/actions.ts) stores the confirmed payload and a stable idempotency key before calling the TMS. With an uncertain response, a replay of that confirmation uses the same stored key and payload. Conversation and action leases coordinate overlapping requests.
4. The app records acceptance, rejection, or a pending outcome. [Live Ops](src/ops.ts) displays the timeline and the saved date and slot. A later read-only [shipment outcome check](src/outcomes.ts) can record delivery or return for the rescue metrics.

## Data model

| Tables | Keys and purpose |
| --- | --- |
| `ndrs` | `(tenant, ndr_id)` identifies a failed-attempt event. `awb` identifies the shipment. An event carries the reason, brand, attempt timestamp, and owner. |
| `conversations`, `messages` | A conversation has a unique ID and belongs to one NDR in its tenant. It stores language, status, draft, reminder time, and lease. Message rows reference the conversation ID. |
| `actions`, `timeline` | A confirmed action is keyed by `(tenant, ndr_id, confirmation_id)`. It stores the payload, idempotency key, and result. Timeline entries are keyed by `(tenant, ndr_id, event_key)`. |
| `poll_state`, `tms_budget` | Store the polling cursor, page signatures, leases, request reservations, and cooldowns for an organizer sandbox scope. |
| `customer_opt_outs` | Stores suppression by tenant and a keyed customer identifier. Opt-out applies across matching shipments in that tenant. |
| `demo_sessions`, `evaluator_sessions` | Demo sessions store a scoped operator token digest and transport state. Grader sessions store the encrypted evaluator-supplied sandbox key and transport. |
| `shipment_outcomes` | `(tenant, awb)` stores an observed terminal delivery or return, or the last status check while the outcome is unknown. |
| `brand_policies` | `(tenant, brand)` scopes tone, language, and action settings. |

The public demo uses a dedicated sandbox key for shared rate limiting and a separate application scope for each demo session. Live Ops uses the scheduled tenant. The grader’s key determines its sandbox scope. [SQL migrations](migrations/)

## Trade-offs

| Decision | Benefit and constraint |
| --- | --- |
| Scheduled polling | Polling can recover from a missed notification and works without a browser open. The page budget and shared TMS rate limit govern how quickly a large backlog is imported. |
| Web chat with manual link sharing | The organizer can exercise the complete chat and write-back flow without a production messaging account. The first-outreach metric measures the time the opening is posted. Delivery and receipt of a link need a production channel and verified recipient information. |
| Rules with a model fallback | Fast, predictable checks handle known inputs and all write authorization. Gemma interprets unclear replies using masked language and limited workflow context. The limited vocabulary sometimes requires a follow-up question. |
| Durable action state and upstream idempotency | Stable keys let a retry resume the same request even after a lost response. The single effective write relies on the organizer sandbox honoring its idempotency contract. Uncertain outcomes remain pending. |
| Sandbox as the source of confirmed outcomes | Booking acceptance is visible immediately. Rescue percentage requires an observed terminal outcome, and cost per rescue requires a confirmed delivery and a configured cohort spend. |
| Lightweight operator access | The pilot uses an operator key and a signed link scoped to one chat. A production rollout would need named operator accounts and a way to deliver links to verified recipients. |

The exact grader contract is documented in the [README](README.md#grader-endpoints). The [walkthrough](docs/walkthrough.md) covers a simulator rehearsal and a grader check that stops before confirmation.
