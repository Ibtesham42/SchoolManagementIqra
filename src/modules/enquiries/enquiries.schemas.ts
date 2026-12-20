import { z } from "zod";

/** Phase 8C-M3 — admission enquiry schemas (strict; the server re-validates everything the form sends). */
const text = (label: string, max: number) =>
  z
    .string()
    .trim()
    .min(1, `Enter the ${label}.`)
    .max(max, `The ${label} can be at most ${max} characters.`)
    // No control characters (line breaks are allowed only in the message, below).
    .refine((v) => !/[\u0000-\u001f\u007f]/.test(v), `The ${label} contains characters that aren't allowed.`);

const optionalText = (label: string, max: number, multiline = false) =>
  z
    .string()
    .trim()
    .max(max, `The ${label} can be at most ${max} characters.`)
    .refine((v) => !(multiline ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/ : /[\u0000-\u001f\u007f]/).test(v), `The ${label} contains characters that aren't allowed.`)
    .optional()
    .transform((v) => (v ? v : undefined));

/** Phone: digits with optional +, spaces, hyphens or brackets; 7–15 digits in all (E.164 length). */
const phone = z
  .string()
  .trim()
  .min(1, "Enter a phone number.")
  .max(20, "Enter a phone number of at most 20 characters.")
  .refine((v) => /^\+?[0-9 ()-]+$/.test(v) && (v.match(/[0-9]/g)?.length ?? 0) >= 7 && (v.match(/[0-9]/g)?.length ?? 0) <= 15, "Enter a valid phone number.");

/** The public form (the honeypot and the stamp are checked separately, before this). */
export const enquirySubmitSchema = z
  .object({
    guardianName: text("parent or guardian's name", 100),
    phone,
    email: z
      .string()
      .trim()
      .max(254, "Enter an email address of at most 254 characters.")
      .optional()
      .transform((v) => (v ? v : undefined))
      .pipe(z.email("Enter a valid email address, or leave it empty.").optional()),
    childName: text("child's name", 100),
    classSought: text("class", 60),
    message: optionalText("message", 1000, true),
  })
  .strict();
export type EnquirySubmitInput = z.infer<typeof enquirySubmitSchema>;

const id = z.string().min(1).max(40).regex(/^[a-z0-9]+$/, "Invalid enquiry.");
const version = z.coerce.number().int().min(1).max(1_000_000);

export const enquiryStatusSchema = z.object({ id, version, status: z.enum(["NEW", "CONTACTED", "CLOSED"]) }).strict();
export const enquiryAssignSchema = z.object({ id, version, assigneeId: z.string().max(40).regex(/^[a-z0-9]*$/, "Choose a person.") }).strict();
export const enquiryNoteSchema = z.object({ id, version, note: optionalText("note", 1000, true) }).strict();
export type EnquiryStatusInput = z.infer<typeof enquiryStatusSchema>;
export type EnquiryAssignInput = z.infer<typeof enquiryAssignSchema>;
export type EnquiryNoteInput = z.infer<typeof enquiryNoteSchema>;

export const enquiryListSchema = z
  .object({ status: z.enum(["NEW", "CONTACTED", "CLOSED"]).optional(), mine: z.boolean().optional(), page: z.number().int().min(1).max(1000).optional() })
  .strict();
export type EnquiryListInput = z.infer<typeof enquiryListSchema>;
