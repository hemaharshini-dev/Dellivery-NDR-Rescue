import { confirmAction } from "./actions.ts";
import { applyBrandTone, brandLanguage, brandOpening, brandPolicy, defaultBrandPolicy } from "./brand-policy.ts";
import type { BrandPolicy } from "./brand-policy.ts";
import {
  accepts, addressFields, bookingWindow, cannotProvideLandmark, declines, detectLanguage, intentSignals,
  isLanguageSelection, isStop, isVagueLandmark, scheduleFields,
} from "./customer-input.ts";
import type { AddressDraft } from "./customer-input.ts";
import type { D1Database } from "./db.ts";
import { interpretIntent } from "./inference.ts";
import type { ModelBinding } from "./inference.ts";
import { messagesFor, preferredLanguage } from "./locale.ts";
import type { Language, Slot } from "./locale.ts";
import type { ShipmentAction, TmsClient } from "./tms.ts";

const reminderDelay = 30 * 60_000;
type Draft =
  | { kind: "reattempt"; date?: string; slot?: Slot; confirmation?: string }
  | { kind: "address"; fields: AddressDraft; confirmation?: string }
  | { kind: "payment-mode" | "rto"; confirmation: string };
type Status = "open" | "pending" | "closed" | "handoff" | "opted_out";

interface Intake {
  ndr_id: string;
  reason_code: string;
  preferred_language: string | null;
  policy: string | null;
}

interface ActiveConversation extends Intake {
  id: string;
  tenant: string;
  awb: string;
  customer_key: string;
  city: string | null;
  language: Language;
  owner: string;
  opted_out: number;
  draft: string | null;
  status: Status;
}

interface Reply { text: string }

export function bookingPicker(
  state: { status: string; owner: string; draft: string | null },
  offerInitially: boolean,
  now = Date.now(),
) {
  if (state.status !== "open" || state.owner !== "agent") return null;
  const draft: Draft | null = state.draft ? JSON.parse(state.draft) : null;
  const schedule = draft?.kind === "reattempt" ? draft : undefined;
  if (!schedule && (draft || !offerInitially)) return null;
  const dates = bookingWindow(now).filter(({ sunday }) => !sunday).map(({ date }) => date);
  return { dates, date: schedule?.date && dates.includes(schedule.date) ? schedule.date : null,
    slot: schedule?.slot ?? null, proposed: Boolean(schedule?.confirmation) };
}

const selectConversation = `
  SELECT c.*, n.awb, n.customer_key, n.city, n.reason_code, n.preferred_language, n.owner, p.settings AS policy,
    EXISTS(SELECT 1 FROM customer_opt_outs o WHERE o.tenant = c.tenant AND o.customer_key = n.customer_key) AS opted_out
  FROM conversations c JOIN ndrs n ON n.tenant = c.tenant AND n.ndr_id = c.ndr_id
  LEFT JOIN brand_policies p ON p.tenant = n.tenant AND p.brand = lower(trim(n.brand))`;

async function postOpenings(db: D1Database, tenant: string, rows: Intake[], now: number) {
  if (!rows.length) return;
  const started = new Date(now).toISOString();
  const values = JSON.stringify(rows.map((row) => {
    const policy = brandPolicy(row.policy);
    const detected = preferredLanguage(row.preferred_language);
    const language = brandLanguage(policy, detected);
    const preferred = !detected && policy.languages.length === defaultBrandPolicy.languages.length ? null : language;
    const text = brandOpening(row.reason_code, preferred, language, policy);
    return { id: crypto.randomUUID(), ndr: row.ndr_id, language, text: applyBrandTone(text, language, policy.tone) };
  }));
  await db.batch([
    db.prepare(`INSERT OR IGNORE INTO conversations (id, tenant, ndr_id, language, due_at, started_at)
      SELECT json_extract(j.value, '$.id'), n.tenant, n.ndr_id, json_extract(j.value, '$.language'), ?, ?
      FROM json_each(?) j CROSS JOIN ndrs n
      WHERE n.tenant = ? AND n.ndr_id = json_extract(j.value, '$.ndr')
      AND n.customer_key IS NOT NULL AND n.owner = 'agent'
      AND NOT EXISTS (SELECT 1 FROM customer_opt_outs o WHERE o.tenant = n.tenant AND o.customer_key = n.customer_key)`)
      .bind(now + reminderDelay, started, values, tenant),
    db.prepare(`INSERT INTO messages (id, conversation_id, sender, text, at)
      SELECT c.id || ':opening', c.id, 'agent', json_extract(j.value, '$.text'), ?
      FROM json_each(?) j JOIN conversations c ON c.id = json_extract(j.value, '$.id')`).bind(started, values),
    db.prepare(`INSERT INTO timeline (tenant, ndr_id, event_key, event_type, at)
      SELECT c.tenant, c.ndr_id, c.id || ':opening', 'agent_message', ?
      FROM json_each(?) j JOIN conversations c ON c.id = json_extract(j.value, '$.id')`).bind(started, values),
    db.prepare(`UPDATE ndrs SET opening_pending = 0 WHERE tenant = ? AND opening_pending = 1
      AND ndr_id IN (SELECT json_extract(value, '$.ndr') FROM json_each(?))`).bind(tenant, values),
  ]);
}

export async function openConversation(db: D1Database, tenant: string, ndrId: string, now = Date.now()) {
  const row = await db.prepare(`SELECT n.ndr_id, n.reason_code, n.preferred_language, p.settings AS policy FROM ndrs n
    LEFT JOIN brand_policies p ON p.tenant = n.tenant AND p.brand = lower(trim(n.brand))
    WHERE n.tenant = ? AND n.ndr_id = ?`)
    .bind(tenant, ndrId).first<Intake>();
  if (!row) return null;
  await postOpenings(db, tenant, [row], now);
  const conversation = await db.prepare(`${selectConversation} WHERE c.tenant = ? AND c.ndr_id = ?`)
    .bind(tenant, ndrId).first<ActiveConversation>();
  if (!conversation) return null;
  const message = conversation.opted_out ? null : await db.prepare("SELECT text FROM messages WHERE id = ?")
    .bind(`${conversation.id}:opening`).first<Reply>();
  return { id: conversation.id, messages: message ? [message] : [] };
}

export async function openQueuedConversations(db: D1Database, tenant: string, now = Date.now()): Promise<void> {
  const { results } = await db.prepare(`SELECT n.ndr_id, n.reason_code, n.preferred_language, p.settings AS policy FROM ndrs n
    LEFT JOIN brand_policies p ON p.tenant = n.tenant AND p.brand = lower(trim(n.brand))
    WHERE n.tenant = ? AND n.owner = 'agent' AND n.customer_key IS NOT NULL AND n.opening_pending = 1
    ORDER BY n.attempted_at DESC LIMIT 250`).bind(tenant).all<Intake>();
  await postOpenings(db, tenant, results, now);
}

interface TurnResult { text?: string; draft?: Draft; status?: Status }

function currentDateIsValid(date: string, now: number): boolean {
  return bookingWindow(now).some((day) => day.date === date && !day.sunday);
}

async function writeConfirmed(db: D1Database, client: TmsClient, row: ActiveConversation, draft: Draft, now: number): Promise<TurnResult> {
  const text = messagesFor(row.language);
  if (!draft.confirmation) return { text: text.redirect };
  let payload: unknown;
  let success: string;
  if (draft.kind === "reattempt") {
    if (!draft.date || !draft.slot || (row.status !== "pending" && !currentDateIsValid(draft.date, now))) {
      return { text: text.badDate };
    }
    payload = { date: draft.date, slot: draft.slot, note: "Customer confirmed in delivery chat" };
    success = `${text.booked} ${draft.date}, ${text.slots[draft.slot]}.`;
  } else if (draft.kind === "address") {
    payload = draft.fields;
    success = text.addressSaved;
  } else if (draft.kind === "payment-mode") {
    payload = { mode: "prepaid" };
    success = text.prepaidSaved;
  } else {
    payload = { reason: "Customer confirmed return in delivery chat" };
    success = text.rtoSaved;
  }
  const status = await confirmAction(db, client, {
    tenant: row.tenant, ndrId: row.ndr_id, confirmationId: draft.confirmation,
    awb: row.awb, action: draft.kind, payload,
  });
  if (status === "accepted") return { text: success, status: "closed" };
  if (status === "rejected") return { text: text.failed, status: "handoff" };
  return { text: text.pending, draft, status: "pending" };
}

async function proposeAddress(client: TmsClient, row: ActiveConversation, input: string, existing?: AddressDraft): Promise<TurnResult> {
  const fields = addressFields(input, row.city, existing);
  const text = messagesFor(row.language);
  const draft: Draft = { kind: "address", fields };
  if (existing?.line1 && existing.city && !existing.landmark && (declines(input) || cannotProvideLandmark(input))) {
    return { text: text.handoff, draft: { kind: "address", fields: existing }, status: "handoff" };
  }
  if (fields.landmark && cannotProvideLandmark(fields.landmark)) {
    delete fields.landmark;
    return { text: text.handoff, draft, status: "handoff" };
  }
  const vagueLandmark = fields.landmark && isVagueLandmark(fields.landmark);
  if (vagueLandmark) delete fields.landmark;
  if (fields.pincode && !/^\d{6}$/u.test(fields.pincode)) return { text: text.badPin, draft };
  if (!fields.line1) return { text: text.addressLine, draft };
  if (!fields.city) return { text: text.addressCity, draft };
  if (!fields.landmark) return { text: vagueLandmark ? text.addressSpecificLandmark : text.addressLandmark, draft };
  if (!fields.pincode) return { text: text.addressPin, draft };
  try {
    if ((await client.pincode(fields.pincode)).serviceable !== true) return { text: text.badPin, draft };
  } catch {
    return { text: text.failed, draft, status: "handoff" };
  }
  draft.confirmation = crypto.randomUUID();
  const values = [fields.line1, fields.landmark, fields.city, fields.pincode];
  const details = text.addressLabels.map((label, index) => `${label}: ${values[index]}`);
  return { text: [text.confirm, ...details].join("\n"), draft };
}

async function replyTo(
  db: D1Database, client: TmsClient, ai: ModelBinding | undefined, row: ActiveConversation, policy: BrandPolicy, input: string, now: number,
): Promise<TurnResult> {
  const draft: Draft | undefined = row.draft ? JSON.parse(row.draft) : undefined;
  const text = messagesFor(row.language);
  const unavailable = { text: text.handoff, status: "handoff" } as const;
  const restricted = policy.actions.length < defaultBrandPolicy.actions.length;
  if (draft?.confirmation && accepts(input) && !policy.actions.includes(draft.kind)) return unavailable;
  if (row.status === "pending") {
    return draft && accepts(input) ? writeConfirmed(db, client, row, draft, now) : { text: text.pending, draft, status: "pending" };
  }
  if (isLanguageSelection(input)) return { text: brandOpening(row.reason_code, row.language, row.language, policy), draft };
  const fields = scheduleFields(input, now);
  const hints = intentSignals(input, fields);
  if (hints.includes("close")) return { text: text.close, status: "closed" };
  if (hints.includes("policy")) return restricted ? unavailable : { text: text.policy, draft };
  if (draft?.confirmation && accepts(input)) {
    if (draft.kind === "address" && draft.fields.landmark
      && (isVagueLandmark(draft.fields.landmark) || cannotProvideLandmark(draft.fields.landmark))) {
      return proposeAddress(client, row, input, draft.fields);
    }
    return writeConfirmed(db, client, row, draft, now);
  }
  const waitingForLandmark = draft?.kind === "address" && draft.fields.line1 && draft.fields.city && !draft.fields.landmark;
  if (draft && declines(input) && !waitingForLandmark) return { text: text.change };
  if (draft?.kind === "address" || (row.reason_code === "ADDRESS_ISSUE" && (hints.length === 0 || hints.includes("address")))) {
    if (!policy.actions.includes("address")) return unavailable;
    return proposeAddress(client, row, input, draft?.kind === "address" ? draft.fields : undefined);
  }
  const scheduling = draft?.kind === "reattempt" || hints.includes("reattempt")
    || (row.reason_code !== "ADDRESS_ISSUE" && hints.length === 0);
  const scheduleDraft = draft?.kind === "reattempt" ? draft : undefined;
  const unsupportedSchedule = fields.unsupportedTime && scheduling && !hints.includes("address");
  const incompleteTime = hints.length === 1 && hints[0] === "reattempt" && fields.date && !fields.slot
    && !fields.ambiguousSlot && /\b(?:work|office|shift|home|lunch|dinner)\b|काम|दफ़्तर|வேலை/u.test(input);
  const interpretation = unsupportedSchedule || (hints.length === 1 && !incompleteTime)
    ? undefined : await interpretIntent(ai, input, hints, {
    language: row.language, reason: row.reason_code, stage: draft?.kind ?? "opening",
    hasDate: Boolean(fields.date ?? scheduleDraft?.date), hasSlot: Boolean(fields.slot ?? scheduleDraft?.slot),
  });
  const intent = unsupportedSchedule ? "reattempt"
    : hints.length === 1 ? hints[0] : interpretation?.intent ?? "redirect";
  if (intent === "address") return policy.actions.includes("address") ? proposeAddress(client, row, input) : unavailable;
  if (intent === "rto" || intent === "prepaid") {
    if (!policy.actions.includes(intent === "rto" ? "rto" : "payment-mode")) return unavailable;
    return { text: intent === "rto" ? text.rto : text.prepaid, draft: {
      kind: intent === "rto" ? "rto" : "payment-mode", confirmation: crypto.randomUUID(),
    } };
  }
  if (intent === "reattempt" || (intent === "redirect" && draft?.kind === "reattempt" && hints.length === 0)) {
    if (!policy.actions.includes("reattempt")) return unavailable;
    const date = fields.date ?? scheduleDraft?.date;
    if (fields.unsupportedTime) return { text: text.badSlot, draft: {
      kind: "reattempt", date: date && currentDateIsValid(date, now) ? date : undefined,
    } };
    if (!fields.date && !fields.slot && !interpretation?.slot && intent === "redirect" && scheduleDraft?.confirmation) {
      return { text: text.change, draft: { kind: "reattempt", date, slot: scheduleDraft.slot } };
    }
    const slot = fields.ambiguousSlot ? undefined : fields.slot ?? interpretation?.slot ?? scheduleDraft?.slot;
    if (date && !currentDateIsValid(date, now)) return { text: text.badDate, draft: { kind: "reattempt", slot } };
    if (!date || !slot) return { text: date ? text.pickSlot : slot ? text.pickDate : text.schedule,
      draft: { kind: "reattempt", date, slot } };
    return { text: `${text.confirm} ${date}, ${text.slots[slot]}.`,
      draft: { kind: "reattempt", date, slot, confirmation: crypto.randomUUID() } };
  }
  return { text: restricted || (ai && hints.length !== 1)
    ? text.change : text.redirect, draft: draft?.confirmation ? undefined : draft };
}

async function recordOptOut(db: D1Database, client: TmsClient, row: ActiveConversation, at: string): Promise<TurnResult> {
  const saved = await db.prepare(`INSERT OR IGNORE INTO customer_opt_outs (tenant, customer_key, at)
    VALUES (?, ?, ?) RETURNING at`).bind(row.tenant, row.customer_key, at).first<{ at: string }>();
  await db.prepare(`UPDATE conversations SET status = 'opted_out', due_at = NULL, draft = NULL, resolved_at = COALESCE(resolved_at, ?)
    WHERE tenant = ? AND ndr_id IN (SELECT ndr_id FROM ndrs WHERE tenant = ? AND customer_key = ?)`)
    .bind(at, row.tenant, row.tenant, row.customer_key).run();
  if (!saved) return { status: "opted_out" };
  await confirmAction(db, client, {
    tenant: row.tenant, ndrId: row.ndr_id, confirmationId: "opt-out", awb: row.awb, action: "opt-out", payload: {},
  });
  return { text: messagesFor(row.language).stop, status: "opted_out" };
}

export class ConversationBusy extends Error {}

export async function customerMessage(
  db: D1Database, client: TmsClient, ai: ModelBinding | undefined, tenant: string, id: string, input: string, now = Date.now(),
): Promise<Reply[] | null> {
  const lease = crypto.randomUUID();
  const claim = await db.prepare(`UPDATE conversations SET lease = ?, lease_until = ?
    WHERE id = ? AND tenant = ? AND lease_until <= ? RETURNING id`)
    .bind(lease, now + 120_000, id, tenant, now).first<{ id: string }>();
  if (!claim) {
    const exists = await db.prepare("SELECT id FROM conversations WHERE id = ? AND tenant = ?").bind(id, tenant).first();
    if (exists) throw new ConversationBusy();
    return null;
  }
  try {
    const row = await db.prepare(`${selectConversation} WHERE c.id = ? AND c.tenant = ?`)
      .bind(id, tenant).first<ActiveConversation>();
    if (!row) return null;
    if (row.opted_out) return [];
    const at = new Date(now).toISOString();
    const messageId = crypto.randomUUID();
    const policy = brandPolicy(row.policy);
    const detected = detectLanguage(input, row.language);
    row.language = policy.languages.includes(detected) ? detected : brandLanguage(policy, row.language);
    await db.batch([
      db.prepare("UPDATE conversations SET due_at = NULL, language = ? WHERE id = ? AND lease = ?").bind(row.language, id, lease),
      db.prepare("INSERT INTO messages VALUES (?, ?, 'customer', ?, ?)").bind(messageId, id, input, at),
      db.prepare("INSERT INTO timeline (tenant, ndr_id, event_key, event_type, at) VALUES (?, ?, ?, 'customer_message', ?)")
        .bind(tenant, row.ndr_id, messageId, at),
    ]);
    const result = isStop(input) ? await recordOptOut(db, client, row, at)
      : row.owner !== "agent" || row.status === "closed" || row.status === "handoff" ? undefined
      : isLanguageSelection(input) && detected !== row.language
        ? { text: messagesFor(row.language).handoff, status: "handoff" as const }
        : await replyTo(db, client, ai, row, policy, input, now);
    if (!result) return [];
    const status = result.status ?? "open";
    const replyId = crypto.randomUUID();
    const respondedAt = new Date(Math.max(now, Date.now())).toISOString();
    const hasReply = result.text !== undefined;
    const changes = [db.prepare(`UPDATE conversations SET status = ?, draft = ?, resolved_at = COALESCE(resolved_at, ?)
      WHERE id = ? AND lease = ? AND (status <> 'opted_out' OR ? = 'opted_out')`)
      .bind(status, result.draft ? JSON.stringify(result.draft) : null,
        status === "closed" || status === "opted_out" ? respondedAt : null, id, lease, status)];
    if (status === "handoff") changes.push(db.prepare(`INSERT INTO timeline (tenant, ndr_id, event_key, event_type, at)
      VALUES (?, ?, ?, 'ops_handoff', ?)`).bind(tenant, row.ndr_id, replyId + ":handoff", respondedAt));
    if (hasReply) {
      const replyText = status === "opted_out" ? result.text! : applyBrandTone(result.text!, row.language, policy.tone);
      changes.push(
        db.prepare(`INSERT INTO messages (id, conversation_id, sender, text, at)
          SELECT ?, ?, 'agent', ?, ? WHERE ? = 'opted_out' OR
          (NOT EXISTS (SELECT 1 FROM customer_opt_outs WHERE tenant = ? AND customer_key = ?)
          AND EXISTS (SELECT 1 FROM ndrs WHERE tenant = ? AND ndr_id = ? AND owner = 'agent'))`)
          .bind(replyId, id, replyText, respondedAt, status, tenant, row.customer_key, tenant, row.ndr_id),
        db.prepare(`INSERT INTO timeline (tenant, ndr_id, event_key, event_type, at)
          SELECT ?, ?, ?, 'agent_message', ? FROM messages WHERE id = ?`).bind(tenant, row.ndr_id, replyId, respondedAt, replyId),
      );
    }
    await db.batch(changes);
    const saved = hasReply ? await db.prepare("SELECT text FROM messages WHERE id = ?").bind(replyId).first<Reply>() : null;
    return saved ? [saved] : [];
  } finally {
    await db.prepare("UPDATE conversations SET lease = NULL, lease_until = 0 WHERE id = ? AND lease = ?").bind(id, lease).run();
  }
}

export async function sendDueReminders(db: D1Database, tenant: string, now = Date.now()): Promise<void> {
  const { results } = await db.prepare(`SELECT c.id, c.ndr_id, c.language, c.reminder_sent, p.settings AS policy
    FROM conversations c JOIN ndrs n ON n.tenant = c.tenant AND n.ndr_id = c.ndr_id
    LEFT JOIN brand_policies p ON p.tenant = n.tenant AND p.brand = lower(trim(n.brand))
    WHERE c.tenant = ? AND c.due_at <= ? AND c.status = 'open' AND c.lease_until <= ? AND n.owner = 'agent'
    AND NOT EXISTS (SELECT 1 FROM customer_opt_outs o WHERE o.tenant = c.tenant AND o.customer_key = n.customer_key)
    ORDER BY c.due_at LIMIT 250`).bind(tenant, now, now)
    .all<{ id: string; ndr_id: string; language: Language; reminder_sent: number; policy: string | null }>();
  if (!results.length) return;
  const at = new Date(now).toISOString();
  const candidates = JSON.stringify(results.map((row) => {
    const policy = brandPolicy(row.policy);
    const language = brandLanguage(policy, row.language);
    const copy = messagesFor(language);
    return {
      id: row.id, ndr: row.ndr_id, step: row.reminder_sent, key: row.id + (row.reminder_sent ? ":handoff" : ":reminder"),
      text: applyBrandTone(row.reminder_sent ? copy.handoff : copy.reminder, language, policy.tone),
    };
  }));
  await db.batch([
    db.prepare(`INSERT OR IGNORE INTO messages (id, conversation_id, sender, text, at)
      SELECT json_extract(j.value, '$.key'), c.id, 'agent', json_extract(j.value, '$.text'), ?
      FROM json_each(?) j JOIN conversations c ON c.id = json_extract(j.value, '$.id')
      JOIN ndrs n ON n.tenant = c.tenant AND n.ndr_id = c.ndr_id
      WHERE c.due_at <= ? AND c.lease_until <= ? AND c.reminder_sent = json_extract(j.value, '$.step')
      AND c.status = 'open' AND n.owner = 'agent'
      AND NOT EXISTS (SELECT 1 FROM customer_opt_outs o WHERE o.tenant = c.tenant AND o.customer_key = n.customer_key)`)
      .bind(at, candidates, now, now),
    db.prepare(`INSERT OR IGNORE INTO timeline (tenant, ndr_id, event_key, event_type, at)
      SELECT ?, json_extract(j.value, '$.ndr'), m.id,
        CASE json_extract(j.value, '$.step') WHEN 0 THEN 'reminder' ELSE 'ops_handoff' END, m.at
      FROM json_each(?) j JOIN messages m ON m.id = json_extract(j.value, '$.key')`).bind(tenant, candidates),
    db.prepare(`UPDATE conversations SET reminder_sent = 1, status = CASE reminder_sent WHEN 0 THEN 'open' ELSE 'handoff' END,
      due_at = CASE reminder_sent WHEN 0 THEN ? ELSE NULL END
      WHERE due_at <= ? AND lease_until <= ? AND status = 'open' AND id IN (
        SELECT m.conversation_id FROM json_each(?) j JOIN messages m ON m.id = json_extract(j.value, '$.key')
        JOIN conversations c ON c.id = m.conversation_id AND c.reminder_sent = json_extract(j.value, '$.step')
      )`).bind(now + reminderDelay, now, now, candidates),
  ]);
}

export async function retryOptOuts(db: D1Database, tenant: string, client: TmsClient): Promise<void> {
  const { results } = await db.prepare(`SELECT ndr_id, awb, action FROM actions
    WHERE tenant = ? AND action = 'opt-out' AND status = 'pending' AND lease_until <= ? ORDER BY created_at LIMIT 1`)
    .bind(tenant, Date.now()).all<{ ndr_id: string; awb: string; action: ShipmentAction }>();
  for (const row of results) {
    await confirmAction(db, client, { tenant, ndrId: row.ndr_id, awb: row.awb,
      action: row.action, confirmationId: "opt-out", payload: {} });
  }
}
