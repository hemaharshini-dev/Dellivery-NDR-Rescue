const find = (id) => document.getElementById(id);
const login = find("ops-login");
const workspace = find("ops-workspace");
const feedback = find("ops-feedback");
const filters = find("ops-filters");
const reply = find("live-reply");
const takeover = find("live-takeover");
const copyCustomerLink = find("copy-customer-link");
const brandForm = find("brand-settings");
const brandOptions = find("brand-options");
const brandFeedback = find("brand-feedback");
const statuses = { queued: "Awaiting opening", open: "Open", pending: "Pending TMS write",
  handoff: "Waiting for ops", closed: "Resolved", opted_out: "Opted out" };
const reasons = { FUTURE_DELIVERY_REQUESTED: "Future delivery", CUSTOMER_NOT_REACHABLE: "Customer unreachable",
  ADDRESS_ISSUE: "Address issue", COD_NOT_READY: "COD payment issue", CUSTOMER_REFUSED: "Customer refused" };
const events = { ndr_received: "Failed delivery recorded", agent_message: "Agent message", customer_message: "Customer message",
  action_confirmed: "Customer confirmed the action", action_attempt: "TMS write attempted", action_pending: "TMS write pending",
  action_result: "TMS result", ops_handoff: "Handed to ops", ops_takeover: "Operator took over",
  operator_message: "Operator replied", reminder: "Reminder sent", shipment_outcome: "Confirmed shipment outcome" };
const senders = { agent: "Delivery assistant", customer: "Customer", operator: "Operator" };
const dateTime = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });
const counts = new Intl.NumberFormat("en-IN");
const rupees = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" });
let credential = sessionStorage.getItem("dellivery-ops") ?? "";
let page = 1;
let selected = "";
let current = null;
let currentFilters = new URLSearchParams();
let busy = false;
let queueRequest = 0;
let detailRequest = 0;
let renderedThread = "";

function node(tag, label, className) {
  const item = document.createElement(tag);
  if (tag === "tr") item.setAttribute("role", "row");
  if (tag === "td") item.setAttribute("role", "cell");
  if (label) item.textContent = label;
  if (className) item.className = className;
  return item;
}

function timestamp(value) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? "—" : dateTime.format(date);
}

function signOut() {
  credential = "";
  selected = "";
  current = null;
  queueRequest++;
  detailRequest++;
  sessionStorage.removeItem("dellivery-ops");
  login.hidden = false;
  workspace.hidden = true;
  login.reset();
  brandForm.reset();
  brandOptions.disabled = true;
  brandFeedback.textContent = "";
}

async function api(path, body) {
  const headers = { Authorization: `Bearer ${credential}` };
  if (body) headers["Content-Type"] = "application/json";
  const response = await fetch(`/api/ops/${path}`, { headers, method: body ? "POST" : "GET",
    body: body && JSON.stringify(body), cache: "no-store" });
  const data = await response.json().catch(() => ({}));
  if (response.status === 401) signOut();
  if (!response.ok) throw new Error(data.error || "Live ops is temporarily unavailable.");
  return data;
}

async function metrics() {
  const data = await api("metrics");
  find("metric-contacted").textContent = counts.format(data.contacted);
  find("metric-resolved").textContent = counts.format(data.resolved);
  find("metric-pending").textContent = `${counts.format(data.pending)} awaiting TMS confirmation`;
  find("metric-outreach").textContent = `${counts.format(data.outreachWithin30m)} of ${counts.format(data.outreachMeasured)} measured chats opened within 30 min`;
  find("metric-booked").textContent = counts.format(data.reattemptsBooked);
  find("metric-median").textContent = data.medianResolutionMinutes === null ? "—" : `${data.medianResolutionMinutes} min`;
  find("metric-rescue").textContent = data.confirmedRescueRate === null ? "Unavailable" : `${data.confirmedRescueRate}%`;
  find("metric-rescue-basis").textContent = data.confirmedRescueRate === null
    ? "No terminal delivery outcomes observed" : "Among cases with a confirmed delivery or return";
  find("metric-cost").textContent = data.costPerRescueInr === null ? "Unavailable" : rupees.format(data.costPerRescueInr);
  find("metric-cost-basis").textContent = data.trackedCostInr === null ? "Pilot spend not configured"
    : `${rupees.format(data.trackedCostInr)} tracked spend · ${data.confirmedRescues} confirmed deliveries`;
  find("ops-updated").textContent = `Metrics as of ${timestamp(data.measuredAt)} IST`;
}

async function loadQueue() {
  const sequence = ++queueRequest;
  const query = new URLSearchParams(currentFilters);
  query.set("page", page);
  const data = await api(`queue?${query}`);
  if (sequence !== queueRequest || !credential) return;
  const rows = data.shipments.map((shipment) => {
    const row = node("tr");
    if (shipment.id) row.dataset.conversation = shipment.id;
    if (shipment.id === selected) row.setAttribute("aria-selected", "true");
    const idCell = node("td");
    if (shipment.id) {
      const open = node("button", shipment.awb, "awb-button");
      open.type = "button";
      open.addEventListener("click", () => selectShipment(shipment.id));
      idCell.append(open);
    } else idCell.append(node("span", shipment.awb));
    idCell.append(node("span", shipment.brand, "ops-brand"));
    const reason = node("td", reasons[shipment.reason_code] ?? shipment.reason_code);
    const state = node("td");
    state.append(node("span", statuses[shipment.state] ?? shipment.state, `ops-status ${shipment.state}`));
    if (shipment.owner === "operator") state.append(node("small", "Operator", "ops-brand"));
    const failedAt = node("td");
    const failedLabel = node("span", "Failed attempt", "queue-mobile-label");
    failedLabel.setAttribute("aria-hidden", "true");
    const failedTime = node("time", timestamp(shipment.attempted_at));
    failedTime.dateTime = shipment.attempted_at;
    failedAt.append(failedLabel, failedTime);
    row.append(idCell, reason, state, failedAt);
    return row;
  });
  if (!rows.length) {
    const row = node("tr");
    const cell = node("td", "No shipments match these filters.");
    cell.colSpan = 4;
    row.append(cell);
    rows.push(row);
  }
  find("ops-queue").tBodies[0].replaceChildren(...rows);
  find("ops-page").textContent = `Page ${data.page}`;
  find("ops-prev").disabled = data.page === 1;
  find("ops-next").disabled = !data.hasNext;
}

function updateControls() {
  const allowed = current && !["closed", "opted_out"].includes(current.state) && !busy;
  copyCustomerLink.disabled = !allowed;
  takeover.disabled = !allowed || current.owner === "operator";
  for (const field of reply.elements) field.disabled = !allowed || current.owner !== "operator";
  reply.elements.message.placeholder = current?.owner === "operator" ? "Reply as the operator" : "Take over to reply";
}

function selectShipment(id) {
  selected = id;
  current = null;
  renderedThread = "";
  reply.reset();
  updateControls();
  find("details-title").textContent = "Shipment details";
  find("detail-summary").textContent = "Loading conversation…";
  find("live-messages").replaceChildren(node("p", "Loading messages…", "empty"));
  find("live-timeline").replaceChildren(node("li", "Loading timeline…", "empty"));
  for (const row of find("ops-queue").tBodies[0].rows) {
    if (row.dataset.conversation === id) row.setAttribute("aria-selected", "true");
    else row.removeAttribute("aria-selected");
  }
  details().catch(showError);
  if (matchMedia("(max-width: 950px)").matches) find("details-title").closest(".ops-details").scrollIntoView();
}

async function details() {
  if (!selected) return;
  const sequence = ++detailRequest;
  const data = await api(`conversations/${selected}`);
  if (sequence !== detailRequest || !credential) return;
  current = data.shipment;
  find("details-title").textContent = current.awb;
  find("detail-summary").textContent = `${statuses[current.state] || current.state} · ${current.owner === "operator" ? "Operator in control" : "Automation"}`;
  const thread = JSON.stringify(data.messages);
  if (thread !== renderedThread) {
    const bubbles = data.messages.map((message) => {
      const bubble = node("div", null, `message ${message.sender}`);
      const meta = node("div", null, "message-meta");
      meta.append(node("strong", senders[message.sender] || message.sender));
      if (message.at) {
        const time = node("time", timestamp(message.at));
        time.dateTime = message.at;
        meta.append(time);
      }
      bubble.append(meta, node("p", message.text));
      return bubble;
    });
    const messages = find("live-messages");
    messages.replaceChildren(...(bubbles.length ? bubbles : [node("p", "No messages in this conversation.", "empty")]));
    messages.scrollTop = messages.scrollHeight;
    renderedThread = thread;
  }
  const rows = data.timeline.map((event) => {
    const row = node("li");
    row.dataset.event = event.event_type;
    const date = node("time", timestamp(event.at));
    date.dateTime = event.at;
    const label = events[event.event_type] || event.event_type;
    row.append(date, node("span", event.detail ? `${label} · ${event.detail}` : label));
    return row;
  });
  find("live-timeline").replaceChildren(...(rows.length ? rows : [node("li", "No events recorded.", "empty")]));
  updateControls();
}

const showError = (error) => { feedback.textContent = error.message; };
async function openOps() {
  feedback.textContent = "";
  await metrics();
  login.hidden = true;
  workspace.hidden = false;
  sessionStorage.setItem("dellivery-ops", credential);
  await loadQueue();
}

login.addEventListener("submit", (event) => {
  event.preventDefault();
  credential = login.elements.credential.value.trim();
  openOps().catch(showError);
});
login.querySelector("button[type=submit]").disabled = false;
find("ops-logout").addEventListener("click", () => {
  signOut();
  feedback.textContent = "";
});
find("ops-refresh").addEventListener("click", () => {
  Promise.all([metrics(), loadQueue(), details()]).catch(showError);
});
filters.addEventListener("submit", (event) => {
  event.preventDefault();
  page = 1;
  currentFilters = new URLSearchParams(new FormData(filters));
  loadQueue().catch(showError);
});
brandForm.elements.brand.addEventListener("input", () => {
  brandOptions.disabled = true;
  brandFeedback.textContent = "";
});
brandForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const brand = brandForm.elements.brand.value.trim();
  const editing = event.submitter?.value === "save" && !brandOptions.disabled;
  const fields = new FormData(brandForm);
  brandOptions.disabled = true;
  brandFeedback.textContent = "";
  try {
    const result = editing ? await api("brand-policy", { brand, policy: {
      tone: fields.get("tone"), languages: fields.getAll("language"), actions: fields.getAll("action"),
    } }) : await api(`brand-policy?${new URLSearchParams({ brand })}`);
    if (!credential || brandForm.elements.brand.value.trim() !== brand) return;
    brandForm.elements.tone.value = result.policy.tone;
    for (const option of brandForm.querySelectorAll("input[name=language]")) option.checked = result.policy.languages.includes(option.value);
    for (const option of brandForm.querySelectorAll("input[name=action]")) option.checked = result.policy.actions.includes(option.value);
    brandOptions.disabled = false;
    brandFeedback.textContent = editing ? "Settings saved." : "Settings loaded.";
  } catch (error) {
    if (editing && credential && brandForm.elements.brand.value.trim() === brand) brandOptions.disabled = false;
    brandFeedback.textContent = error.message;
  }
});
find("ops-prev").addEventListener("click", () => {
  if (page > 1) page--;
  loadQueue().catch(showError);
});
find("ops-next").addEventListener("click", () => {
  page++;
  loadQueue().catch(showError);
});

async function operatorAction(action, body) {
  if (busy || !selected) return;
  const id = selected;
  busy = true;
  feedback.textContent = "";
  updateControls();
  try {
    await api(`conversations/${id}/${action}`, body);
    if (selected === id && action === "operator-message") reply.reset();
    await Promise.all([details(), loadQueue()]);
  } catch (error) { showError(error); }
  finally { busy = false; updateControls(); }
}
takeover.addEventListener("click", () => operatorAction("takeover", {}));
copyCustomerLink.addEventListener("click", async () => {
  try {
    const { url } = await api(`conversations/${selected}/customer-link`);
    await navigator.clipboard.writeText(new URL(url, location.origin).href);
    feedback.textContent = "Private chat link copied.";
  } catch (error) { showError(error); }
});
reply.addEventListener("submit", (event) => {
  event.preventDefault();
  const text = reply.elements.message.value.trim();
  if (text) operatorAction("operator-message", { text });
});

if (credential) openOps().catch(showError);
setInterval(() => {
  if (credential && !workspace.hidden && !document.hidden && !busy) Promise.all([loadQueue(), details()]).catch(showError);
}, 20_000);
setInterval(() => {
  if (credential && !workspace.hidden && !document.hidden) metrics().catch(showError);
}, 60_000);
