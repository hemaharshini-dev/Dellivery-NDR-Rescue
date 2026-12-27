# Dellivery NDR Rescue walkthrough

## Three-minute demo

1. Open the [hosted demo](https://dellivery-ndr-rescue.ellivery------escue.workers.dev/), select **Reschedule a delivery**, and click **Start demo**. The default creates a fresh test shipment in the organizer sandbox.
2. Click **Send sample slot**. Read the proposed date and slot, then click **Confirm and send**. Use **View demo result** to show the saved date, slot, and TMS result in **Demo Ops** beside the chat. Select **Include messages** to see chat events alongside the milestones.
3. Open **Demo settings**, select **Simulated TMS**, enable **Simulate a TMS outage**, and start a new demo. Repeat the same steps to show what a pending write looks like. The assistant reports a booking only after TMS acceptance.
4. Start another demo, open **Open customer view**, and click **Take over** in the original tab. Send an operator reply and show it in the customer view. A customer response during takeover remains in the conversation for ops.
5. Open [Live Ops](https://dellivery-ndr-rescue.ellivery------escue.workers.dev/ops) using your private operator credential. This queue contains shipments from scheduled sandbox intake. Set **Status** to **Resolved**, click **Apply**, and open the booking's AWB to see the original confirmation, failed attempts, and accepted retry. The public grader endpoints use the organizer TMS with the grader's own key.

## If the ops lead asks about a wrong reschedule

> I’ll take ownership and check the shipment timeline against what the customer confirmed. If the TMS result is pending, I’ll check the shipment status and history before retrying, using the original request key if we need to resolve an uncertain response. If the TMS accepted the wrong slot, I’ll confirm the intended date with the customer and coordinate the correction through the approved ops workflow. I’ll tell the customer where the request stands and record what happened on the shipment.

## Scope and first-week measures

The demo exercises a browser chat. Real customer link distribution and physical delivery are outside the demo. The live queue shows stored sandbox records. The sandbox booking status confirms a scheduled re-attempt, and the rescue metric needs a later TMS delivery event. Confirmed rescue rate is unavailable for the current sandbox cohort.

| Measure | What to count |
| --- | --- |
| Time to first outreach | Failed-attempt timestamp to the opening message. Compare fresh NDRs against the 30-minute target, and report delivery or receipt separately if the production channel provides it. |
| Customer response | Share of contacted customers who reply, split by language and reason where sample sizes allow. |
| Handoff | Share of conversations handed to ops, including silence after one reminder and requests requiring an operator. |
| Bookings and outcomes | TMS-accepted bookings, reported separately from confirmed deliveries and returns. Use matching pilot-brand cohorts for the RTO comparison. |
| Write failures | TMS failures and pending writes, including recovery time and duplicate-booking incidents. |
| Resolution time | Median time from the failed attempt to a recorded final disposition. |
