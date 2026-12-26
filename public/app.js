const find = (id) => document.getElementById(id);
const query = new URLSearchParams(location.search);
const customerOnly = query.has("chat");
document.body.classList.toggle("customer-only", customerOnly);
const start = find("start-form");
const customerForm = find("customer-form");
const operatorForm = find("operator-form");
const takeover = find("takeover");
const messagesView = find("messages");
const timelineView = find("timeline");
const feedback = find("feedback");
const labels = {
  ndr_received: "Failed delivery recorded", agent_message: "Agent message", customer_message: "Customer message",
  action_confirmed: "Customer confirmed the action", action_attempt: "Simulated TMS write",
  action_pending: "Simulated TMS write pending", action_result: "Simulated TMS result",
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

async function api(path, { body, operatorToken } = {}) {
  const headers = {};
  if (body) headers["Content-Type"] = "application/json";
  if (operatorToken) headers.Authorization = `Bearer ${operatorToken}`;
  const response = await fetch(path, { method: body ? "POST" : "GET", headers, body: body && JSON.stringify(body), cache: "no-store" });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "The hosted demo is temporarily unavailable.");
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
  for (const item of customerForm.elements) item.disabled = !active || busy || closed;
  for (const item of operatorForm.elements) item.disabled = !active?.operatorToken || busy || closed || snapshot.owner !== "operator";
  takeover.disabled = !active?.operatorToken || busy || closed || snapshot.owner === "operator";
  operatorForm.elements.message.placeholder = snapshot?.owner === "operator" ? "Reply as the operator" : "Take over to reply";
  find("quick-actions").hidden = !active || closed || busy || snapshot?.owner === "operator";
}

function renderChat(data) {
  find("chat-state").textContent = data.owner === "operator" && data.status !== "opted_out" ? "Operator in control" : states[data.status] || data.status;
  const key = data.messages.map((message) => message.id).join(",");
  if (key !== messageKey) {
    const sender = { agent: "Delivery assistant", customer: "Customer", operator: "Operator" };
    const bubbles = data.messages.map((message) => {
      const bubble = element("div", null, `message ${message.sender}`);
      bubble.append(element("strong", sender[message.sender]), element("p", message.text));
      return bubble;
    });
    messagesView.replaceChildren(...bubbles);
    messagesView.scrollTop = messagesView.scrollHeight;
    messageKey = key;
  }
}

function renderOps(data) {
  find("ops-state").textContent = data.owner === "operator" ? "Human takeover active" : "Automation owns this chat";
  const last = data.actions.at(-1);
  const summary = find("action-summary");
  if (last) {
    const state = { accepted: "accepted in simulation", rejected: "rejected in simulation", pending: "pending in simulation" }[last.status];
    summary.textContent = `${actions[last.action]} · ${state}`;
  } else {
    summary.textContent = "A booking appears here after the simulated TMS accepts it.";
  }
  const rows = [...data.timeline].reverse().map((event) => {
    const row = element("li");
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
    const path = `/api/demo/conversations/${id}`;
    const data = active.operatorToken
      ? await api(`${path}/ops`, { operatorToken: active.operatorToken })
      : await api(path);
    if (requestedAt !== version) return;
    snapshot = data;
    renderChat(data);
    if (active.operatorToken) renderOps(data);
    updateControls();
  } finally {
    polling = false;
  }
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
    const result = await api("/api/demo/conversations", { body: { reason, language, failWrites: form.has("failWrites") } });
    const session = { ...result, language };
    sessionStorage.setItem("dellivery-demo", JSON.stringify(session));
    setActive(session);
    await refresh();
  });
});

for (const [form, suffix] of [[customerForm, "messages"], [operatorForm, "operator-message"]]) {
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const text = form.elements.message.value.trim();
    if (!active || !text) return;
    act(async () => {
      await api(`/api/demo/conversations/${active.id}/${suffix}`, {
        body: { text }, operatorToken: form === operatorForm ? active.operatorToken : undefined,
      });
      form.reset();
      await refresh();
    });
  });
}

takeover.addEventListener("click", () => act(async () => {
  await api(`/api/demo/conversations/${active.id}/takeover`, { body: {}, operatorToken: active.operatorToken });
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
  const prior = customerOnly ? { id: query.get("chat") } : JSON.parse(sessionStorage.getItem("dellivery-demo") || "null");
  if (prior?.id) { setActive(prior); refresh().catch((error) => showFeedback(error.message)); }
} catch {}
setInterval(() => {
  if (!document.hidden && !busy) refresh().catch((error) => showFeedback(error.message));
}, 5_000);
