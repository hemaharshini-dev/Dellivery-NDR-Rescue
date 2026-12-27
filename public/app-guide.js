const guides = {
  demo: [
    {
      title: "Choose a scenario",
      text: "Start with Reschedule a delivery. In the default sandbox mode, Start demo creates a fresh test shipment.",
      targets: ["#start-form select[name=reason]"],
    },
    {
      title: "Play the customer",
      text: "Choose a delivery date and slot, then click Send slot choice. You can also type a reply. Review the proposed date and slot before clicking Confirm and send.",
      targets: ["#chat-title"],
    },
    {
      title: "Find your demo result",
      text: "Click View demo result to find the booking status and timeline in Demo Ops beside the chat. Live Ops in the header opens the separate scheduled shipment queue.",
      targets: ["#ops-title"],
    },
    {
      title: "Try a different setup",
      text: "Open Demo settings to try a saved language preference or use Simulated TMS to rehearse an outage.",
      targets: ["#demo-settings summary"],
    },
  ],
  ops: [
    {
      title: "Open Live Ops",
      text: "Sign in with your private operator access key. Live Ops is the scheduled sandbox queue, separate from shipments you create in the public demo.",
      targets: ["#operator-key", "#queue-title"],
    },
    {
      title: "Find a shipment result",
      text: "To review a completed booking, set Status to Resolved, click Apply, then select a shipment AWB. Check the booking status, date, and slot above the conversation.",
      targets: ["#queue-title"],
    },
    {
      title: "Help a customer",
      text: "Copy the private chat link to open the customer’s view. Take over pauses the assistant’s replies and reminders so you can respond.",
      targets: ["#details-title"],
    },
    {
      title: "Review metrics and brand settings",
      text: "Bookings count accepted re-attempts. Rescue rate and cost per rescue depend on confirmed shipment outcomes. Use Brand settings to set tone, languages, and allowed actions.",
      targets: [".brand-settings summary"],
    },
  ],
};

const launcher = document.querySelector("[data-guide]");
const steps = guides[launcher.dataset.guide];
const dialog = document.createElement("dialog");
dialog.className = "app-guide";
dialog.setAttribute("aria-labelledby", "guide-step-title");
dialog.innerHTML = `
  <div class="guide-header">
    <span id="guide-progress" class="muted"></span>
    <button id="guide-close" type="button">Close</button>
  </div>
  <h2 id="guide-step-title" tabindex="-1"></h2>
  <p id="guide-step-text"></p>
  <div class="guide-controls">
    <button id="guide-back" type="button">Back</button>
    <button id="guide-jump" type="button">Go to section</button>
    <button id="guide-next" class="primary" type="button">Next</button>
  </div>`;
document.body.append(dialog);

const find = (id) => dialog.querySelector("#" + id);
const stepTitle = find("guide-step-title");
const next = find("guide-next");
const jump = find("guide-jump");
let index = 0;
let targetAfterClose;
let highlighted;
let highlightTimer;

function currentTarget() {
  return steps[index].targets.map((selector) => document.querySelector(selector))
    .find((target) => target?.getClientRects().length);
}

function render() {
  const { title, text } = steps[index];
  find("guide-progress").textContent = `Step ${index + 1} of ${steps.length}`;
  stepTitle.textContent = title;
  find("guide-step-text").textContent = text;
  find("guide-back").disabled = index === 0;
  jump.hidden = !currentTarget();
  next.textContent = index === steps.length - 1 ? "Done" : "Next";
  stepTitle.focus();
}

launcher.addEventListener("click", () => {
  index = 0;
  dialog.showModal();
  render();
});
find("guide-close").addEventListener("click", () => dialog.close());
find("guide-back").addEventListener("click", () => { index--; render(); });
next.addEventListener("click", () => {
  if (index === steps.length - 1) dialog.close();
  else { index++; render(); }
});
jump.addEventListener("click", () => {
  targetAfterClose = currentTarget();
  dialog.close();
});
dialog.addEventListener("close", () => {
  const target = targetAfterClose;
  targetAfterClose = undefined;
  if (!target) {
    launcher.focus({ preventScroll: true });
    return;
  }
  highlighted?.classList.remove("guide-target");
  clearTimeout(highlightTimer);
  highlighted = target;
  if (target.tabIndex < 0) target.tabIndex = -1;
  target.focus({ preventScroll: true });
  target.scrollIntoView({ block: "center" });
  target.classList.add("guide-target");
  highlightTimer = setTimeout(() => target.classList.remove("guide-target"), 2300);
});
