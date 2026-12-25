# Dellivery NDR Rescue build plan

## Goal and submission

Build a multilingual agent that contacts customers through a WhatsApp-style browser chat after a non-delivery report (NDR), records the agreed action in the Dellivery transport management system (TMS), and gives the operations desk visibility and control. The pilot targets first outreach within 30 minutes, return-to-origin (RTO) below 24% from a 31% baseline, re-attempt success above 70%, and median resolution under two hours.

The submission requires a public GitHub repo created after the brief unlocks and a live HTTPS URL that works without the developer's computer and stays available through 31 January. The submission URL locks, so verify the deployed evaluator and scheduled work before submitting.

Requirements and test data are in the [problem statement](Dellivery%20NDR%20Rescue%20Problem%20statement.docx), [client brief](client_brief.md), [kickoff transcript](kickoff_transcript.md), [TMS reference](TMS%20sandbox%20content.docx), and [pilot pack README](README.md). The root fixtures contain 2,000 NDR events and 300 labeled conversations across English, Hindi, Hinglish, and Tamil.

Follow the phases in order and pass each exit check before starting the next phase. The first complete workflow is one NDR from the TMS, one customer confirmation in chat, one successful write-back, and a timeline that an operator can inspect.

- **Booking.** After a customer confirms a valid date and slot, the app records the confirmation, books one re-attempt in the TMS, and records its result. The courier performs the physical delivery attempt.
- **Rescue.** A booking contributes to the booked count when the TMS accepts it. A shipment contributes to the rescue count only when a later TMS status or event confirms delivery.
- **Pilot channel.** The browser chat is the permitted demo channel. The build verifies when the first message appears in the shipment's chat. Reaching real customers also depends on a way to distribute their chat links, which is outside this demo scope.

## Free tools and credentials

| Need | Tool | Limits and usage |
| --- | --- | --- |
| Public app, API, and scheduler | Cloudflare Workers Free, static assets, Cron Triggers, and the included `workers.dev` URL | No credit card or purchased domain required. Workers Free allows 100,000 requests per day and lists 10 ms of CPU per HTTP or cron invocation. Network wait is excluded from CPU time. Keep polling and writes in bounded batches and test the deployed CPU usage. |
| Persistent state | Cloudflare D1 Free | 5 million rows read per day, 100,000 rows written per day, and 500 MB per database. Index the fields used to find active conversations, due reminders, and pending writes. |
| Hosted LLM | Cloudflare Workers AI binding, starting with `@cf/google/gemma-4-26b-a4b-it` | 10,000 neurons per day. At the published Gemma rates, 1,000 input and 200 output tokens cost about 14.5 neurons, which is about 687 such calls per day. The 300 fixtures contain 499 inbound turns. Budget against measured token use and leave capacity for grading. |
| Development and tests | Node.js, TypeScript, Wrangler, and the Node test runner | Use a single Worker, a D1 database, and browser HTML, CSS, and JavaScript. Run repeatable tests with fixture data and simulated upstream failures before using live quotas. |
| Source | Git and GitHub Free | Publish the required public repo. Keep sandbox keys, operator credentials, and customer records out of it. |
| Shipment data and actions | Supplied Dellivery TMS sandbox | 30 requests per minute per key, up to 50 events per feed page, occasional server errors, and potentially lost write responses. |

**API key count for deployment is one.** The app needs one Dellivery sandbox key for the demo tenant and scheduled polling. Store it as a Worker secret. The evaluator supplies its own TMS key when it creates a conversation. Keep that key server-side and scoped to that tenant. The Workers AI and D1 bindings require no separate runtime API keys. Use Cloudflare and GitHub accounts for publishing, Wrangler browser sign-in for deployment, and an application credential for the ops console.

Gemma is the first model to test. Its suitability for Tamil and Hinglish needs to be demonstrated with the supplied examples. One validated, compact model response can suggest intent and structured fields while localized templates cover common replies. Keep model choice configurable until that test passes. Groq is an alternative to test if necessary. Its published free limits for the relevant GPT-OSS and Qwen models are 10 requests per minute and 100 per day, and switching would add one provider key. Keep the deployment on free plans with billing disabled.

[Cloudflare no-card signup](https://www.cloudflare.com/products/workers/) · [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) · [Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/) · [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/) · [D1 limits](https://developers.cloudflare.com/d1/platform/limits/) · [Workers AI pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/) · [Gemma model](https://developers.cloudflare.com/workers-ai/models/gemma-4-26b-a4b-it/) · [Workers AI binding](https://developers.cloudflare.com/workers-ai/get-started/workers-wrangler/) · [Workers AI data usage](https://developers.cloudflare.com/workers-ai/platform/data-usage/) · [Groq limits](https://console.groq.com/docs/rate-limits)

## Phase 1 — Discovery and feasibility (M1)

1. Write `docs/discovery.md`, capped at two pages. Identify customers, the NDR desk, couriers, and ops leadership. Document the spreadsheet-and-calling workflow, pilot metrics, scope, non-scope, and delivery risks.
2. Verify the free Cloudflare account can serve HTTPS and run a scheduled invocation. Confirm the Worker can reach the sandbox. Create a demo tenant with `POST /v1/sandbox/tenants`, store its key as a Worker secret, and fetch an NDR by AWB. Local DNS checks were inconclusive during planning.
3. On a sandbox test shipment, book a re-attempt and inspect `GET /v1/shipments/{awb}`. Check what marks an accepted booking and whether the documented API exposes or can simulate a later delivered outcome. Write down the observed distinction for Phase 4. Proceed with the booking flow if the sandbox has no verified delivery signal.
4. Test Gemma on representative masked examples in all four languages, including missing language preferences, and test abusive and off-topic input. Measure intent accuracy, latency, and token use before settling on the deployed model.

**Exit check.** Reach the Worker externally, verify that it can read an NDR and book a sandbox re-attempt, and establish that the model and cloud resources work on the free plan. Record whether confirmed delivery is observable so the dashboard follows the correct branch in Phase 4.

**Phase 1 verified on 25 December 2026.** The free Cloudflare Worker served HTTPS, and a scheduled run fetched the TMS and wrote a D1 health record. The Worker looked up an AWB, changed the shipment from `NDR` to `REATTEMPT_SCHEDULED`, and recorded one booking event after a same-key replay. The documented sandbox has no delivery simulation action. The observed timeline contains the failed attempt and booking, so display the confirmed rescue rate as unavailable until a delivery signal is verified.

Gemma 4 26B matched all 16 intent and language labels in a small masked smoke test after disabling thinking and defining the action labels explicitly, including online payment and UPI as prepaid. Median latency was about 1.26 seconds. The sample averaged 139 input tokens and 27 output tokens per call. Keep these settings for the first implementation and expand the coverage in Phase 3.

## Phase 2 — TMS ingestion, durable state, and safe writes (M2, M4)

1. Define the D1 records needed for ingested NDRs, conversations, timelines, reminder deadlines, confirmed TMS actions, and customer opt-outs. Scope them to the TMS tenant so the demo and evaluator shipments stay isolated.
2. Build one TMS client for paginated NDR reads, AWB lookups, shipment status, pincode serviceability, and action writes. Rate-limit per key across reads and writes. Honor `Retry-After`, back off on transient errors, and cap retries.
3. Poll the feed on a schedule. Persist progress across bounded runs, follow `next_page` until the end, and deduplicate by tenant and NDR ID on every pass. Reserve request capacity for customer actions. Polling remains the source of intake because the webhook can drop events. The seed feed takes 40 page requests before retries.
4. Record each confirmed operation and its stable key before sending the TMS request. Send the key in the `Idempotency-Key` header. Reuse it when a request times out, a response is lost, or work resumes after a restart. Prevent overlapping requests from creating a second operation for the same confirmation.

**Exit check.** Walk multiple pages and the complete seed feed within the request budget. Re-poll without duplicating conversations. Simulate `429`, `5xx`, concurrent confirmation, and a successful write whose response is lost. Verify the TMS receives exactly one effective reschedule and the timeline reflects the final outcome.

**Phase 2 verification on 25 December 2026.** A paced read of a fresh sandbox tenant returned all 2,000 unique NDRs over 40 pages in 42 calls, including two retries. Two checks of the deployed Worker showed its D1 intake advancing from 400 to 750 NDRs, with a matching timeline count and the cursor at page 16 on the second check. The automated tests covered two complete passes over the 2,000-event fixture, rate-limit cooldown, a lost response after a successful write, and overlapping confirmations with one effective write. The re-attempt write contract was also verified against the live sandbox in Phase 1.

## Phase 3 — Conversation, write-back, and safety (M3, M4, M6)

1. Start with localized opening and confirmation messages for all five reasons: unreachable customer, address issue, COD unavailable, refusal, and future delivery request. Use the preferred language when present. If it is missing, offer a language choice and adapt to the reply in English, Hindi, Hinglish, or Tamil. Cover Hindi and Tamil script in the core workflow.
2. Before adding inference to the conversation, implement its input and output safeguards. Keep names, phone numbers, addresses, and other identifying data out of prompts and logs. Collect raw address fields inside the app. Use validated model output to propose intent and fields, and let the app decide whether an action is allowed. Use approved replies for refund, discount, and free-delivery requests. Redirect off-topic messages and close politely on abuse.
3. Implement the re-attempt flow first. Ask for a new date and slot, validate today through three days ahead in IST excluding Sundays, and offer morning, afternoon, or evening. Repeat the details back and wait for customer confirmation. Log the confirmation, call `POST /v1/shipments/{awb}/reattempt` once per confirmed booking using Phase 2's retry mechanism, and record the TMS result. Reply that the re-attempt is booked once the TMS accepts it. Keep an uncertain result pending until it can be resolved safely.
4. Add other confirmed actions through the same write-back flow. For an address correction, collect the house number, landmark, city, and pincode, then validate serviceability before writing. For prepaid, write the confirmed payment-mode change and let the TMS send the payment link. For refusal or an order the customer insists they did not place, confirm the return request, write RTO, and close politely.
5. Handle explicit `STOP` before inference. Store customer-level suppression within the tenant, call the TMS opt-out endpoint, and allow at most one acknowledgment. Honor that suppression for the customer's later NDRs as well as the current shipment. Apply it to reminders, new openings, and operator replies.
6. Schedule one reminder after 30 minutes with no reply. Hand off to ops after another 30 minutes of silence, or sooner when the TMS indicates an imminent return. Cancel pending automation when the customer replies, opts out, or an operator takes ownership. Record messages, confirmations, write attempts and results, opt-outs, and handoffs on the shipment timeline.

**Exit check.** Verify a confirmed date and slot produces exactly one accepted booking and an auditable timeline, while silence or an unconfirmed slot produces no booking. Test all four languages, invalid dates and pincodes, confirmed refusal, abuse, off-topic requests, prohibited promises, reminder and handoff timing, and masked model requests. After `STOP`, start a different NDR for the same customer and check that it produces no outreach.

## Phase 4 — Customer chat and ops console (M5)

1. Serve a WhatsApp-style browser chat from the Worker. Give each demo conversation a private link. Verify scheduled intake posts the opening message in that chat within 30 minutes of the failed attempt and measure that interval using the TMS attempt timestamp and the chat message timestamp.
2. Add an authenticated ops console with a live, filterable queue, conversation history, shipment timeline, and human takeover with manual replies. Once an operator takes over, stop automated replies and reminders. Apply opt-out checks to operator sends.
3. Show contacted, resolved, median time to resolve, and re-attempts booked. For the demo, contacted means the opening message was posted in chat. Count a resolved conversation when it reaches a recorded final disposition. Measure resolution time from the failed attempt to that disposition. A pending write or a handoff awaiting action stays open.
4. If Phase 1 verified a delivery signal, retrieve it for eligible shipments within the existing TMS request budget and count each confirmed delivery once. Calculate the rescue rate over eligible NDR shipments that have had time to reach an outcome. If Phase 1 found no delivery signal, show **Confirmed rescue rate unavailable in sandbox** alongside the booked count. Use labeled simulated outcomes in tests for the rescue calculation.

**Exit check.** Complete a customer flow and take over from a separate operator session. Verify the bot and reminder scheduler stop sending after takeover, operator sends respect opt-out, and metrics reconcile with known cases and timestamps.

## Phase 5 — Evaluator, deployment, and submission

1. Use the same conversation and write-back logic for the env-gated evaluator routes.
   - `POST /api/eval/conversations` accepts `{"awb":"<awb>","tms_api_key":"<key>"}`. Read the shipment's NDR using that key and return `{"conversation_id":"<id>","messages":[{"text":"<opening message>"}]}`.
   - `POST /api/eval/conversations/{id}/messages` accepts `{"text":"<customer reply>"}`. Process the turn, including any required TMS write-back, before returning `{"messages":[{"text":"<agent reply>"}]}`. Verify the accepted TMS action is already observable by the time the grader receives a success reply.
2. Document local setup, the test command, deployment, Worker bindings and secrets, and how to run a demo against the sandbox. Publish the source to the required public repo.
3. Validate the final URL from a separate network, with an independent evaluator tenant. Run the grader routes, verify response shapes and remote state, exercise write recovery, check ops authentication, and confirm both evaluator routes are unavailable when the flag is disabled.
4. Verify polling and reminders work while the development computer is offline. Check quota usage and confirm the system handles temporary model or TMS unavailability without promising unconfirmed outcomes.
5. Prepare the organizer walkthrough. Rehearse explaining a wrong reschedule to the ops lead using the event timeline, explain the sandbox and channel scope, and describe what to measure in week one: time to first outreach, response and handoff rates, confirmed bookings and delivery outcomes where observable, and TMS write failures.
6. Once the exit check passes, submit the live link. Leave the evaluator enabled for grading and keep the deployment active at that URL through 31 January.

**Exit check.** A fresh sandbox tenant can complete a multilingual chat and its TMS write on the public URL. The background flow, agent safety, and ops view pass their gates. The walkthrough is ready and the exact URL to submit has been verified.

## After mandatory verification

- **Good to have (G1, G2).** The full 300-case scoring harness, cost per confirmed rescue, and configurable brand policies can follow the mandatory phases. Use representative fixtures as mandatory verification even if the full scoring harness is deferred.
- **Bonus.** Pincode serviceability and Hindi or Tamil script also appear in the bonus list. They are included above because the mandatory address flow and multilingual evaluation exercise them. Defer outbound voice calling because a no-card telephony option has not been verified for the live submission.
