import { z } from "zod";

/** Phase 7E-M2 inputs (Zod .strict). Dates YYYY-MM-DD; empty optional fields → null. */
export const SCHOOL_DOCUMENT_CATEGORIES = ["AFFILIATION", "RECOGNITION", "NOC", "SAFETY", "INSURANCE", "REGISTRATION", "POLICY", "LEGAL", "OTHER"] as const;
export type SchoolDocumentCategoryName = (typeof SCHOOL_DOCUMENT_CATEGORIES)[number];
export const SCHOOL_DOCUMENT_CATEGORY_LABEL: Record<SchoolDocumentCategoryName, string> = {
  AFFILIATION: "Affiliation",
  RECOGNITION: "Recognition",
  NOC: "NOC",
  SAFETY: "Safety / inspection",
  INSURANCE: "Insurance",
  REGISTRATION: "Registration",
  POLICY: "Policy",
  LEGAL: "Legal",
  OTHER: "Other",
};
export const SCHOOL_DOCUMENT_STATUSES = ["CURRENT", "SUPERSEDED", "ARCHIVED"] as const;

export const SCHOOLDOC_PATH_ID = /^[A-Za-z0-9_-]{1,64}$/;
const opt = (n: number) => z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? null : v), z.string().trim().max(n).nullable().default(null));
const optDay = z.preprocess((v) => (v === "" || v === undefined ? null : v), z.iso.date().nullable());
const id = z.string().trim().min(1).max(64).regex(SCHOOLDOC_PATH_ID);

export const schoolDocumentFieldsSchema = z
  .object({
    category: z.enum(SCHOOL_DOCUMENT_CATEGORIES),
    label: opt(80),
    title: z.string().trim().min(2, "Enter a title.").max(150),
    referenceNo: opt(60),
    authority: opt(120),
    issuedOn: optDay,
    validFrom: optDay,
    expiresOn: optDay,
    confidential: z.enum(["", "on"]).default("").transform((v) => v === "on"),
    supersedesId: z.preprocess((v) => (v === "" ? null : v), id.nullable().default(null)),
  })
  .strict()
  .superRefine((v, c) => {
    if (v.category === "OTHER" && !v.label) c.addIssue({ code: "custom", path: ["label"], message: "Say what kind of document this is." });
    const start = v.validFrom ?? v.issuedOn;
    if (v.expiresOn && start && v.expiresOn < start) c.addIssue({ code: "custom", path: ["expiresOn"], message: "Expiry can't be before the start." });
  })
  .transform((v) => ({ ...v, label: v.category === "OTHER" ? v.label : null }));
export type SchoolDocumentFields = z.output<typeof schoolDocumentFieldsSchema>;

export const schoolDocumentRefSchema = z.object({ id, version: z.coerce.number().int().min(1) }).strict();
export const removeSchoolDocumentSchema = z.object({ id, version: z.coerce.number().int().min(1), reason: z.string().trim().min(3).max(300) }).strict();
export const schoolDocumentListSchema = z
  .object({
    q: z.string().trim().max(100).default(""),
    category: z.enum(["", ...SCHOOL_DOCUMENT_CATEGORIES]).default(""),
    status: z.enum(["CURRENT", "SUPERSEDED", "ARCHIVED", "ALL"]).default("CURRENT"),
    page: z.coerce.number().int().min(1).max(1000).default(1),
  })
  .strict();
