# Dellivery NDR rescue: pilot pack (v1.1) (India AI Open, Round 2, FDE Build)

- client_brief.md: what Dellivery wants and the constraints.
- kickoff_transcript.md: the kick-off call. Messy, like real ones.
- ndr_events.jsonl: 2,000 NDR events as the TMS sandbox seeds them.
- sample_conversations.jsonl: 300 customer conversations (English, Hindi, Hinglish, Tamil) with the gold outcome for each, for your eval harness. customer_turns are what the customer writes, in order; an empty list means the customer never replies.

TMS sandbox: https://d2fx6o52qv8n2b.cloudfront.net (docs at /). Create a key with POST /v1/sandbox/tenants. Each key gets its own copy of these 2,000 NDR events, with its own AWB and NDR id prefix and fresh attempt times.

## Run the app and tests

Use Node.js 22 and npm. The browser demo runs with an isolated simulated TMS and does not need a sandbox key.

```sh
npm ci
npm test
npx wrangler d1 migrations apply dellivery-ndr-rescue --local
npx wrangler dev --var ENABLE_EVAL:false
```

## Hosted configuration

Use a Cloudflare Worker with the D1 and Workers AI bindings in `wrangler.jsonc`. To deploy to a different Cloudflare account, set the D1 database ID in that file. Store `TMS_API_KEY` for scheduled intake, `OPS_TOKEN` for the live operator console, and `EVAL_SESSION_KEY` for grader sessions as Worker secrets. `EVAL_SESSION_KEY` is a base64-encoded random 32-byte encryption key. Keep the same value across deployments so existing grader conversations can continue.

```sh
npx wrangler d1 migrations apply dellivery-ndr-rescue --remote
npm run deploy
```

The [hosted demo](https://dellivery-ndr-rescue.ellivery------escue.workers.dev/) runs against the simulator. The [live ops console](https://dellivery-ndr-rescue.ellivery------escue.workers.dev/ops) uses protected access and shows the stored organizer sandbox data.

In live ops, open a conversation and select **Copy private chat link**. The recipient can use that link to post to the sandbox conversation. Share links only with the intended customer or evaluator. The app does not send the links automatically. Rotating the operator credential revokes previously issued customer links.

The confirmed rescue rate covers cases with a TMS-confirmed terminal delivery or return after an accepted action. A scheduled re-attempt alone leaves the outcome unknown. The metric stays unavailable until at least one terminal outcome is observed. The latest sandbox checks created a fresh tenant and test NDR, and the hosted grader opened the live chat and returned a Tamil reply. The original pending booking was retried with its stored key and produced exactly one booking event in the sandbox shipment history.

## Grader endpoints

Set `ENABLE_EVAL=true` to expose the grader endpoints. They use the organizer's sandbox with the evaluator-supplied key. The Worker encrypts that key in D1 so the message endpoint can reuse it without receiving it again.

| Method and path | Request | Successful response |
| --- | --- | --- |
| `POST /api/eval/conversations` | `{"awb":"<awb>","tms_api_key":"<key>"}` | `{"conversation_id":"<id>","messages":[{"text":"<opening>"}]}` |
| `POST /api/eval/conversations/{id}/messages` | `{"text":"<customer message>"}` | `{"messages":[{"text":"<reply>"}]}` |

A customer confirmation waits for the TMS write outcome. If retries exhaust without confirmation, the conversation shows the booking as pending. Run `npm test` to exercise the grader contract and failure recovery with simulated TMS responses.
