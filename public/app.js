import { actionLabels, formatReattempt, shipmentTimeline } from "./shipment-timeline.js";

const find = (id) => document.getElementById(id);
const query = new URLSearchParams(location.search);
const customerOnly = query.has("chat");
const liveCustomer = customerOnly && query.get("live") === "1";
document.body.classList.toggle("customer-only", customerOnly);
document.body.classList.toggle("live-customer", liveCustomer);
const start = find("start-form");
const startLabel = find("start-label");
const startButton = start.querySelector("button[type=submit]");
const customerForm = find("customer-form");
const slotPicker = find("booking-picker");
const operatorForm = find("operator-form");
const takeover = find("takeover");
const messagesView = find("messages");
const feedback = find("feedback");
const modePicker = start.elements.mode;
const outageOption = find("outage-option");
const fallback = find("sandbox-fallback");
const guide = find("chat-guide");
const guidedReply = find("guided-reply");
const demoStop = find("demo-stop");
const states = {
  open: "Open", pending: "Awaiting TMS confirmation", closed: "Resolved", handoff: "Waiting for ops", opted_out: "Opted out",
};
const copy = {
  en: {
    slot: (date) => `Please deliver on ${date} in the afternoon.`, yes: "Yes, correct", address: "Correct address:",
    prepaid: "Can I pay online instead of cash?", return: "I never ordered this. Cancel it.",
  },
  hi: {
    slot: (date) => `${date} को दोपहर में भेज दीजिए।`, yes: "हाँ, सही है", address: "पता गलत है।",
    prepaid: "नकद नहीं था। क्या मैं ऑनलाइन भुगतान कर सकता हूँ?", return: "अब नहीं चाहिए, वापस ले जाइए।",
  },
  hinglish: {
    slot: (date) => `${date} ko dopahar mein bhej dijiye.`, yes: "Haan sahi hai", address: "Address galat hai.",
    prepaid: "Bhaiya, UPI payment link chahiye.", return: "Nahi chahiye, parcel wapas bhej do.",
  },
  ta: {
    slot: (date) => `${date} மதியம் அனுப்புங்கள்.`, yes: "ஆம், சரி", address: "முகவரி தவறு.",
    prepaid: "பணம் செலுத்தும் இணைப்பு வேண்டும்.", return: "இந்தப் பார்சலை நான் ஆர்டர் செய்யவில்லை. திருப்பி அனுப்புங்கள்.",
  },
};
const bookingCopy = {
  en: { locale: "en-IN", date: "Delivery date", slot: "Delivery slot", send: "Send slot choice", sent: "Slot choice sent",
    slots: { morning: "Morning", afternoon: "Afternoon", evening: "Evening" } },
  hi: { locale: "hi-IN", date: "डिलीवरी की तारीख", slot: "डिलीवरी का समय", send: "चुना समय भेजें", sent: "चुना समय भेज दिया",
    slots: { morning: "सुबह", afternoon: "दोपहर", evening: "शाम" } },
  hinglish: { locale: "en-IN", date: "Delivery date", slot: "Delivery ka samay", send: "Chuna slot bhejein", sent: "Slot bhej diya",
    slots: { morning: "Subah", afternoon: "Dopahar", evening: "Shaam" } },
  ta: { locale: "ta-IN", date: "விநியோகத் தேதி", slot: "விநியோக நேரம்", send: "நேரத்தை அனுப்பவும்", sent: "நேரம் அனுப்பப்பட்டது",
    slots: { morning: "காலை", afternoon: "மதியம்", evening: "மாலை" } },
};
const indiaTime = new Intl.DateTimeFormat("en-IN", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" });
const timeline = shipmentTimeline(find("timeline"), find("timeline-messages"), (at) => indiaTime.format(new Date(at)));
let active = null;
let version = 0;
let polling = false;
let busy = false;
let snapshot = null;
let messageKey = "";
let pickerKey = "";

function showFeedback(text = "") { feedback.textContent = text; }

function showDemoMode(mode = active?.mode ?? modePicker.value) {
  find("demo-notice").textContent = mode === "sandbox"
    ? "This demo uses test shipments in the organizer’s TMS sandbox. Use sample customer details."
    : "This demo uses test shipments and simulated TMS responses.";
}

function syncModePicker() {
  const simulationSelected = modePicker.value === "simulation";
  outageOption.hidden = !simulationSelected;
  start.elements.failWrites.disabled = !simulationSelected;
  if (simulationSelected) fallback.hidden = true;
  if (!active) showDemoMode();
}

async function api(path, { body, token } = {}) {
  const headers = {};
  if (body) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(path, { method: body ? "POST" : "GET", headers, body: body && JSON.stringify(body), cache: "no-store" });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || "The chat is temporarily unavailable.");
    error.status = response.status;
    throw error;
  }
  return data;
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function nextDemoAction(data) {
  const language = copy[data.language] ?? copy.en;
  if (data.status === "pending") {
    return { hint: "The TMS hasn’t confirmed your request yet.", label: "Retry confirmation", text: data.awaitingConfirmation ? language.yes : "" };
  }
  if (data.status === "closed" || data.status === "opted_out" || data.status === "handoff") {
    const hint = { closed: "Review what happened in the shipment timeline.",
      opted_out: "This shipment is opted out of delivery chat messages.",
      handoff: "The conversation is waiting for an operator." }[data.status];
    return { hint };
  }
  if (data.awaitingConfirmation) {
    return { hint: "Review the details in chat before approving the request.", label: "Confirm and send", text: language.yes };
  }
  if (data.bookingPicker?.dates.length) {
    return { hint: "Choose a date and slot below or type your own.", label: "Send sample slot",
      text: language.slot(data.bookingPicker.dates[0]) };
  }
  switch (data.reason) {
    case "ADDRESS_ISSUE": {
      const address = data.mode === "sandbox" ? "city: Mumbai, PIN 400021" : "city: Pune, PIN 411001";
      return { hint: "Try a sample address or type your own test details.", label: "Send sample address",
        text: `${language.address} House 14, Hill Road, near Post Office, ${address}` };
    }
    case "COD_NOT_READY":
      return { hint: "Ask to switch from cash to online payment.", label: "Ask to pay online", text: language.prepaid };
    case "CUSTOMER_REFUSED":
      return { hint: "Ask the assistant to return the parcel.", label: "Ask to return parcel", text: language.return };
    case "CUSTOMER_NOT_REACHABLE":
      return { hint: "Send STOP to end delivery chat messages.", label: "Send STOP", text: "STOP" };
    default:
      return { hint: "Type a message to continue." };
  }
}

function updateGuide() {
  guide.hidden = liveCustomer || !snapshot || snapshot.owner === "operator";
  if (guide.hidden) return;
  const next = nextDemoAction(snapshot);
  find("chat-next").textContent = next.hint;
  find("quick-actions").hidden = !next.text;
  guidedReply.textContent = next.label ?? "";
  guidedReply.disabled = busy || !next.text;
  demoStop.hidden = next.text === "STOP";
  demoStop.disabled = busy;
  find("demo-result").hidden = !active?.operatorToken || snapshot.status === "open";
}

function updateControls() {
  const closed = !snapshot || ["closed", "opted_out"].includes(snapshot.status);
  startButton.disabled = busy;
  for (const item of customerForm.elements) item.disabled = !active || busy || closed;
  for (const item of operatorForm.elements) item.disabled = !active?.operatorToken || busy || closed || snapshot.owner !== "operator";
  takeover.disabled = !active?.operatorToken || busy || closed || snapshot.owner === "operator";
  operatorForm.elements.message.placeholder = snapshot?.owner === "operator" ? "Reply as the operator" : "Take over to reply";
  updateGuide();
  updatePicker();
}

function updatePicker() {
  const choices = snapshot?.bookingPicker;
  slotPicker.hidden = !choices;
  if (!choices) {
    pickerKey = "";
    return;
  }
  const { date, slot } = slotPicker.elements;
  const submit = find("picker-send");
  const labels = bookingCopy[snapshot.language] ?? bookingCopy.en;
  const key = JSON.stringify([active.id, snapshot.language, choices]);
  if (key !== pickerKey) {
    const dateLabel = new Intl.DateTimeFormat(labels.locale, {
      weekday: "short", day: "numeric", month: "short", timeZone: "UTC",
    });
    find("picker-date-label").textContent = labels.date;
    find("picker-slot-label").textContent = labels.slot;
    slotPicker.setAttribute("aria-label", `${labels.date}, ${labels.slot}`);
    date.replaceChildren(new Option("—", ""), ...choices.dates.map((value) =>
      new Option(dateLabel.format(new Date(`${value}T00:00:00Z`)), value)));
    slot.replaceChildren(new Option("—", ""), ...Object.entries(labels.slots).map(([value, label]) => new Option(label, value)));
    date.value = choices.date ?? "";
    slot.value = choices.slot ?? "";
    pickerKey = key;
  }
  const matchesProposal = choices.proposed && date.value === choices.date && slot.value === choices.slot;
  date.disabled = slot.disabled = busy;
  submit.textContent = matchesProposal ? labels.sent : labels.send;
  submit.disabled = busy || !date.value || !slot.value || matchesProposal;
}

function renderChat(data) {
  const humanInControl = data.owner === "operator" && data.status !== "opted_out";
  const status = find("chat-state");
  status.dataset.state = humanInControl ? "operator" : data.status;
  status.textContent = humanInControl ? "Operator in control" : states[data.status] || data.status;
  const key = data.messages.map((message) => message.id).join(",");
  if (key !== messageKey) {
    const sender = { agent: "Delivery assistant", customer: "Customer", operator: "Operator" };
    const bubbles = data.messages.map((message) => {
      const bubble = element("div", null, `message ${message.sender}`);
      const meta = element("div", "", "message-meta");
      meta.append(element("strong", sender[message.sender]));
      const sentAt = new Date(message.at);
      if (Number.isFinite(sentAt.valueOf())) {
        const time = element("time", indiaTime.format(sentAt));
        time.dateTime = message.at;
        meta.append(time);
      }
      bubble.append(meta, element("p", message.text));
      return bubble;
    });
    messagesView.replaceChildren(...bubbles);
    messagesView.scrollTop = messagesView.scrollHeight;
    messageKey = key;
  }
}

function renderOps(data) {
  const sandbox = data.mode === "sandbox";
  find("ops-state").textContent = data.owner === "operator" ? "Human takeover active" : "Automation owns this chat";
  const shipment = find("demo-shipment");
  shipment.hidden = !sandbox;
  if (sandbox) shipment.textContent = `Sandbox shipment ${data.awb}`;
  const last = data.actions.at(-1);
  const summary = find("action-summary");
  const status = find("action-status");
  summary.dataset.outcome = last?.status ?? "idle";
  if (last) {
    const transport = sandbox ? "organizer sandbox" : "simulation";
    status.textContent = `${actionLabels[last.action]} · ${last.status} in ${transport}`;
  } else {
    status.textContent = sandbox ? "A booking appears here after the organizer’s sandbox accepts it."
      : "A booking appears here after the simulated TMS accepts it.";
  }
  const slot = find("action-slot");
  slot.textContent = formatReattempt(last);
  slot.hidden = !slot.textContent;
  timeline.update([...data.timeline].reverse());
}

async function refresh() {
  if (!active || polling) return;
  const id = active.id;
  const requestedAt = version;
  polling = true;
  try {
    const path = chatPath(id);
    const data = active.operatorToken
      ? await api(`${path}/ops`, { token: active.operatorToken })
      : await api(path, { token: active.customerToken });
    if (requestedAt !== version) return;
    snapshot = data;
    if (!liveCustomer) showDemoMode(data.mode ?? "simulation");
    renderChat(data);
    if (active.operatorToken) renderOps(data);
    updateControls();
  } finally {
    polling = false;
  }
}

function chatPath(id) {
  return `/api/${liveCustomer ? "customer" : "demo"}/conversations/${encodeURIComponent(id)}`;
}

async function act(action) {
  if (busy) return;
  busy = true;
  updateControls();
  showFeedback();
  try { await action(); } catch (error) { showFeedback(error.message); } finally {
    busy = false;
    updateControls();
  }
}

function setActive(value) {
  version++;
  timeline.reset();
  active = value;
  snapshot = null;
  messageKey = "";
  const link = find("customer-link");
  link.href = `/?chat=${encodeURIComponent(value.id)}`;
  link.hidden = customerOnly;
  updateControls();
}

start.addEventListener("submit", (event) => {
  event.preventDefault();
  act(async () => {
    const form = new FormData(start);
    const reason = form.get("reason"), language = form.get("language");
    fallback.hidden = true;
    startLabel.textContent = "Starting…";
    try {
      const result = await api("/api/demo/conversations", {
        body: { reason, language, mode: form.get("mode"), failWrites: form.has("failWrites") },
      });
      const session = { ...result, language };
      sessionStorage.setItem("dellivery-demo", JSON.stringify(session));
      setActive(session);
      showDemoMode(session.mode);
      await refresh();
      if (matchMedia("(max-width: 700px)").matches) messagesView.closest(".chat").scrollIntoView();
    } catch (error) {
      fallback.hidden = form.get("mode") !== "sandbox" || error.status !== 503;
      throw error;
    } finally {
      startLabel.textContent = "Start demo";
    }
  });
});
modePicker.addEventListener("change", syncModePicker);
fallback.addEventListener("click", () => {
  modePicker.value = "simulation";
  find("demo-settings").open = true;
  syncModePicker();
  start.requestSubmit();
});
syncModePicker();

function sendChatMessage(text, form) {
  if (!active || !text) return;
  const operator = form === operatorForm;
  return act(async () => {
    await api(`${chatPath(active.id)}/${operator ? "operator-message" : "messages"}`, {
      body: { text }, token: operator ? active.operatorToken : active.customerToken,
    });
    form?.reset();
    await refresh();
  });
}

for (const form of [customerForm, operatorForm]) {
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    sendChatMessage(form.elements.message.value.trim(), form);
  });
}

slotPicker.addEventListener("change", updatePicker);
slotPicker.addEventListener("submit", (event) => {
  event.preventDefault();
  if (find("picker-send").disabled) return;
  const choices = snapshot?.bookingPicker;
  const { date, slot } = slotPicker.elements;
  const labels = bookingCopy[snapshot?.language] ?? bookingCopy.en;
  const selected = labels.slots[slot.value];
  if (choices?.dates.includes(date.value) && selected) sendChatMessage(`${date.value} ${selected.toLowerCase()}`);
});

takeover.addEventListener("click", () => act(async () => {
  await api(`/api/demo/conversations/${active.id}/takeover`, { body: {}, token: active.operatorToken });
  await refresh();
}));

function sendGuidedReply(text) {
  if (!text || busy || customerForm.elements.message.disabled) return;
  customerForm.elements.message.value = text;
  customerForm.requestSubmit();
}

guidedReply.addEventListener("click", () => {
  if (snapshot) sendGuidedReply(nextDemoAction(snapshot).text);
});
demoStop.addEventListener("click", () => sendGuidedReply("STOP"));

try {
  const prior = customerOnly ? { id: query.get("chat"), customerToken: liveCustomer ? location.hash.slice(1) : undefined }
    : JSON.parse(sessionStorage.getItem("dellivery-demo") || "null");
  if (prior?.id) {
    if (!customerOnly && prior.mode) {
      modePicker.value = prior.mode;
      start.elements.language.value = prior.language ?? "";
      if (prior.mode === "simulation") find("demo-settings").open = true;
      syncModePicker();
    }
    setActive(prior);
    refresh().catch((error) => showFeedback(error.message));
  }
} catch {}
setInterval(() => {
  if (!document.hidden && !busy) refresh().catch((error) => showFeedback(error.message));
}, 5_000);
