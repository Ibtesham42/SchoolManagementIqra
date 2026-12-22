import { z } from "zod";

/** Phase 9-M1: knowledge and FAQ forms (PHASE_9_PLAN §2). Shared by server actions and the service. */
const id = z.string().trim().min(1).max(40);
const version = z.coerce.number().int().min(1);
/** A real boolean, or exactly "true" / "false" from a form (coercing would turn the string "false" into true). */
const flag = z.union([z.boolean(), z.enum(["true", "false"]).transform((v) => v === "true")]);
export const KNOWLEDGE_BODY_MAX = 50_000;

export const knowledgeFieldsSchema = z
  .object({
    title: z.string().trim().min(1, "Enter a title.").max(200, "At most 200 characters."),
    body: z.string().trim().min(1, "Enter the text.").max(KNOWLEDGE_BODY_MAX, `At most ${KNOWLEDGE_BODY_MAX.toLocaleString("en")} characters.`),
  })
  .strict();
export type KnowledgeFieldsInput = z.infer<typeof knowledgeFieldsSchema>;

export const updateKnowledgeSchema = knowledgeFieldsSchema.extend({ id, version }).strict();
export type UpdateKnowledgeInput = z.infer<typeof updateKnowledgeSchema>;

export const knowledgeRefSchema = z.object({ id, version }).strict();
export type KnowledgeRefInput = z.infer<typeof knowledgeRefSchema>;

export const knowledgeActiveSchema = z.object({ id, version, isActive: flag }).strict();
export type KnowledgeActiveInput = z.infer<typeof knowledgeActiveSchema>;

/** Keywords as typed in the form: comma separated; stored lower case, de-duplicated, at most 30. */
export const keywordsField = z
  .string()
  .max(1000)
  .transform((v) => [...new Set(v.split(",").map((k) => k.trim().toLowerCase()).filter(Boolean))])
  .refine((a) => a.length <= 30, "At most 30 keywords.")
  .refine((a) => a.every((k) => k.length <= 40), "Each keyword at most 40 characters.");

export const faqFieldsSchema = z
  .object({
    question: z.string().trim().min(1, "Enter the question.").max(300, "At most 300 characters."),
    answer: z.string().trim().min(1, "Enter the answer.").max(4000, "At most 4,000 characters."),
    keywords: keywordsField.default([]),
    sortOrder: z.coerce.number().int().min(0).max(10_000).default(0),
  })
  .strict();
export type FaqFieldsInput = z.input<typeof faqFieldsSchema>;

export const updateFaqSchema = faqFieldsSchema.extend({ id, version }).strict();
export const faqActiveSchema = z.object({ id, version, isActive: flag }).strict();
