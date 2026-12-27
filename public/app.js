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
const operatorForm = find("operator-form");
const takeover = find("takeover");
const messagesView = find("messages");
const timelineView = find("timeline");
const feedback = find("feedback");
const modePicker = start.elements.mode;
const outageOption = find("outage-option");
const labels = {
  ndr_received: "Failed delivery recorded", agent_message: "Agent message", customer_message: "Customer message",
  action_confirmed: "Customer confirmed the action", action_attempt: "TMS write",
  action_pending: "TMS write pending", action_result: "TMS result",
  ops_handoff: "Handed to ops", ops_takeover: "Operator took over",
  operator_message: "Operator replied", reminder: "Reminder sent",
};
const actions = {
  reattempt: "Re-attempt booking", address: "Address update", "payment-mode": "Prepaid conversion",
  rto: "Return", "opt-out": "Opt-out",
};
const states = {
  open: "Open", pending: "Awaiting TMS confirmation", closed: "Resolved", handoff: "Waiting for ops", opted_out: "Opted out",
};
const copy = {
  en: { slot: (date) => `Please deliver on ${date} in the afternoon.`, yes: "Yes, correct" },
  hi: { slot: (date) => `${date} को दोपहर में भेज दीजिए।`, yes: "हाँ, सही है" },
  hinglish: { slot: (date) => `${date} ko dopahar mein bhej dijiye.`, yes: "Haan sahi hai" },
  ta: { slot: (date) => `${date} மதியம் அனுப்புங்கள்.`, yes: "ஆம், சரி" },
};
const indiaTime = new Intl.DateTimeFormat("en-IN", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" });
let active = null;
let version = 0;
let polling = false;
let busy = false;
let snapshot = null;
let messageKey = "";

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
  if (!active) showDemoMode();
}

async function api(path, { body, token } = {}) {
  const headers = {};
  if (body) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(path, { method: body ? "POST" : "GET", headers, body: body && JSON.stringify(body), cache: "no-store" });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "The chat is temporarily unavailable.");
  return data;
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function updateControls() {
  const closed = !snapshot || ["closed", "opted_out"].includes(snapshot.status);
  startButton.disabled = busy;
  for (const item of customerForm.elements) item.disabled = !active || busy || closed;
  for (const item of operatorForm.elements) item.disabled = !active?.operatorToken || busy || closed || snapshot.owner !== "operator";
  takeover.disabled = !active?.operatorToken || busy || closed || snapshot.owner === "operator";
  operatorForm.elements.message.placeholder = snapshot?.owner === "operator" ? "Reply as the operator" : "Take over to reply";
  find("quick-actions").hidden = liveCustomer || !active || closed || busy || snapshot?.owner === "operator";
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
  summary.dataset.outcome = last?.status ?? "idle";
  if (last) {
    const transport = sandbox ? "organizer sandbox" : "simulation";
    summary.textContent = `${actions[last.action]} · ${last.status} in ${transport}`;
  } else {
    summary.textContent = sandbox ? "A booking appears here after the organizer’s sandbox accepts it."
      : "A booking appears here after the simulated TMS accepts it.";
  }
  const rows = [...data.timeline].reverse().map((event) => {
    const row = element("li");
    row.dataset.event = event.event_type;
    const date = new Date(event.at);
    const time = element("time", indiaTime.format(date));
    time.dateTime = event.at;
    const label = labels[event.event_type] || event.event_type;
    row.append(time, element("span", event.detail ? `${label} · ${actions[event.detail] || event.detail}` : label));
    return row;
  });
  timelineView.replaceChildren(...rows);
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
    } finally {
      startLabel.textContent = "Start demo";
    }
  });
});
modePicker.addEventListener("change", syncModePicker);
syncModePicker();

for (const [form, suffix] of [[customerForm, "messages"], [operatorForm, "operator-message"]]) {
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const text = form.elements.message.value.trim();
    if (!active || !text) return;
    act(async () => {
      await api(`${chatPath(active.id)}/${suffix}`, {
        body: { text }, token: form === operatorForm ? active.operatorToken : active.customerToken,
      });
      form.reset();
      await refresh();
    });
  });
}

takeover.addEventListener("click", () => act(async () => {
  await api(`/api/demo/conversations/${active.id}/takeover`, { body: {}, token: active.operatorToken });
  await refresh();
}));

function nextSlotDate() {
  const today = Math.floor((Date.now() + 19_800_000) / 86_400_000) * 86_400_000;
  const tomorrow = new Date(today + 86_400_000);
  return new Date(tomorrow.getTime() + (tomorrow.getUTCDay() === 0 ? 86_400_000 : 0)).toISOString().slice(0, 10);
}

find("quick-actions").addEventListener("click", (event) => {
  const suggestion = event.target.closest("button")?.dataset.sample;
  const language = copy[active?.language] || copy.en;
  if (suggestion === "slot") customerForm.elements.message.value = language.slot(nextSlotDate());
  if (suggestion === "confirm") customerForm.elements.message.value = language.yes;
  if (suggestion === "stop") customerForm.elements.message.value = "STOP";
  if (suggestion) customerForm.elements.message.focus();
});

try {
  const prior = customerOnly ? { id: query.get("chat"), customerToken: liveCustomer ? location.hash.slice(1) : undefined }
    : JSON.parse(sessionStorage.getItem("dellivery-demo") || "null");
  if (prior?.id) {
    if (!customerOnly && prior.mode) {
      modePicker.value = prior.mode;
      syncModePicker();
    }
    setActive(prior);
    refresh().catch((error) => showFeedback(error.message));
  }
} catch {}
setInterval(() => {
  if (!document.hidden && !busy) refresh().catch((error) => showFeedback(error.message));
}, 5_000);
