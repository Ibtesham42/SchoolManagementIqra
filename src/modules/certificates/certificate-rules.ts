/**
 * Pure certificate rules (PHASE_7_PLAN §2.3, O20–O24). No I/O: unit-tested in tests/unit/certificate-rules.test.ts.
 */
import { z } from "zod";
import { validateFormat } from "@/lib/sequence";

export const CERTIFICATE_TYPES = ["BONAFIDE", "CHARACTER", "TRANSFER"] as const;
export type CertificateTypeName = (typeof CERTIFICATE_TYPES)[number];
export const CERTIFICATE_STATUSES = ["DRAFT", "ISSUING", "ISSUED", "CANCELLED"] as const;
export type CertificateStatusName = (typeof CERTIFICATE_STATUSES)[number];

/** settings.idFormats key per type (no default: issuing refuses until set — FC12 precedent). */
export const CERT_FORMAT_KEY = { BONAFIDE: "certBonafide", CHARACTER: "certCharacter", TRANSFER: "certTransfer" } as const satisfies Record<CertificateTypeName, string>;
export type CertFormatKey = (typeof CERT_FORMAT_KEY)[CertificateTypeName];
/** lib/sequence counter base per type (the key adds year / session when the format resets on them). */
export const CERT_SEQUENCE_BASE = { BONAFIDE: "cert_bonafide", CHARACTER: "cert_character", TRANSFER: "cert_transfer" } as const satisfies Record<CertificateTypeName, string>;

export const CERT_TYPE_LABEL: Record<CertificateTypeName, string> = { BONAFIDE: "Bonafide certificate", CHARACTER: "Character certificate", TRANSFER: "Transfer certificate" };

const CERT_TOKENS = ["CODE", "YYYY", "YY", "SESSION"] as const;

/** A certificate number format problem, or null. Same alphabet / width / 40-char rule as fee numbers. */
export function certificateFormatProblem(format: string, sample: { code: string | null; longestSession: string }): string | null {
  if (format.length > 60) return "Keep the format under 60 characters.";
  if (!/^[A-Za-z0-9{}:/._ -]+$/.test(format)) return "Use letters, digits, / - . _ and the tokens in braces.";
  if ((format.match(/\{SEQ(?::\d+)?\}/g) ?? []).length !== 1) return "Use exactly one {SEQ} or {SEQ:n} (for example {SEQ:4}).";
  const width = Number(/\{SEQ:(\d+)\}/.exec(format)?.[1] ?? "1");
  if (width > 8) return "Pad the number to at most 8 digits ({SEQ:8}).";
  const TOKEN = /\{(?:([A-Z]+)|SEQ:\d+)\}/g;
  const tokens = [...format.matchAll(TOKEN)].map((m) => m[1]).filter((t): t is string => t !== undefined && t !== "SEQ");
  const bad = tokens.find((t) => !(CERT_TOKENS as readonly string[]).includes(t));
  if (bad) return `{${bad}} can't be used here. Allowed: {CODE} {YYYY} {YY} {SESSION} and {SEQ}.`;
  if (format.replace(TOKEN, "").match(/[{}]/)) return "Check the braces: tokens look like {SEQ:4}; only {SEQ} takes a number.";
  if (validateFormat(format) !== null) return "Check the tokens: only {CODE} {YYYY} {YY} {SESSION} and one {SEQ} are understood.";
  if (tokens.includes("CODE") && !sample.code) return "Set the school's short code first, or leave out {CODE}.";
  const rendered = format
    .replace(/\{CODE\}/g, sample.code ?? "")
    .replace(/\{YYYY\}/g, "2026")
    .replace(/\{YY\}/g, "26")
    .replace(/\{SESSION\}/g, sample.longestSession)
    .replace(/\{SEQ(?::\d+)?\}/, "9".repeat(Math.max(width, 7)));
  if (rendered.length > 40) return "Numbers made with this format would be longer than 40 characters.";
  return null;
}

// ───────────────────────────── Entered fields (whitelist per type, O24) ─────────────────────────────

const text = (max: number) => z.string().trim().max(max, `At most ${max} characters.`);
const optionalText = (max: number) => text(max).transform((v) => (v === "" ? null : v)).nullable().default(null);
const optionalDay = z
  .string()
  .trim()
  .transform((v) => (v === "" ? null : v))
  .nullable()
  .default(null)
  .refine((v) => v === null || /^\d{4}-\d{2}-\d{2}$/.test(v), "Use a date (YYYY-MM-DD).");

export const bonafideFieldsSchema = z.object({ purpose: text(150).min(3, "Give the purpose (3–150 characters).") }).strict();

export const characterFieldsSchema = z
  .object({
    conduct: text(60).min(2, "Give the conduct (for example Good)."),
    remarks: optionalText(300),
  })
  .strict();

/** Board-style TC fields the ERP doesn't hold (O24; finalized against the school's board format — question 5). */
export const transferFieldsSchema = z
  .object({
    reasonForLeaving: text(150).min(3, "Give the reason for leaving."),
    lastClassPassed: optionalText(60),
    qualifiedForPromotion: z.enum(["YES", "NO", "NOT_APPLICABLE"]).default("NOT_APPLICABLE"),
    duesPaidUpTo: optionalText(40),
    workingDays: z.coerce.number().int().min(0).max(400).nullable().default(null),
    daysPresent: z.coerce.number().int().min(0).max(400).nullable().default(null),
    subjectsStudied: optionalText(300),
    conduct: text(60).min(2, "Give the conduct (for example Good)."),
    applicationDate: optionalDay,
    remarks: optionalText(300),
  })
  .strict()
  .refine((f) => f.workingDays === null || f.daysPresent === null || f.daysPresent <= f.workingDays, { message: "Days present can't exceed working days.", path: ["daysPresent"] });

export const CERT_FIELDS_SCHEMA = { BONAFIDE: bonafideFieldsSchema, CHARACTER: characterFieldsSchema, TRANSFER: transferFieldsSchema } as const;
export type CertificateFields = z.infer<typeof bonafideFieldsSchema> | z.infer<typeof characterFieldsSchema> | z.infer<typeof transferFieldsSchema>;

// ───────────────────────────── Lifecycle (status machine, O20 / O23) ─────────────────────────────

export type CertificateAction = "edit" | "discard" | "issue" | "finish" | "cancel" | "duplicate" | "download";

/** Which actions a status allows (who may do them is the policy's job). */
export function allowedActions(status: CertificateStatusName, copyKind: "ORIGINAL" | "DUPLICATE"): CertificateAction[] {
  switch (status) {
    case "DRAFT":
      return copyKind === "ORIGINAL" ? ["edit", "discard", "issue"] : [];
    case "ISSUING":
      return ["finish"];
    case "ISSUED":
      return ["download", "cancel", "duplicate"];
    case "CANCELLED":
      return ["download"];
  }
}

export function canTransition(from: CertificateStatusName, to: CertificateStatusName): boolean {
  return (from === "DRAFT" && to === "ISSUING") || (from === "ISSUING" && to === "ISSUED") || (from === "ISSUED" && to === "CANCELLED");
}

/** A TC needs a student who has already left (O23: TRANSFERRED / WITHDRAWN / GRADUATED via student.transfer). */
export const TC_LEAVING_STATUSES = ["TRANSFERRED", "WITHDRAWN", "GRADUATED"] as const;
export function tcStatusProblem(studentStatus: string): string | null {
  return (TC_LEAVING_STATUSES as readonly string[]).includes(studentStatus)
    ? null
    : "Record the student's leaving first (Students → transfer / withdraw / graduate), then prepare the TC.";
}

/** A bonafide certifies a CURRENT student; a character certificate is also given to leavers (often with the TC). */
export function activeOnlyProblem(type: CertificateTypeName, studentStatus: string): string | null {
  if (type === "TRANSFER") return tcStatusProblem(studentStatus);
  if (type === "CHARACTER") return null;
  return studentStatus === "ACTIVE" ? null : "A bonafide certificate is only for current students.";
}

/** O20: a TC is issued by someone other than its preparer (Super Admin included). Bonafide / character: anyone with certificate.issue. */
export function makerCheckerProblem(type: CertificateTypeName, preparedById: string | null, issuerId: string): string | null {
  if (type !== "TRANSFER") return null;
  return preparedById !== null && preparedById === issuerId ? "A transfer certificate must be issued by someone other than the person who prepared it." : null;
}

export interface Clearance {
  /** Outstanding fee amount (string decimal) — present only for fee.read holders. */
  feesOutstanding: string | null;
  hasFeeDues: boolean;
  openLoans: number;
  libraryFinesDue: number;
  liveTransport: boolean;
}

export function hasClearanceIssues(c: Clearance): boolean {
  return c.hasFeeDues || c.openLoans > 0 || c.libraryFinesDue > 0 || c.liveTransport;
}

/** O22: warn, never block by default; with tcRequiresClearance on, block. With issues, the acknowledgement is required. */
export function clearanceProblem(c: Clearance, opts: { requiresClearance: boolean; acknowledged: boolean }): string | null {
  if (!hasClearanceIssues(c)) return null;
  if (opts.requiresClearance) return "The school requires clearance before a TC: settle the items shown first.";
  return opts.acknowledged ? null : "Tick the acknowledgement: you have seen the outstanding items.";
}

// ───────────────────────────── Snapshot (everything printed, frozen at issue) ─────────────────────────────

export interface CertificateSnapshot {
  v: 1;
  type: CertificateTypeName;
  serialNo: string;
  /** School-local date of issue (YYYY-MM-DD). */
  issuedOn: string;
  student: {
    name: string;
    studentCode: string;
    admissionNo: string;
    dob: string;
    gender: "MALE" | "FEMALE" | "OTHER";
    admissionDate: string;
    fatherName: string | null;
    motherName: string | null;
    guardianName: string | null;
    className: string;
    sectionCode: string;
    sessionName: string;
    leftOn: string | null;
  };
  fields: Record<string, string | number | null>;
}

/** "12 Mar 2027" from an ISO date, independent of the server's time zone. */
export function printDate(iso: string | null): string {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return "-";
  const [y, m, d] = iso.split("-").map(Number);
  const month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][m - 1];
  return `${String(d).padStart(2, "0")} ${month} ${y}`;
}

/** "son of X" / "daughter of X" / "ward of X" — father, then mother, then the primary guardian; null when none is recorded. */
export function parentage(s: CertificateSnapshot["student"]): string | null {
  const name = s.fatherName ?? s.motherName ?? s.guardianName;
  if (!name) return null;
  const rel = s.gender === "MALE" ? "son" : s.gender === "FEMALE" ? "daughter" : "ward";
  return `${rel} of ${name}`;
}
