import { z } from "zod";
import { CERTIFICATE_STATUSES, CERTIFICATE_TYPES } from "./certificate-rules";

/** Phase 7C. Every schema `.strict()`; entered fields are re-validated per type by certificate-rules (whitelist). */
const id = z.string().trim().min(1).max(64);
const version = z.coerce.number().int().min(1);
const checkbox = z.enum(["on", ""]).default("").transform((v) => v === "on");
/** Flat map of entered values (form fields named `f.<key>`); the per-type schema decides which keys exist. */
const fields = z.record(z.string().max(40), z.string().max(400)).refine((o) => Object.keys(o).length <= 20, "Too many fields.");

export const prepareCertificateSchema = z.object({ studentId: id, type: z.enum(CERTIFICATE_TYPES), fields }).strict();
export const updateDraftSchema = z.object({ id, version, fields }).strict();
export const certificateRefSchema = z.object({ id, version }).strict();
export const issueCertificateSchema = z.object({ id, version, clearanceAck: checkbox }).strict();
const reason = z.string().trim().min(3, "Give a reason (3–300 characters).").max(300, "Give a reason (3–300 characters).");
export const cancelCertificateSchema = z.object({ id, version, reason }).strict();
export const duplicateCertificateSchema = z.object({ id, version, reason }).strict();

export const certificateListSchema = z
  .object({
    type: z.enum(["", ...CERTIFICATE_TYPES]).default(""),
    status: z.enum(["", ...CERTIFICATE_STATUSES]).default(""),
    q: z.string().trim().max(100).default(""),
    page: z.coerce.number().int().min(1).max(1000).default(1),
  })
  .strict();

/** Phase 7F-M4: the register CSV takes the list filters without the page. */
export const certificateExportSchema = certificateListSchema.omit({ page: true });

const format = z.string().trim().max(60);
export const certificateSettingsSchema = z
  .object({ certBonafide: format.default(""), certCharacter: format.default(""), certTransfer: format.default(""), tcRequiresClearance: checkbox })
  .strict();

export const startNumberSchema = z.object({ type: z.enum(CERTIFICATE_TYPES), next: z.coerce.number().int().min(2, "The next number must be 2 or more.").max(99_999_999) }).strict();

export const studentSearchSchema = z.object({ q: z.string().trim().min(2).max(100) }).strict();
