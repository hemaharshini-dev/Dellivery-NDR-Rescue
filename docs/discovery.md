# Dellivery NDR Rescue pilot discovery

## Users and current workflow

About 18% of cash-on-delivery shipments fail on the first attempt and trigger a non-delivery report (NDR). Dellivery's 40-person NDR desk works from a spreadsheet and reaches roughly 35% of affected customers, often after the courier has marked the shipment for return. Each return to origin (RTO) costs the brand ₹150–₹200 in freight.

| User | What they need |
| --- | --- |
| Customer | Understand the failed attempt in their language and confirm a convenient slot, correct an address, switch to prepaid, or request a return. |
| NDR desk | See active conversations and shipment history, take over when needed, and follow up once the agent has handed off. |
| Courier | See the agreed action in the transport management system (TMS) before the next run. |
| Last-mile operations lead | Track response and resolution times, successful re-attempts, returns, and the number of shipments recovered. |

## Pilot scope

Poll open NDRs and start a reason-specific conversation in a WhatsApp-style web chat. Support English, Hindi, Hinglish, and Tamil. Collect and repeat the proposed action, then write it to the TMS once the customer confirms. Validate address serviceability and re-attempt slots before writing. The TMS sends prepaid links. For silence, remind once after 30 minutes and hand off after another 30 minutes. Honor `STOP` across shipments for the same customer, end abusive exchanges politely, and avoid promises of refunds, discounts, or free delivery.

Give operators a filterable queue, conversation history, shipment timeline, and manual takeover. Polling posts the opening automatically. Operators share the private sandbox chat link manually. The app records confirmed re-attempt bookings and the courier performs them. Automated link delivery needs verified recipient and channel information. Live WhatsApp, payment processing, and outbound voice are outside the pilot scope.

The public demo uses a dedicated test tenant. Live Ops shows shipments from scheduled intake, and the grader uses the tenant associated with its supplied key. The guided demo and Live Ops tour let reviewers explore each workflow separately.

## Success measures

| Measure | Pilot definition and target |
| --- | --- |
| First outreach | Elapsed time from the failed attempt to the opening message posted in chat. Target within **30 minutes**. Customer receipt is a separate production measurement. |
| RTO rate | Share of eligible shipments for pilot brands that end in RTO, using the same cohort definition as the 31% baseline. Target **below 24% in four weeks**. |
| Re-attempt success | Share of completed re-attempts that result in confirmed delivery. Target **above 70% in four weeks**. Report accepted re-attempt bookings separately. |
| Median resolution time | Elapsed time from failed attempt to a recorded final disposition, including any confirmed TMS write. Target **under two hours**. Pending writes and waits for operator action remain open. |
| Rescue rate | Confirmed deliveries among unique shipments with an accepted action and a confirmed terminal delivery or return. Report unavailable until the sandbox exposes a terminal outcome. |
| Cost per confirmed rescue | Tracked pilot spend in INR divided by confirmed deliveries in the same cohort. Report unavailable when the cohort has no confirmed deliveries. |

## Main risks and checks

| Risk | Control and verification |
| --- | --- |
| Delayed or missed events | Poll all pages on a schedule, deduplicate intake, and measure first-message latency under the 30-request-per-minute TMS limit. |
| Duplicate booking after an ambiguous response | Save a stable idempotency key before writing. Test a successful reschedule whose response is lost, then verify one effective booking. |
| Wrong shipment action or invalid address | Offer eligible IST dates and slots in the picker, validate the resulting action or pincode, require customer confirmation, and record the TMS result before reporting success. |
| Privacy or unwanted outreach | Keep identifying data out of model requests and logs, enforce opt-out across a customer's shipments, and stop automation on operator takeover. |
| Model quality or free-tier limits | Test all four languages using masked examples. Record response quality, token usage, and latency. Use localized replies for common steps and route uncertain conversations to ops. |
| Incomplete outcome data | Verify TMS shipment status and timeline in Phase 1. Keep the confirmed rescue metric unavailable if the sandbox cannot provide delivery outcomes. |

Sources include the [client brief](../client_brief.md), [kickoff transcript](../kickoff_transcript.md), [problem statement](../DelliveryNDRRescueProblemstatement.docx), and [TMS reference](../TMSsandboxcontent.docx).
