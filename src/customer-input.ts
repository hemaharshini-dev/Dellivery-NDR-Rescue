import type { Language, Slot } from "./locale.ts";

export type Intent = "reattempt" | "address" | "prepaid" | "rto" | "close" | "policy" | "redirect";
export interface AddressDraft { line1?: string; landmark?: string; city?: string; pincode?: string }

const dayMs = 86_400_000;
const indiaOffsetMs = 19_800_000;
const monthNames = "january february march april may june july august september october november december".split(" ");
const monthPattern = monthNames.map((month) => month.length === 3 ? month : `${month.slice(0, 3)}(?:${month.slice(3)})?`).join("|");
const namedDatePattern = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(${monthPattern})\\.?\\s+(\\d{4})\\b`, "u");

const signals: Record<Intent, RegExp> = {
  close: /\b(?:idiots?|useless|pagal|bekaar|dimaag mat khao|stop wasting my time|fuck|shut up|go to hell)\b|बेकार|परेशान मत|பயனற்ற|தொல்லை/u,
  policy: /\b(?:refund|discount|free delivery)\b|छूट|रिफंड|मुफ़्त|मुफ्त|தள்ளுபடி|பணத்தைத் திருப்பி|இலவச/u,
  rto: /^(?:(?:a )?return(?: chahiye)?|वापसी)[.?!।]*$|\b(?:cancel|return (?:it|this|the (?:order|parcel))|send it back|never ordered|did(?: not|n't) order|nahi chahiye|wapas)\b|वापस|नहीं चाहिए|रद्द|ऑर्डर नहीं|ஆர்டர் செய்யவில்லை|ரத்து|திருப்பி/u,
  prepaid: /\b(?:upi|prepaid|pay(?:ment|ing)? online|online pay(?:ment)?|payment link|switch to online)\b|ऑनलाइन भुगतान|भुगतान लिंक|ஆன்லைனில் செலுத்த|பணம் செலுத்தும் இணைப்பு/u,
  address: /\b(?:wrong address|correct address|address update|update (?:my |the )?address|new address|landmark|pincode|pin code|house (?:no|number))\b|पता|मकान|पिनकोड|முகவரி|வீட்டு எண்|பின்கோடு|அஞ்சல் குறியீடு/u,
  reattempt: /\b(?:deliver(?:y)? (?:it )?again|re-?attempt|reschedule|(?:new|another|different|naya) slot|deliver (?:it )?later|come (?:back|later)|do(?:bara|baara))\b|नया समय|दोबारा|फिर से|புதிய நேரம்|மீண்டும்/u,
  redirect: /\b(?:cricket|score|recommend|football|weather|movie|match|phone batao)\b|मैच|मौसम|மேட்ச்|வானிலை/u,
};

export function detectLanguage(text: string, previous: Language): Language {
  if (/[\u0B80-\u0BFF]/u.test(text) || /^(?:tamil)$/i.test(text.trim())) return "ta";
  if (/[\u0900-\u097F]/u.test(text) || /^(?:hindi)$/i.test(text.trim())) return "hi";
  if (/\b(?:hinglish|haan|sahi|chahiye|parso|kal|subah|shaam|raat|bhaiya|nahi|bhej|karo|bekaar|pagal|kaun|le lunga|kar do|batao)\b/i.test(text)) return "hinglish";
  if (/^(?:english)$/i.test(text.trim()) || /\b(?:please|yes|deliver|what|never|want|tomorrow|return|pay)\b/i.test(text)) return "en";
  return previous;
}

export function isLanguageSelection(text: string): boolean {
  return /^(?:english|hindi|हिंदी|हिन्दी|hinglish|tamil|தமிழ்)$/iu.test(text.trim());
}

export function isStop(text: string): boolean {
  return /^(?:stop|unsubscribe|(?:stop[\s,]+)?(?:messages?\s+)?bhejna\s+band\s+karo)[\s.!]*$/iu.test(text.trim());
}

export function accepts(text: string): boolean {
  return /^(?:yes(?:[\s,]+(?:correct|please|confirm|go ahead|that[’']?s right))?|correct|confirm(?:ed)?|okay|ok|haan(?:[\s,]+sahi hai)?|ha(?:[\s,]+sahi hai)?|हाँ(?:[\s,]+सही है)?|हां(?:[\s,]+सही है)?|सही है|ஆம்(?:[\s,]+சரி)?|சரி)[.!,\s।]*$/iu.test(text.trim());
}

export function declines(text: string): boolean {
  return /^(?:no|nope|nahi|नहीं|இல்லை)[.!,\s।]*$/iu.test(text.trim());
}

function normalizeDigits(text: string): string {
  return text.replace(/[\u0966-\u096F\u0BE6-\u0BEF]/gu,
    (digit) => String(digit.charCodeAt(0) - (digit < "௦" ? 0x0966 : 0x0be6)));
}

export function bookingWindow(now: number) {
  const today = Math.floor((now + indiaOffsetMs) / dayMs) * dayMs;
  return [0, 1, 2, 3].map((offset) => {
    const day = new Date(today + offset * dayMs);
    return { date: day.toISOString().slice(0, 10), sunday: day.getUTCDay() === 0 };
  });
}

export function scheduleFields(text: string, now: number): { date?: string; slot?: Slot; unsupportedTime: boolean; ambiguousSlot: boolean } {
  const input = normalizeDigits(text.toLowerCase());
  const request = input.replace(/\b(?:last night|yesterday night)\b|बीती रात|पिछली रात|நேற்று இரவு/gu, "");
  const unsupportedTime = /\b(?:night|nighttime|tonight|midnight|overnight|raat|after dark)\b|रात|रात्रि|आधी रात|இரவு|நள்ளிரவு/u.test(request)
    || /\b\d{1,2}:\d{2}\b|\b\d{1,2}(?:[.:]\d{2})?\s*(?:[ap]\s*\.?\s*m\b|hours?\b|hrs?\b|h\b|बजे|மணி)/u.test(request);
  const dayFirst = input.match(/\b(\d{1,2})([/-])(\d{1,2})\2(\d{4})\b/u);
  const namedDate = input.match(namedDatePattern);
  const namedMonth = namedDate ? monthNames.findIndex((month) => month.startsWith(namedDate[2])) + 1 : 0;
  const explicit = input.match(/\b\d{4}-\d{2}-\d{2}\b/u)?.[0]
    ?? (dayFirst ? `${dayFirst[4]}-${dayFirst[3].padStart(2, "0")}-${dayFirst[1].padStart(2, "0")}` : undefined)
    ?? (namedDate ? `${namedDate[3]}-${String(namedMonth).padStart(2, "0")}-${namedDate[1].padStart(2, "0")}` : undefined);
  const days = bookingWindow(now);
  const offset = /day after tomorrow|\b(?:parso|parson)\b|परसों|परसो|நாளை மறுநாள்|நாளை மறு நாள்/u.test(input) ? 2
    : /\btomorrow\b|\bkal\b|कल|நாளை/u.test(input) ? 1
    : /\btoday\b|\baaj\b|आज|இன்று/u.test(input) ? 0 : undefined;
  const slots = ([
    ["morning", /\bmorning\b|\bsubah\b|सुबह|காலை/u],
    ["afternoon", /\bafternoon\b|\b(?:dopahar|dopehar)\b|दोपहर|மதியம்/u],
    ["evening", /\bevening\b|\b(?:shaam|sham)\b|शाम|மாலை/u],
  ] as const).filter(([, pattern]) => pattern.test(input));
  const ambiguousSlot = slots.length > 1 || /\b(?:not|no)\s+(?:in the\s+)?(?:morning|afternoon|evening)\b/u.test(input);
  const weekday = [
    /\b(?:sunday|ravivar)\b|रविवार|ஞாயிறு/u,
    /\b(?:monday|somvar)\b|सोमवार|திங்கள்/u,
    /\b(?:tuesday|mangalvar)\b|मंगलवार|செவ்வாய்/u,
    /\b(?:wednesday|budhvar)\b|बुधवार|புதன்/u,
    /\b(?:thursday|guruvar)\b|गुरुवार|வியாழன்/u,
    /\b(?:friday|shukravar)\b|शुक्रवार|வெள்ளி/u,
    /\b(?:saturday|shanivar)\b|शनिवार|சனி/u,
  ].findIndex((day) => day.test(input));
  const firstDay = new Date(days[0].date + "T00:00:00Z");
  const dayGap = (weekday - firstDay.getUTCDay() + 7) % 7;
  const byWeekday = weekday < 0 ? undefined : new Date(firstDay.getTime() + dayGap * dayMs).toISOString().slice(0, 10);
  return { date: explicit ?? (offset === undefined ? byWeekday : days[offset].date),
    slot: unsupportedTime || ambiguousSlot ? undefined : slots[0]?.[0], unsupportedTime, ambiguousSlot };
}

export function intentSignals(text: string, schedule: ReturnType<typeof scheduleFields>): Intent[] {
  const input = text.trim().toLowerCase();
  const found = (Object.keys(signals) as Intent[]).filter((intent) => signals[intent].test(input));
  if ((schedule.date || schedule.slot || schedule.ambiguousSlot) && !found.includes("reattempt")) found.push("reattempt");
  return found;
}

export function isVagueLandmark(text: string): boolean {
  return /^(?:(?:(?:just|near|nearby|a|an|the|ek|koi)\s+)*(?:lake|pond|river|park|school|college|shop|store|temple|mosque|church|hospital|market|building|road|junction|bus stop|metro station|jheel|talab|dukaan|mandir)(?:\s+(?:nearby|ke paas))?|(?:एक\s+)?(?:झील|तालाब|दुकान|मंदिर|स्कूल|पार्क)|(?:ஒரு\s+)?(?:ஏரி|குளம்|கடை|பள்ளி|கோவில்|பூங்கா))[\s.!।]*$/iu.test(text.trim());
}

export function cannotProvideLandmark(text: string): boolean {
  return /^(?:no|none|n\/?a|not sure|(?:i\s+)?(?:don['’]?t|do not) know(?:\s+(?:(?:the|its|any)\s+)?(?:name|landmarks?))?|(?:i\s+)?(?:can['’]t|cannot) (?:give|provide|name|find) (?:one|(?:a |any |the )?landmarks?)|no (?:nearby |specific )?landmarks?(?: nearby)?|(?:mujhe\s+)?(?:nahi|nahin) pata|(?:pata|maalum|maloom) (?:nahi|nahin)|(?:koi\s+)?landmark (?:nahi|nahin)(?: hai)?|(?:मुझे\s+)?(?:नहीं पता|पता नहीं)|कोई पहचान वाली जगह नहीं(?: है)?|தெரியாது|தெரியவில்லை|அடையாளம் எதுவும் இல்லை)[\s.!?।]*$/iu.test(text.trim());
}

export function addressFields(text: string, fallbackCity: string | null, existing: AddressDraft = {}): AddressDraft {
  const input = normalizeDigits(text.trim());
  const pin = input.match(/(?:^|[^0-9])([0-9]{5,6})(?![0-9])/u)?.[1];
  const onlyPin = /^(?:(?:sorry|माफ़ कीजिए|माफ कीजिए|மன்னிக்கவும்)[,\s]+)?(?:(?:pincode|pin|पिनकोड|பின்கோடு)\s*[: -]?|it is\s+)?\d{5,6}(?:\s+(?:hai|है))?[.!।]?$/iu.test(input);
  if (onlyPin) return { ...existing, pincode: pin };
  const clauses = input.split(/[,;\n]/u).map((part) => part.trim()).filter(Boolean);
  const line: string[] = [];
  let landmark = existing.landmark;
  let city = existing.city ?? fallbackCity ?? undefined;
  // A comma-delimited address can end with a city followed by a standalone PIN.
  const cityBeforePin = clauses.length >= 4 && clauses.at(-1) === pin
    && /^[\p{L}\p{M}][\p{L}\p{M} .'-]*$/u.test(clauses.at(-2)!)
    && !clauses.some((clause) => /^(?:city|शहर|நகரம்)\s*[:=]/iu.test(clause))
    ? clauses.length - 2 : -1;
  for (const [index, clause] of clauses.entries()) {
    const markedCity = clause.match(/^(?:city|शहर|நகரம்)\s*[:=]\s*(.+)$/iu)?.[1];
    if (markedCity) { city = markedCity.trim(); continue; }
    if (city && clause.toLowerCase() === city.toLowerCase()) continue;
    const markedLandmark = /^(?:landmark\b|near\b|opp\b|opposite\b|beside\b|next to\b|पास|அருகில்)/iu.test(clause)
      || /(?:ke paas|के पास|எதிரில்|அருகில்)[.!।]?$/iu.test(clause);
    if (markedLandmark) {
      landmark = clause.replace(/^(?:landmark\s*[:=]?\s*|(?:near|next to|opp\.?|opposite|beside)\s+|அருகில்\s*)/iu, "")
        .replace(/\s+(?:ke paas|के पास|எதிரில்|அருகில்)[.!।]?$/iu, "");
      continue;
    }
    if (index === cityBeforePin) { city = clause; continue; }
    if (/\b(?:pin|pincode)\b|पिनकोड|பின்கோடு|அஞ்சல் குறியீடு/iu.test(clause) && pin && clause.includes(pin)) continue;
    const cleaned = index === 0 ? clause.replace(/^.*?[.!?।]\s*(?=.+)/u, "")
      .replace(/^(?:(?:(?:correct(?:ed)?|right|new|updated|full)\s+)?address|correct|it|पता|முகவரி)\s*(?:(?:is\b\s*)|[:=]\s*)/iu, "") : clause;
    if (cleaned) line.push(cleaned);
  }
  const candidate = line.join(", ").replace(/\s*\b\d{5,6}[.!।]?$/u, "").replace(/,\s*$/u, "").trim();
  const line1 = /\d/u.test(candidate) && /[\p{L}]/u.test(candidate) ? candidate : existing.line1;
  // Accept a plain answer when the previous turn asked for a city or landmark.
  if (existing.line1 && /^[\p{L}\p{M}][\p{L}\p{M} .'-]*$/u.test(input)) {
    if (!existing.city && !city) city = input;
    else if (existing.city && !existing.landmark && !landmark) landmark = input;
  }
  return { line1, landmark, city, pincode: pin ?? existing.pincode };
}
