import { z } from "zod";
import { idField, isoDateSchema, optionalTextField, versionField } from "@/modules/students/person.schemas";
import { canonicalAccession, canonicalIsbn } from "./library-rules";

/**
 * Phase 7B-M2 — catalogue: categories (L1), books, copies, accession numbers (O14). `.strict()`; free text is NFC,
 * trimmed and single-line. The service re-checks every rule under its locks (duplicates, inactive categories, copies on loan).
 */
const CONTROL = /[\u0000-\u001F\u007F​-‏‪-‮⁦-⁩﻿]/;
const line = (label: string, max: number) =>
  z
    .string()
    .transform((v) => v.normalize("NFC").trim().replace(/\s+/g, " "))
    .pipe(z.string().min(1, `Enter the ${label}.`).max(max, `Use at most ${max} characters.`))
    .refine((v) => !CONTROL.test(v), "Remove special characters.");
const optionalLine = (max: number) => optionalTextField(max).refine((v) => v === null || !CONTROL.test(v), "Remove special characters.");
const optionalDate = z.union([z.literal(""), isoDateSchema]).transform((v) => (v === "" ? null : v));
const MONEY = /^\d{1,10}(\.\d{1,2})?$/;
const optionalPrice = z
  .string()
  .trim()
  .refine((v) => v === "" || MONEY.test(v), "Enter a price like 250 or 249.50.")
  .transform((v) => (v === "" ? null : v));
const optionalYear = z
  .string()
  .trim()
  .refine((v) => v === "" || (/^\d{4}$/.test(v) && Number(v) >= 1450 && Number(v) <= 2100), "Enter a year like 2019.")
  .transform((v) => (v === "" ? null : Number(v)));
const optionalIsbn = z
  .string()
  .trim()
  .transform((v) => (v === "" ? null : (canonicalIsbn(v) ?? `invalid:${v}`)))
  .refine((v) => v === null || !v.startsWith("invalid:"), "Enter a valid ISBN-10 or ISBN-13 (check the last digit).");

export const COPY_SOURCES = ["PURCHASE", "DONATION", "OTHER"] as const;
export const COPY_STATUSES = ["AVAILABLE", "ISSUED", "LOST", "DAMAGED", "WITHDRAWN"] as const;
/** Statuses the catalogue screen may set directly. ISSUED is set only by the desk (M3); LOST / DAMAGED with a fine (M4). */
export const MANUAL_COPY_STATUSES = ["AVAILABLE", "WITHDRAWN"] as const;

export const PATH_ID = /^[A-Za-z0-9-]{10,64}$/;

// ─── Categories (L1) ──────────────────────────────────────────────────────────────────────────────────────────────
export const createCategorySchema = z.object({ name: line("category name", 80) }).strict();
export const renameCategorySchema = z.object({ id: idField, version: versionField, name: line("category name", 80) }).strict();
export const categoryActiveSchema = z
  .object({ id: idField, version: versionField, active: z.enum(["true", "false"]).transform((v) => v === "true") })
  .strict();
export type CreateCategoryInput = z.infer<typeof createCategorySchema>;
export type RenameCategoryInput = z.infer<typeof renameCategorySchema>;
export type CategoryActiveInput = z.infer<typeof categoryActiveSchema>;

// ─── Books ────────────────────────────────────────────────────────────────────────────────────────────────────────
const bookFields = {
  title: line("title", 200),
  authors: line("author(s)", 300),
  publisher: optionalLine(120),
  edition: optionalLine(40),
  publishedYear: optionalYear,
  isbn: optionalIsbn,
  language: optionalLine(30),
  callNo: optionalLine(30),
  categoryId: z.string().trim().min(1, "Choose a category.").max(64),
};
export const createBookSchema = z.object(bookFields).strict();
export const updateBookSchema = z.object({ id: idField, version: versionField, ...bookFields }).strict();
export const removeBookSchema = z.object({ id: idField, version: versionField }).strict();
export type CreateBookInput = z.infer<typeof createBookSchema>;
export type UpdateBookInput = z.infer<typeof updateBookSchema>;

// ─── Copies ───────────────────────────────────────────────────────────────────────────────────────────────────────
const copyFields = {
  acquiredOn: optionalDate,
  source: z.enum(COPY_SOURCES, "Choose how the copy was acquired."),
  price: optionalPrice,
};
/**
 * Add copies to a book. `accession` "AUTO": `count` new numbers from the sequence. "MANUAL": the numbers printed on
 * existing (legacy) copies, one per line or comma-separated, kept verbatim in canonical form (O14).
 */
export const addCopiesSchema = z
  .object({
    bookId: idField,
    accession: z.enum(["AUTO", "MANUAL"], "Choose how accession numbers are given."),
    count: z.preprocess((v) => (typeof v === "string" && v.trim() !== "" ? Number(v) : v === "" ? undefined : v), z.number().int().min(1, "Add at least one copy.").max(50, "Add at most 50 copies at a time.").optional()),
    accessionNos: z.string().max(2000, "Too many numbers — add at most 50 at a time.").optional(),
    ...copyFields,
  })
  .strict()
  .transform((v, ctx) => {
    if (v.accession === "AUTO") {
      if (v.count === undefined) ctx.addIssue({ code: "custom", path: ["count"], message: "Enter how many copies." });
      return { ...v, numbers: [] as string[] };
    }
    const raw = (v.accessionNos ?? "").split(/[\n,;]+/).map((s) => s.trim()).filter(Boolean);
    const numbers = raw.map((s) => canonicalAccession(s));
    if (raw.length === 0) ctx.addIssue({ code: "custom", path: ["accessionNos"], message: "Enter the accession numbers." });
    else if (raw.length > 50) ctx.addIssue({ code: "custom", path: ["accessionNos"], message: "Add at most 50 copies at a time." });
    const bad = raw.filter((_, i) => numbers[i] === null);
    if (bad.length) ctx.addIssue({ code: "custom", path: ["accessionNos"], message: `Not a usable accession number: ${bad.slice(0, 3).join(", ")} (letters, digits, / . - only; at most 20).` });
    const ok = numbers.filter((n): n is string => n !== null);
    const dup = ok.filter((n, i) => ok.indexOf(n) !== i);
    if (dup.length) ctx.addIssue({ code: "custom", path: ["accessionNos"], message: `Listed twice: ${[...new Set(dup)].slice(0, 3).join(", ")}.` });
    return { ...v, numbers: ok };
  });
export type AddCopiesInput = z.output<typeof addCopiesSchema>;

export const updateCopySchema = z.object({ id: idField, version: versionField, ...copyFields }).strict();
export type UpdateCopyInput = z.infer<typeof updateCopySchema>;

export const copyStatusSchema = z
  .object({
    id: idField,
    version: versionField,
    status: z.enum(MANUAL_COPY_STATUSES, "Choose a status."),
    reason: optionalLine(200),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.status === "WITHDRAWN" && !v.reason) ctx.addIssue({ code: "custom", path: ["reason"], message: "Say why the copy is withdrawn." });
  });
export type CopyStatusInput = z.infer<typeof copyStatusSchema>;

export const catalogueFilterSchema = z
  .object({
    q: z.string().trim().max(100).optional().default(""),
    category: z.string().trim().max(64).optional().default(""),
    page: z.preprocess((v) => (typeof v === "string" && /^\d+$/.test(v) ? Number(v) : 1), z.number().int().min(1).max(10_000)).default(1),
  })
  .strict();
export type CatalogueFilter = z.infer<typeof catalogueFilterSchema>;

// ─── Desk (7B-M3) and fines (7B-M4) ───────────────────────────────────────────────────────────────────────────────
export const BORROWER_KINDS = ["STUDENT", "EMPLOYEE"] as const;
const accessionField = z
  .string()
  .transform((v) => canonicalAccession(v) ?? `invalid:${v}`)
  .refine((v) => !v.startsWith("invalid:"), "Enter the accession number printed on the book.");

export const borrowerRefSchema = z.object({ kind: z.enum(BORROWER_KINDS, "Choose a borrower."), borrowerId: idField }).strict();
export type BorrowerRef = z.infer<typeof borrowerRefSchema>;

/** Issue 1..10 copies to one borrower; accession numbers one per line, or separated by commas / spaces. */
export const issueSchema = z
  .object({ kind: z.enum(BORROWER_KINDS, "Choose a borrower."), borrowerId: idField, accessionNos: z.string().max(400, "Issue at most 10 books at a time.") })
  .strict()
  .transform((v, ctx) => {
    const raw = v.accessionNos.split(/[\s,;]+/).filter(Boolean);
    const numbers = raw.map((s) => canonicalAccession(s));
    if (raw.length === 0) ctx.addIssue({ code: "custom", path: ["accessionNos"], message: "Enter the accession number of each book." });
    else if (raw.length > 10) ctx.addIssue({ code: "custom", path: ["accessionNos"], message: "Issue at most 10 books at a time." });
    const bad = raw.filter((_, i) => numbers[i] === null);
    if (bad.length) ctx.addIssue({ code: "custom", path: ["accessionNos"], message: `Not an accession number: ${bad.slice(0, 3).join(", ")}.` });
    const ok = numbers.filter((n): n is string => n !== null);
    return { kind: v.kind, borrowerId: v.borrowerId, accessionNos: [...new Set(ok)] };
  });
export type IssueInput = z.output<typeof issueSchema>;

export const RETURN_CONDITIONS = ["OK", "DAMAGED", "LOST"] as const;
/** Return by accession number. DAMAGED / LOST: an optional replacement amount (else the copy's price, O13). */
export const returnSchema = z
  .object({ accessionNo: accessionField, condition: z.enum(RETURN_CONDITIONS, "Choose the book's condition."), charge: optionalPrice })
  .strict()
  .superRefine((v, ctx) => {
    if (v.condition === "OK" && v.charge !== null) ctx.addIssue({ code: "custom", path: ["charge"], message: "A charge applies only to a lost or damaged book." });
  });
export type ReturnInput = z.infer<typeof returnSchema>;

export const renewSchema = z.object({ loanId: idField, version: versionField }).strict();
export type RenewInput = z.infer<typeof renewSchema>;

export const blockSchema = z.object({ kind: z.enum(BORROWER_KINDS), borrowerId: idField, reason: line("reason", 300) }).strict();
export const liftBlockSchema = z.object({ blockId: idField, version: versionField, reason: line("reason", 300) }).strict();
export type BlockInput = z.infer<typeof blockSchema>;
export type LiftBlockInput = z.infer<typeof liftBlockSchema>;

export const deskSearchSchema = z.object({ q: z.string().trim().max(100).optional().default("") }).strict();

export const FINE_STATUSES = ["OPEN", "CHARGED", "WAIVED", "SETTLED"] as const;
export const fineRefSchema = z.object({ fineId: idField, version: versionField }).strict();
export const waiveFineSchema = z.object({ fineId: idField, version: versionField, reason: line("reason", 300) }).strict();
export const settleFineSchema = z.object({ fineId: idField, version: versionField, note: line("note", 200) }).strict();
export type FineRefInput = z.infer<typeof fineRefSchema>;
export type WaiveFineInput = z.infer<typeof waiveFineSchema>;
export type SettleFineInput = z.infer<typeof settleFineSchema>;

export const fineFilterSchema = z
  .object({
    status: z.union([z.literal(""), z.literal("ATTENTION"), z.enum(FINE_STATUSES)]).optional().default("ATTENTION"),
    page: z.preprocess((v) => (typeof v === "string" && /^\d+$/.test(v) ? Number(v) : 1), z.number().int().min(1).max(10_000)).default(1),
  })
  .strict();
export type FineFilter = z.infer<typeof fineFilterSchema>;

// ─── Reports (7B-M5) ──────────────────────────────────────────────────────────────────────────────────────────────
export const LIBRARY_REPORT_NAMES = ["overdue", "issues", "fines", "accession", "stock"] as const;
const optionalIsoDate = z.union([z.literal(""), isoDateSchema]).transform((v) => (v === "" ? null : v));
export const libraryReportQuerySchema = z
  .object({ report: z.enum(LIBRARY_REPORT_NAMES), from: optionalIsoDate.default(""), to: optionalIsoDate.default("") })
  .strict()
  .refine((v) => !v.from || !v.to || v.from <= v.to, { path: ["to"], message: "The end date is before the start date." });
export type LibraryReportQuery = z.output<typeof libraryReportQuerySchema>;
