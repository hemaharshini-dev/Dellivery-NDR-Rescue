# Dellivery NDR Rescue

Dellivery NDR Rescue helps customers resolve failed deliveries through a multilingual web chat. It records confirmed actions in the organizer’s TMS and gives operators a live queue, shipment timeline, and human takeover. See the [walkthrough](docs/walkthrough.md) for the hosted demo, the [architecture](ARCHITECTURE.md) for the system design, and the [build plan](BUILD_PLAN.md) for verification results.

## Try the hosted app

- Open the [hosted demo](https://dellivery-ndr-rescue.ellivery------escue.workers.dev/) and select **App guide** for a short tour. In **Reschedule a delivery**, choose a date and slot or type a reply. **Send slot choice** prepares a proposal for review. **Confirm and send** requests the TMS write. **View demo result** opens **Demo Ops** beside that chat. Each organizer sandbox demo starts with its own test shipment.
- Open [Live Ops](https://dellivery-ndr-rescue.ellivery------escue.workers.dev/ops) and select **Live Ops guide**. The protected queue shows shipments from scheduled sandbox intake. Use **Resolved → Apply**, then open an AWB to see the booking date, slot, and result.
- **Demo settings** contains the simulator, outage rehearsal, and saved language preference. The demo defaults to **No saved preference** and adapts to the customer's replies.

## Test access

| Surface | How to access it |
| --- | --- |
| Public demo | Open the hosted URL in a fresh browser session. There is no login. Choose **Simulated TMS** for a rehearsal without organizer TMS writes. |
| Live Ops | Enter the operator access key configured as `OPS_TOKEN`. For hosted review, obtain it privately from the project owner. For local testing, set your own value in `.env`. |
| Private customer chat | An operator opens a Live Ops conversation, selects **Copy private chat link**, and shares it with the intended recipient. The link grants access to that conversation. |
| Grader | No operator login. Start the conversation with a key from the organizer sandbox and a test AWB from that same tenant. |

## Organizer pilot pack

- client_brief.md: what Dellivery wants and the constraints.
- kickoff_transcript.md: the kick-off call. Messy, like real ones.
- ndr_events.jsonl: 2,000 NDR events as the TMS sandbox seeds them.
- sample_conversations.jsonl: 300 customer conversations (English, Hindi, Hinglish, Tamil) with the gold outcome for each, for your eval harness. customer_turns are what the customer writes, in order; an empty list means the customer never replies.

TMS sandbox: https://d2fx6o52qv8n2b.cloudfront.net (docs at /). Create a key with POST /v1/sandbox/tenants. Each key gets its own copy of these 2,000 NDR events, with its own AWB and NDR id prefix and fresh attempt times.

## Run the app and tests

Use Node.js 22 and npm. Open **Demo settings** and select **Simulated TMS** to run the demo locally without a sandbox key.

```sh
npm ci
npm test
npm run eval
npx wrangler d1 migrations apply dellivery-ndr-rescue --local
npx wrangler dev --var ENABLE_EVAL:false
```

For optional local credentials, copy [.env.example](.env.example) to `.env` and fill in only the values needed for the workflow you’re testing. The simulator and automated tests work with all four values left blank. Keep local credentials in the ignored `.env` file and configure hosted credentials as Worker secrets.

## Hosted configuration

Use a Cloudflare Worker with the D1 and Workers AI bindings in `wrangler.jsonc`. To deploy to a different Cloudflare account, set the D1 database ID in that file. Store `TMS_API_KEY` for scheduled intake, `OPS_TOKEN` for the live operator console, and `EVAL_SESSION_KEY` for grader sessions as Worker secrets. `EVAL_SESSION_KEY` is a base64-encoded random 32-byte encryption key. Keep the same value across deployments so existing grader conversations can continue.

To enable **Organizer sandbox** in the public demo, create a separate organizer tenant and store its key as the `DEMO_TMS_API_KEY` Worker secret. The demo rejects reuse of `TMS_API_KEY`.

```sh
npx wrangler d1 migrations apply dellivery-ndr-rescue --remote
npm run deploy
```

The hosted demo defaults to **Organizer sandbox**. The dedicated demo tenant receives confirmed demo actions. Live Ops uses the scheduled intake tenant. Each grader session uses the tenant associated with the key supplied by the evaluator.

The demo, grader, and private customer chats can use Gemma through Workers AI when intent rules miss or disagree. The model sees the conversation stage, known delivery labels, and a masked version of the current reply built from an allowlisted vocabulary. Likely contact or address details keep that turn in the app. Gemma can suggest an intent and a named slot. The app keeps previously collected details, asks for missing information, validates dates and PINs, and requires customer confirmation before writing to the TMS.

The scheduled Worker polls the TMS and posts the opening in the chat. In **Live Ops**, open a conversation and select **Copy private chat link**, then share it with the intended customer or evaluator. Link sharing is manual in this pilot. The outreach metric measures when the app posts the opening. Customer receipt would be measured when a production channel is connected. Rotating the operator credential revokes previously issued customer links.

The picker uses the TMS booking rules in IST. It offers today through three days ahead, excluding Sunday, with morning, afternoon, and evening slots. Once a proposal matches the selection, **Slot choice sent** is disabled until the customer changes the date or slot.

The confirmed rescue rate covers cases with a TMS-confirmed terminal delivery or return after an accepted action. The metric stays unavailable until at least one terminal outcome is observed.

**Cost per confirmed rescue** divides the cohort’s tracked operating spend in INR by its TMS-confirmed deliveries. Set the cohort spend with `PILOT_COST_INR` in `wrangler.jsonc`. The deployed value is ₹0 for direct spending on the free infrastructure. It excludes labor, freight, and other pilot expenses. The metric stays unavailable until there is a confirmed delivery and a configured spend.

In live ops, expand **Brand settings**, enter the shipment’s brand, and load its settings. Operators can set the chat tone, supported languages, and allowed delivery actions. The first enabled language in the list is the fallback. Requests for a disabled action go to ops, and STOP applies to every brand. Brands without settings use the existing neutral behavior. Settings are scoped to the scheduled sandbox tenant.

## Feature status

| Area | Status |
| --- | --- |
| Discovery and pilot scope | Documented in [pilot discovery](docs/discovery.md). |
| Scheduled TMS intake and write-back | Implemented. Polling uses pagination and a shared rate limit. Confirmed actions use retries and stable idempotency keys. |
| Multilingual chat and safety | Implemented in English, Hindi, Hinglish, and Tamil. Includes the slot picker, PIN validation, customer confirmation, reminders, handoff, STOP, and policy responses for refunds and discounts. |
| Live Ops and brand policies | Implemented. Includes queue filters, shipment history, operator takeover, private chat links, and per-brand tone, languages, and allowed actions. Private links are shared manually. |
| Rescue rate and cost per rescue | Implemented. Both are currently unavailable for the scheduled sandbox cohort because no completed delivery or return has been observed. |
| Grader and offline evaluation | Both hosted grader hooks are enabled. The offline harness matched all 300 organizer cases. |
| Outbound voice | Bonus feature outside the implemented scope. |

## Offline evaluation

`npm test` covers 41 cases, including date formats, English, Hindi, Hinglish, and Tamil, corrections to draft dates and slots, and verification that proposals produce zero writes until confirmation.

`npm run eval` replays all 300 organizer conversations against the agent with an in-memory database and a simulated TMS. It uses a fixed IST date for relative-date cases, models pincode serviceability from the fixture rules, and keeps cloud AI disabled. It reports outcome accuracy by language and action, with case IDs for mismatches. The current result is **300/300** on these supplied fixtures.

## AI usage log

| Use | What was used and verified |
| --- | --- |
| Development | OpenAI Codex assisted with implementation, tests, debugging, documentation, and release verification. |
| Runtime | `@cf/google/gemma-4-26b-a4b-it` runs through the Workers AI binding in [src/inference.ts](src/inference.ts). It suggests an intent or a named slot using the current chat stage, delivery labels, and masked reply. Application rules handle confirmation and all TMS writes. |
| Initial model smoke test | The 16-case masked sample matched all expected labels. It had a median response time of about 1.26 seconds and averaged 139 input and 27 output tokens per call. These are measurements from that short sample. |
| Hosted fallback verification | Unscripted scheduling replies and slot corrections were exercised in the hosted demo, private chat, and grader. The grader and private chat checks stopped before confirmation, with zero TMS actions. |
| Offline evaluation | The 300-case score was measured with Workers AI disabled. Aggregate production model usage has not been measured. |

## Grader endpoints

Set `ENABLE_EVAL=true` to expose the grader endpoints. They use the organizer's sandbox with the evaluator-supplied key. The Worker encrypts that key in D1 so the message endpoint can reuse it without receiving it again.

| Method and path | Request | Successful response |
| --- | --- | --- |
| `POST /api/eval/conversations` | `{"awb":"<awb>","tms_api_key":"<key>"}` | `{"conversation_id":"<id>","messages":[{"text":"<opening>"}]}` |
| `POST /api/eval/conversations/{id}/messages` | `{"text":"<customer message>"}` | `{"messages":[{"text":"<reply>"}]}` |

A customer confirmation waits for the TMS write outcome. If retries exhaust without confirmation, the conversation shows the booking as pending. Run `npm test` to exercise the grader contract and failure recovery with simulated TMS responses.

The hosted grader passed an end-to-end check on a fresh organizer sandbox tenant. The chat opened in English, switched to Hindi, and confirmed a re-attempt in Tamil. The TMS showed zero bookings before confirmation and exactly one after confirmation and replay.

See [manual grader check](docs/walkthrough.md#manual-grader-check) for commands to create a matching sandbox key and AWB and test both endpoints.
