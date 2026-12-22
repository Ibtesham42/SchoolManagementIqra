import { z } from "zod";

/**
 * Phase 9 public assistant settings (PHASE_9_PLAN §2): a validated block in `school_setting.features.assistant`, like
 * `features.website`. Lives in lib so the settings module (which saves it, `chatbot.manage`) and the public assistant in
 * src/chatbot (which only reads it) share one schema. Texts are the school's own words — nothing is invented: until the
 * school writes them, neutral defaults that name no school facts are used.
 */
export const ASSISTANT_TEXT_MAX = 600;
export const ASSISTANT_INSTRUCTIONS_MAX = 1500;

const text = (max: number) => z.string().trim().max(max, `At most ${max} characters.`);

export const assistantSettingsSchema = z
  .object({
    /** Off until the Super Admin turns it on: the public page then says the assistant is not available. */
    enabled: z.boolean().default(false),
    greeting: text(ASSISTANT_TEXT_MAX).default("Ask a question about the school, for example admissions, timings or events."),
    /** Shown when nothing relevant is found. */
    fallbackText: text(ASSISTANT_TEXT_MAX).min(1, "Enter the text shown when no answer is found.").default("I couldn't find that. Please contact the school office."),
    /** Shown for questions about a particular student, staff member or account. */
    personalText: text(ASSISTANT_TEXT_MAX)
      .min(1, "Enter the text shown for personal questions.")
      .default("I can't answer questions about a particular student, staff member or account. Parents and staff can sign in to the portal for their own records."),
    /** Extra instructions for the optional AI step; the fixed guardrails always come first and can't be overridden. */
    instructions: text(ASSISTANT_INSTRUCTIONS_MAX).default(""),
  })
  .strict();
export type AssistantSettings = z.infer<typeof assistantSettingsSchema>;

/** The assistant block of `school_setting.features`; a missing or invalid block means the defaults (assistant off). */
export function readAssistantSettings(features: unknown): AssistantSettings {
  const block = features && typeof features === "object" && !Array.isArray(features) ? (features as Record<string, unknown>).assistant : undefined;
  const parsed = assistantSettingsSchema.safeParse(block ?? {});
  return parsed.success ? parsed.data : assistantSettingsSchema.parse({});
}
