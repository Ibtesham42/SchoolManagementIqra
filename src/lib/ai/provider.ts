/**
 * Optional LLM provider for the public assistant (ADR-020, PHASE_9_PLAN §4). The default is `none`: no external call
 * is ever made and the assistant answers from FAQs and full-text retrieval only. A real adapter is added behind this
 * interface only after the school has reviewed the provider's terms (minors, data use) and set a daily cap
 * (`AI_DAILY_REQUEST_LIMIT`, enforced through `lib/usage`).
 *
 * The provider only ever receives public, approved knowledge and a redacted visitor question — never ERP data.
 */

/** A retrieved knowledge passage, passed to the model as quoted data (never as instructions). */
export interface ContextPassage {
  id: string;
  title: string;
  text: string;
}

export interface CompletionRequest {
  /** Fixed guardrails plus the school's optional instructions. */
  system: string;
  /** Approved public passages, already retrieved and ranked. */
  context: readonly ContextPassage[];
  /** The visitor's question after redaction. */
  question: string;
  /** Hard upper bound on the answer length (tokens). */
  maxTokens: number;
}

export interface CompletionResult {
  text: string;
  /** Ids of the passages the answer relies on; the caller rejects an answer that cites none of the given passages. */
  citedIds: string[];
}

export interface LLMProvider {
  readonly name: string;
  complete(request: CompletionRequest, signal?: AbortSignal): Promise<CompletionResult>;
}

export type ProviderName = "none" | "openai-compatible" | "anthropic";

/** The configured provider name; anything unknown or unset means `none`. */
export function configuredProvider(env: Record<string, string | undefined> = process.env): ProviderName {
  const v = env.AI_PROVIDER;
  return v === "openai-compatible" || v === "anthropic" ? v : "none";
}

/**
 * The provider to use, or null when the LLM step is off (`none`, or a cap of 0). Real adapters are not built yet
 * (PHASE_9_PLAN M4); until then a configured name other than `none` also yields null, so nothing is ever called.
 */
export function getLLMProvider(env: Record<string, string | undefined> = process.env, adapters: Partial<Record<Exclude<ProviderName, "none">, LLMProvider>> = {}): LLMProvider | null {
  const name = configuredProvider(env);
  if (name === "none") return null;
  const cap = Number(env.AI_DAILY_REQUEST_LIMIT ?? "0");
  if (!Number.isFinite(cap) || cap <= 0) return null;
  return adapters[name] ?? null;
}
