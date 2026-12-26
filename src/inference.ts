import type { Intent } from "./customer-input.ts";
import type { Language } from "./locale.ts";

export interface ModelBinding {
  run(model: string, input: object): Promise<{ response?: string; choices?: { message?: { content?: string } }[] }>;
}

export async function interpretIntent(
  model: ModelBinding | undefined,
  hints: Intent[],
  language: Language,
  reason: string,
): Promise<Intent> {
  if (hints.includes("close")) return "close";
  if (hints.includes("policy")) return "policy";
  if (hints.length <= 1) return hints[0] ?? "redirect";
  if (model) {
    try {
      // Only application-defined categories cross this boundary. No customer text is forwarded.
      const output = await model.run("@cf/google/gemma-4-26b-a4b-it", {
        messages: [
          { role: "system", content: "Choose the best supported delivery intent. reattempt means another delivery. address means address correction. prepaid means switching from cash to online payment. rto means a customer-requested return. redirect means no clear delivery intent. Respond only with JSON containing an intent field. Use redirect if the clues conflict and the correct action is unclear." },
          { role: "user", content: JSON.stringify({ language, reason, hints }) },
        ],
        max_tokens: 48,
        temperature: 0,
        chat_template_kwargs: { enable_thinking: false },
      });
      const response = output.response ?? output.choices?.[0]?.message?.content;
      const value = response?.match(/\{[^{}]*\}/u)?.[0];
      const intent = value ? JSON.parse(value).intent : undefined;
      if (hints.includes(intent)) return intent;
    } catch {
      // A malformed response or unavailable model cannot authorize an action.
    }
  }
  return "redirect";
}
