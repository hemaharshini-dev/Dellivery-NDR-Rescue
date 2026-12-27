const labels = {
  ndr_received: "Failed delivery recorded",
  agent_message: "Agent message",
  customer_message: "Customer message",
  action_confirmed: "Customer confirmed the action",
  action_attempt: "TMS write",
  action_pending: "TMS write pending",
  action_result: "TMS result",
  ops_handoff: "Handed to ops",
  ops_takeover: "Operator took over",
  operator_message: "Operator replied",
  reminder: "Reminder sent",
  shipment_outcome: "Confirmed shipment outcome",
};

export const actionLabels = {
  reattempt: "Re-attempt booking",
  address: "Address update",
  "payment-mode": "Prepaid conversion",
  rto: "Return",
  "opt-out": "Opt-out",
};

const messageEvents = new Set(["agent_message", "customer_message", "operator_message"]);
const bookingDate = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone: "Asia/Kolkata" });

export function formatReattempt(action) {
  if (action?.action !== "reattempt" || !/^\d{4}-\d{2}-\d{2}$/u.test(action.booking_date)
      || !["morning", "afternoon", "evening"].includes(action.booking_slot)) return "";
  const date = new Date(action.booking_date + "T00:00:00Z");
  return Number.isFinite(date.valueOf()) ? `${bookingDate.format(date)} · ${action.booking_slot} (IST)` : "";
}

export function shipmentTimeline(list, toggle, formatTime) {
  let events = [];
  let rendered = "";
  let showMessages = false;

  function render() {
    const latestAgent = events.find((event) => event.event_type === "agent_message");
    const milestones = events.filter((event) => !messageEvents.has(event.event_type) || event === latestAgent);
    toggle.hidden = events.length === milestones.length;
    toggle.setAttribute("aria-pressed", String(showMessages));
    const rows = (showMessages ? events : milestones).map((event) => {
      const row = document.createElement("li");
      row.dataset.event = event.event_type;
      const time = document.createElement("time");
      time.dateTime = event.at;
      time.textContent = formatTime(event.at);
      const text = document.createElement("span");
      const label = !showMessages && event === latestAgent ? "Latest agent message" : labels[event.event_type] ?? event.event_type;
      text.textContent = event.detail ? `${label} · ${actionLabels[event.detail] ?? event.detail}` : label;
      row.append(time, text);
      return row;
    });
    if (!rows.length) {
      const empty = document.createElement("li");
      empty.className = "empty";
      empty.textContent = "No events recorded.";
      rows.push(empty);
    }
    list.replaceChildren(...rows);
  }

  toggle.addEventListener("click", () => {
    showMessages = !showMessages;
    render();
    list.scrollTop = 0;
  });
  return {
    update(next) {
      const signature = JSON.stringify(next);
      if (signature === rendered) return;
      rendered = signature;
      events = next;
      render();
    },
    reset() {
      events = [];
      rendered = "";
      showMessages = false;
      toggle.hidden = true;
      toggle.setAttribute("aria-pressed", "false");
      list.scrollTop = 0;
    },
  };
}
