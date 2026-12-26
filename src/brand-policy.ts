import { messagesFor, opening } from "./locale.ts";
import type { Language } from "./locale.ts";
import type { ShipmentAction } from "./tms.ts";

type BrandAction = Exclude<ShipmentAction, "opt-out">;
type Tone = "neutral" | "warm" | "formal";

export interface BrandPolicy {
  tone: Tone;
  languages: Language[];
  actions: BrandAction[];
}

export const defaultBrandPolicy: BrandPolicy = {
  tone: "neutral",
  languages: ["en", "hi", "hinglish", "ta"],
  actions: ["reattempt", "address", "payment-mode", "rto"],
};

export function parseBrandPolicy(value: unknown): BrandPolicy | null {
  if (!value || typeof value !== "object") return null;
  const { tone, languages, actions } = value as Partial<BrandPolicy>;
  if (tone !== "neutral" && tone !== "warm" && tone !== "formal") return null;
  if (!Array.isArray(languages) || languages.length === 0 || new Set(languages).size !== languages.length
      || !languages.every((lang) => defaultBrandPolicy.languages.includes(lang))) return null;
  if (!Array.isArray(actions) || new Set(actions).size !== actions.length
      || !actions.every((action) => defaultBrandPolicy.actions.includes(action))) return null;
  return { tone, languages, actions };
}

export function brandPolicy(settings: string | null): BrandPolicy {
  return settings ? parseBrandPolicy(JSON.parse(settings)) ?? defaultBrandPolicy : defaultBrandPolicy;
}

export function brandLanguage(policy: BrandPolicy, preferred?: Language): Language {
  return preferred && policy.languages.includes(preferred) ? preferred : policy.languages[0];
}

const salutations = {
  warm: { en: "Thanks for your patience.", hi: "धैर्य रखने के लिए शुक्रिया।", hinglish: "Sabr rakhne ke liye shukriya.", ta: "பொறுமைக்கு நன்றி." },
  formal: { en: "Thank you for your attention.", hi: "आपके ध्यान के लिए धन्यवाद।", hinglish: "Aapke dhyan ke liye dhanyavaad.", ta: "தங்கள் கவனத்திற்கு நன்றி." },
};

export function applyBrandTone(text: string, language: Language, tone: Tone): string {
  return tone === "neutral" ? text : `${salutations[tone][language]} ${text}`;
}

const openingActions: Record<string, BrandAction[]> = {
  ADDRESS_ISSUE: ["address"],
  COD_NOT_READY: ["payment-mode", "reattempt"],
  CUSTOMER_REFUSED: ["rto"],
};

export function brandOpening(reason: string, preferred: string | null, language: Language, policy: BrandPolicy): string {
  const actions = openingActions[reason] ?? ["reattempt"];
  const copy = messagesFor(language);
  return actions.every((action) => policy.actions.includes(action)) ? opening(reason, preferred) : `${copy.open} ${copy.change}`;
}
