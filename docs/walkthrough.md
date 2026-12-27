# Dellivery NDR Rescue walkthrough

## Three-minute demo

1. Open the [hosted demo](https://dellivery-ndr-rescue.ellivery------escue.workers.dev/) and select **App guide** for the short tour. Choose **Reschedule a delivery** and click **Start demo**. The default creates a fresh test shipment in the organizer sandbox, with no saved language preference.
2. Choose a **Delivery date** and **Delivery slot**, then click **Send slot choice**. You can also type a reply. **Slot choice sent** stays disabled while the selection matches the proposal. Change the date or slot to send a correction. Review the latest proposal, then click **Confirm and send**. Use **View demo result** to show the saved date, slot, and result in **Demo Ops**. Select **Include messages** to see chat events alongside the milestones.
3. Open **Demo settings**, select **Simulated TMS**, enable **Simulate a TMS outage**, and start a new demo. Repeat the same steps to show what a pending write looks like. The assistant reports a booking only after TMS acceptance.
4. Start another demo, open **Open customer view**, and click **Take over** in the original tab. Send an operator reply and show it in the customer view. A customer response during takeover remains in the conversation for ops.
5. Open [Live Ops](https://dellivery-ndr-rescue.ellivery------escue.workers.dev/ops) and select **Live Ops guide**. Sign in with your private operator key. This queue contains shipments from scheduled sandbox intake. Set **Status** to **Resolved**, click **Apply**, and open an existing booking's AWB to see the confirmation, write attempts, and saved date and slot.

## Manual grader check

Run the following in PowerShell 7. It creates a tenant and a test AWB in that tenant, then checks the grader opening and language switch without confirming a shipment action.

```powershell
$tms = "https://d2fx6o52qv8n2b.cloudfront.net"
$url = "https://dellivery-ndr-rescue.ellivery------escue.workers.dev/api/eval/conversations"
$id = [guid]::NewGuid().ToString("N")
$tenant = Invoke-RestMethod "$tms/v1/sandbox/tenants" -Method Post -ContentType "application/json" `
  -Headers @{ "Idempotency-Key" = "walkthrough-tenant-$id" } `
  -Body (@{ name = "Walkthrough $id" } | ConvertTo-Json)
$key = $tenant.api_key ?? $tenant.key ?? $tenant.apiKey
if (-not $key) { throw "The sandbox did not return a key." }
$shipment = Invoke-RestMethod "$tms/v1/sandbox/ndr" -Method Post -ContentType "application/json" `
  -Headers @{ Authorization = "Bearer $key"; "Idempotency-Key" = "walkthrough-ndr-$id" } `
  -Body (@{ reason_code = "CUSTOMER_NOT_REACHABLE"; language = "en"; customer_name = "Grader Test" } | ConvertTo-Json)
$chat = Invoke-RestMethod $url -Method Post -ContentType "application/json" `
  -Body (@{ awb = $shipment.awb; tms_api_key = $key } | ConvertTo-Json)
$chat | ConvertTo-Json -Depth 4
Invoke-RestMethod "$url/$($chat.conversation_id)/messages" -Method Post -ContentType "application/json; charset=utf-8" `
  -Body (@{ text = "தமிழ்" } | ConvertTo-Json) | ConvertTo-Json -Depth 4
```

Expect an English opening with a conversation ID, followed by a Tamil reply. The API key stays in the PowerShell session.

## If the ops lead asks about a wrong reschedule

> I’ll take ownership and check the shipment timeline against what the customer confirmed. If the TMS result is pending, I’ll check the shipment status and history before retrying, using the original request key if we need to resolve an uncertain response. If the TMS accepted the wrong slot, I’ll confirm the intended date with the customer and coordinate the correction through the approved ops workflow. I’ll tell the customer where the request stands and record what happened on the shipment.

## Scope and first-week measures

The scheduled Worker posts the opening in the private web chat. An operator opens a scheduled case in **Live Ops**, selects **Copy private chat link**, and shares it manually. Posting the opening, delivering the link, and the customer reading it are separate events. TMS acceptance schedules a re-attempt. The courier performs the delivery, and a later TMS outcome is needed to calculate rescue rate and cost. Both metrics are unavailable for the current sandbox cohort.

| Measure | What to count |
| --- | --- |
| Time to first outreach | Failed-attempt timestamp to the opening message. Compare fresh NDRs against the 30-minute target, and report delivery or receipt separately if the production channel provides it. |
| Customer response | Share of contacted customers who reply, split by language and reason where sample sizes allow. |
| Handoff | Share of conversations handed to ops, including silence after one reminder and requests requiring an operator. |
| Bookings and outcomes | TMS-accepted bookings, reported separately from confirmed deliveries and returns. Use matching pilot-brand cohorts for the RTO comparison. |
| Write failures | TMS failures and pending writes, including recovery time and duplicate-booking incidents. |
| Resolution time | Median time from the failed attempt to a recorded final disposition. |
