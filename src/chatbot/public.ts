import { getLLMProvider, type LLMProvider } from "@/lib/ai/provider";
import type { AssistantSettings } from "@/lib/ai/assistant-settings";
import { QuotaExceededError } from "@/lib/errors";
import { hitLocal, RULES } from "@/lib/rate-limit";
import { consume } from "@/lib/usage";
import { answerQuestion, type Answer, type RankedPassage } from "./answer";
import type { Faq } from "./faq";
import { loadAssistantSettings, loadFaqs, logMessage, retrievePassages, type LoggedMessage } from "./store";

/**
 * Phase 9-M2 — the public assistant entry point (PHASE_9_PLAN §2, §4), called by the /assistant page's server action.
 * Unauthenticated by design; public information only. Order:
 *   1. the assistant must be switched on (settings, cached);
 *   2. per-visitor-IP limit (RULES.chatbot, in memory — no database write per request) and an instance-wide ceiling;
 *   3. the search-first pipeline (answer.ts); the optional AI step reserves one unit of the daily cap through lib/usage
 *      and is skipped (search answer kept) when the cap is reached or nothing is configured;
 *   4. one chat-log row with the REDACTED question; a logging failure is swallowed.
 * Never throws to the page: any unexpected failure becomes "unavailable".
 */
export type AskOutcome =
  | { status: "ok"; kind: Answer["kind"]; text: string }
  | { status: "disabled" }
  | { status: "rate_limited" }
  | { status: "unavailable" };

const INSTANCE = "instance";
const INSTANCE_LIMIT = { name: "chat-instance", limit: 600, windowSeconds: 10 * 60 } as const;

export interface AskDeps {
  settings: () => Promise<AssistantSettings>;
  faqs: () => Promise<Faq[]>;
  retrieve: (q: string, limit: number) => Promise<RankedPassage[]>;
  provider: () => LLMProvider | null;
  reserveAi: () => Promise<boolean>;
  log: (m: LoggedMessage) => Promise<void>;
  allow: (ipHash: string) => boolean;
  now: () => number;
}

async function reserveAiUnit(): Promise<boolean> {
  try {
    await consume("ai.requests");
    return true;
  } catch (e) {
    if (e instanceof QuotaExceededError) return false;
    throw e;
  }
}

export const defaultAskDeps: AskDeps = {
  settings: () => loadAssistantSettings(),
  faqs: () => loadFaqs(),
  retrieve: (q, limit) => retrievePassages(q, limit),
  provider: () => getLLMProvider(),
  reserveAi: reserveAiUnit,
  log: logMessage,
  allow: (ipHash) => hitLocal(RULES.chatbot, ipHash).allowed && hitLocal(INSTANCE_LIMIT, INSTANCE).allowed,
  now: () => Date.now(),
};

export async function askAssistant(question: string, who: { ipHash: string; visitorId: string }, deps: AskDeps = defaultAskDeps): Promise<AskOutcome> {
  try {
    const settings = await deps.settings();
    if (!settings.enabled) return { status: "disabled" };
    if (!deps.allow(who.ipHash)) return { status: "rate_limited" };
    const started = deps.now();
    const answer = await answerQuestion(question, {
      faqs: await deps.faqs(),
      retrieve: deps.retrieve,
      provider: deps.provider(),
      reserveAi: async () => {
        try {
          return await deps.reserveAi();
        } catch {
          return false; // the cap couldn't be checked: no AI call, the search answer stands
        }
      },
      settings: { fallbackText: settings.fallbackText, personalText: settings.personalText, instructions: settings.instructions },
    });
    if (answer.kind !== "INVALID") {
      try {
        await deps.log({ visitorId: who.visitorId, ipHmac: who.ipHash, question: answer.storedQuestion, kind: answer.kind, sources: answer.sources, latencyMs: deps.now() - started });
      } catch (e) {
        console.error("assistant: log failed", e instanceof Error ? e.name : "unknown");
      }
    }
    return { status: "ok", kind: answer.kind, text: answer.text };
  } catch (e) {
    console.error("assistant: answer failed", e instanceof Error ? e.name : "unknown");
    return { status: "unavailable" };
  }
}
