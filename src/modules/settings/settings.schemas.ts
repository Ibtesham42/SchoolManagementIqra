import { z } from "zod";
import { canonicalTimeZone, isValidTimeZone } from "@/lib/timezones";
import { isGoogleMapsEmbedUrl } from "@/modules/cms/cms.rules";

/** Valid IANA time zones known to this runtime (e.g. "Asia/Kolkata"); legacy names accepted. */
export { isValidTimeZone };

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === "" ? null : v));

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use 24-hour HH:MM.");

export const addressSchema = z
  .object({
    line1: z.string().trim().min(3, "Enter the street address.").max(150),
    line2: optionalText(150),
    city: z.string().trim().min(2, "Enter the city or town.").max(80),
    district: optionalText(80),
    state: z.string().trim().min(2, "Enter the state.").max(80),
    pinCode: z.string().trim().regex(/^[1-9]\d{5}$/, "Enter a 6-digit PIN code."),
    country: z.string().trim().min(2).max(60).default("India"),
  })
  .strict();

/** Indian phone numbers: 10-digit mobile or landline with STD code, optional +91 / 0 prefix. */
export const phoneSchema = z
  .string()
  .trim()
  .transform((v) => v.replace(/[\s-]/g, ""))
  .pipe(z.string().regex(/^(\+91|0)?[1-9]\d{9}$/, "Enter a valid phone number (10 digits, optional +91)."));

/** Locales the UI and documents support (en-IN default). */
export const LOCALES = ["en-IN", "hi-IN", "en-GB", "en-US"] as const;
/** Display formats for dates on documents and exports; the stored value is always ISO. */
export const DATE_FORMATS = ["DD/MM/YYYY", "DD-MM-YYYY", "DD MMM YYYY", "YYYY-MM-DD"] as const;

export function isValidCurrency(code: string): boolean {
  return /^[A-Z]{3}$/.test(code) && Intl.supportedValuesOf("currency").includes(code);
}

export const schoolProfileSchema = z
  .object({
    name: z.string().trim().min(3, "Enter the school name.").max(150),
    shortCode: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z][A-Z0-9]{1,9}$/, "2–10 letters/digits, starting with a letter (used in IDs, e.g. JNV)."),
    affiliationNo: optionalText(40),
    board: optionalText(60),
    email: z
      .string()
      .trim()
      .toLowerCase()
      .max(254)
      .transform((v) => (v === "" ? null : v))
      .pipe(z.email("Enter a valid email address.").nullable()),
    website: z
      .string()
      .trim()
      .max(200)
      .transform((v) => (v === "" ? null : v))
      .pipe(z.url({ protocol: /^https$/, message: "Use a full https:// address." }).nullable()),
    phones: z.array(phoneSchema).max(3, "Up to 3 phone numbers."),
    address: addressSchema,
    // Stored in the current IANA spelling (legacy "Asia/Calcutta" → "Asia/Kolkata"); unknown or
    // empty values are rejected — never replaced with a default.
    timezone: z
      .string()
      .trim()
      .refine(isValidTimeZone, "Choose a valid time zone.")
      .transform((tz) => canonicalTimeZone(tz) ?? tz),
    locale: z.enum(LOCALES, "Choose a supported language/region.").default("en-IN"),
    currency: z.string().trim().toUpperCase().refine(isValidCurrency, "Use a 3-letter ISO currency code, e.g. INR.").default("INR"),
    dateFormat: z.enum(DATE_FORMATS, "Choose a date format.").default("DD/MM/YYYY"),
    timings: z
      .object({ opensAt: time, closesAt: time, officeHours: optionalText(120) })
      .strict()
      .refine((t) => t.opensAt < t.closesAt, { message: "Closing time must be after opening time.", path: ["closesAt"] }),
  })
  .strict();

export type SchoolProfileInput = z.infer<typeof schoolProfileSchema>;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a valid date.");

export const academicSessionSchema = z
  .object({
    name: z.string().trim().regex(/^\d{4}-\d{2}$/, 'Use the format "2026-27".'),
    startDate: isoDate,
    endDate: isoDate,
  })
  .strict();

export type AcademicSessionInput = z.infer<typeof academicSessionSchema>;

export const updateAcademicSessionSchema = academicSessionSchema.extend({ id: z.string().min(1).max(64) }).strict();
export const sessionIdSchema = z.object({ id: z.string().min(1).max(64) }).strict();

/**
 * Phase 6A (PHASE_6_PLAN.md §5, P14, P17, P19): the portal block of `school_setting.features` (JSON, no migration).
 * Read through `readPortalSettings`: a missing or invalid block means the safe defaults (student accounts off,
 * 180-day leaver window, no UPI details).
 */
export const UPI_VPA_RE = /^[a-z0-9._-]{2,256}@[a-z][a-z0-9.-]{1,63}$/i;
export const portalSettingsSchema = z
  .object({
    studentAccounts: z.boolean().default(false),
    studentMinClassLevel: z.coerce.number().int().min(1).max(12).default(9),
    leaverAccessDays: z.coerce.number().int().min(0).max(365).default(180),
    upi: z
      .object({
        payeeName: z.string().trim().min(2).max(80),
        vpa: z.string().trim().toLowerCase().regex(UPI_VPA_RE, "Enter a UPI ID like school@bank."),
      })
      .strict()
      .nullable()
      .default(null),
    privacyNoticeVersion: z.string().trim().min(1).max(20).nullable().default(null),
  })
  .strict();
export type PortalSettings = z.infer<typeof portalSettingsSchema>;

export function readPortalSettings(features: unknown): PortalSettings {
  const block = features && typeof features === "object" ? (features as Record<string, unknown>).portal : undefined;
  const parsed = portalSettingsSchema.safeParse(block ?? {});
  return parsed.success ? parsed.data : portalSettingsSchema.parse({});
}

/**
 * Phase 6C-M3 (P19): the office form for the portal block — the school's UPI payee name and UPI ID (both, or neither =
 * "Pay by UPI" off) and the leaver access window (P17). `.strict()`.
 */
export const portalPaymentSettingsSchema = z
  .object({
    payeeName: z.string().trim().max(80, "Use at most 80 characters."),
    vpa: z.string().trim().toLowerCase().max(320),
    leaverAccessDays: z.coerce.number("Enter a number of days.").int("Whole days only.").min(0, "0 or more.").max(365, "At most 365."),
    // Phase 6C-M4 (P14): optional student accounts, off by default, from a minimum class level.
    studentAccounts: z.boolean(),
    studentMinClassLevel: z.coerce.number("Enter a class level.").int("Whole numbers only.").min(1, "Class 1 or higher.").max(12, "At most Class 12."),
  })
  .strict()
  .superRefine((v, ctx) => {
    if ((v.payeeName === "") !== (v.vpa === "")) ctx.addIssue({ code: "custom", path: [v.payeeName === "" ? "payeeName" : "vpa"], message: "Fill in both, or clear both to turn UPI payments off." });
    if (v.payeeName !== "" && v.payeeName.length < 2) ctx.addIssue({ code: "custom", path: ["payeeName"], message: "Use at least 2 characters." });
    // Review 6C-M3 L4: no control, zero-width or direction-override characters (a misleading payee name).
    if (/[\u0000-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/.test(v.payeeName)) ctx.addIssue({ code: "custom", path: ["payeeName"], message: "Remove special characters." });
    if (v.vpa !== "" && !UPI_VPA_RE.test(v.vpa)) ctx.addIssue({ code: "custom", path: ["vpa"], message: "Enter a UPI ID like school@bank." });
  });
export type PortalPaymentSettingsInput = z.infer<typeof portalPaymentSettingsSchema>;

/**
 * Phase 7A (PHASE_7_PLAN.md §2.5, §5; O7): the transport block of `school_setting.features` (JSON, no migration).
 * Read through `readTransportSettings`: a missing or invalid block means the defaults — no document type marked
 * mandatory (the school decides which, O7) and alerts at 30 / 7 / 0 days before expiry (a product default, editable).
 */
export const VEHICLE_DOCUMENT_TYPES = ["RC", "INSURANCE", "FITNESS", "PERMIT", "PUC", "ROAD_TAX", "OTHER"] as const;
export const transportSettingsSchema = z
  .object({
    mandatoryDocTypes: z.array(z.enum(VEHICLE_DOCUMENT_TYPES).exclude(["OTHER"])).max(6).default([]),
    alertDays: z
      .array(z.number().int().min(0).max(120))
      .min(1)
      .max(4)
      .refine((a) => new Set(a).size === a.length, "Each number of days once.")
      .default([30, 7, 0]),
  })
  .strict();
export type TransportSettings = z.infer<typeof transportSettingsSchema>;

export function readTransportSettings(features: unknown): TransportSettings {
  const block = features && typeof features === "object" ? (features as Record<string, unknown>).transport : undefined;
  const parsed = transportSettingsSchema.safeParse(block ?? {});
  return parsed.success ? parsed.data : transportSettingsSchema.parse({});
}

/** Phase 7A (O7): the transport settings form — mandatory document types and alert days ("30, 7, 0"). `.strict()`. */
export const transportSettingsFormSchema = z
  .object({
    mandatoryDocTypes: z.array(z.enum(VEHICLE_DOCUMENT_TYPES).exclude(["OTHER"])).max(6),
    alertDays: z
      .string()
      .transform((v) => v.split(/[,\s]+/).filter(Boolean))
      .pipe(z.array(z.string().regex(/^\d{1,3}$/, "Use whole numbers of days, e.g. 30, 7, 0.")).min(1, "Enter at least one number of days.").max(4, "At most 4 alert points."))
      .transform((a) => [...new Set(a.map(Number))].sort((x, y) => y - x))
      .refine((a) => a.every((n) => n <= 120), "At most 120 days."),
  })
  .strict();
export type TransportSettingsFormInput = z.infer<typeof transportSettingsFormSchema>;

/**
 * Phase 7B-M1 (O11, O15): `features.library`. Read through `readLibrarySettings`; a missing or invalid block means the
 * defaults below.
 * - loanRules: NO default — null for a borrower kind means "not set", and the desk refuses to issue to that kind until
 *   the school enters max open loans, loan days and renewals (O15). On-leave staff can't borrow (owner, 2026-12-09).
 * - fines: none by default — perDay "0.00" = no overdue fines (O11); graceDays 0; cap null = no cap; staffFines false =
 *   staff are never fined. Lost / damaged copies are charged the entered amount or the copy's price (O13), not here.
 * Money as decimal strings (decimal.js in code, never floats).
 */
const LIB_MONEY = z.string().regex(/^\d{1,6}(\.\d{1,2})?$/, "Use an amount like 2 or 2.50.");
export const libraryLoanRuleSchema = z
  .object({
    maxOpen: z.number().int().min(1).max(20),
    loanDays: z.number().int().min(1).max(365),
    renewals: z.number().int().min(0).max(10),
  })
  .strict();
export const librarySettingsSchema = z
  .object({
    loanRules: z
      .object({ STUDENT: libraryLoanRuleSchema.nullable().default(null), EMPLOYEE: libraryLoanRuleSchema.nullable().default(null) })
      .strict()
      .default({ STUDENT: null, EMPLOYEE: null }),
    fines: z
      .object({
        perDay: LIB_MONEY.default("0.00"),
        graceDays: z.number().int().min(0).max(60).default(0),
        cap: LIB_MONEY.nullable().default(null),
        staffFines: z.boolean().default(false),
      })
      .strict()
      .default({ perDay: "0.00", graceDays: 0, cap: null, staffFines: false }),
  })
  .strict();
export type LibrarySettings = z.infer<typeof librarySettingsSchema>;

export function readLibrarySettings(features: unknown): LibrarySettings {
  const block = features && typeof features === "object" ? (features as Record<string, unknown>).library : undefined;
  const parsed = librarySettingsSchema.safeParse(block ?? {});
  return parsed.success ? parsed.data : librarySettingsSchema.parse({});
}

/**
 * Phase 7B-M3: the library rules form (text fields from FormData). Each borrower kind's loan rule is either fully
 * filled (all three numbers) or fully empty (= not set: the desk won't issue to that kind, O15).
 */
const optInt = (min: number, max: number, label: string) =>
  z
    .string()
    .trim()
    .refine((v) => v === "" || (/^\d{1,3}$/.test(v) && Number(v) >= min && Number(v) <= max), `${label}: a whole number from ${min} to ${max}.`)
    .transform((v) => (v === "" ? null : Number(v)));
const ruleFields = (kind: "student" | "staff") => ({
  [`${kind}MaxOpen`]: optInt(1, 20, "Books at a time"),
  [`${kind}LoanDays`]: optInt(1, 365, "Loan days"),
  [`${kind}Renewals`]: optInt(0, 10, "Renewals"),
});
export const librarySettingsFormSchema = z
  .object({
    ...ruleFields("student"),
    ...ruleFields("staff"),
    finePerDay: z.string().trim().transform((v) => (v === "" ? "0.00" : v)).pipe(LIB_MONEY),
    graceDays: optInt(0, 60, "Grace days").transform((v) => v ?? 0),
    fineCap: z.string().trim().transform((v) => (v === "" ? null : v)).pipe(LIB_MONEY.nullable()),
    staffFines: z.enum(["on", ""]).transform((v) => v === "on"),
  })
  .strict()
  .transform((v, ctx) => {
    const rule = (kind: "student" | "staff", path: string) => {
      const r = v as unknown as Record<string, number | null>;
      const vals = [r[`${kind}MaxOpen`], r[`${kind}LoanDays`], r[`${kind}Renewals`]];
      if (vals.every((x) => x === null)) return null;
      if (vals.some((x) => x === null)) {
        ctx.addIssue({ code: "custom", path: [path], message: "Fill in all three numbers, or leave all three empty." });
        return null;
      }
      return { maxOpen: vals[0]!, loanDays: vals[1]!, renewals: vals[2]! };
    };
    return librarySettingsSchema.parse({
      loanRules: { STUDENT: rule("student", "studentMaxOpen"), EMPLOYEE: rule("staff", "staffMaxOpen") },
      fines: { perDay: v.finePerDay, graceDays: v.graceDays, cap: v.fineCap, staffFines: v.staffFines },
    });
  });

/**
 * Phase 8C-M1 (P8-O3, owner-approved 2026-12-16): `features.website` — the public site's map and social links. Read
 * through `readWebsiteSettings`; a missing or invalid block means no map and no links. Saved by `cms.publish` holders.
 * - mapEmbedUrl: a Google Maps embed address only (https://www.google.com/maps/embed?…). The CSP frame-src allows exactly
 *   that origin, so any other address could not be framed anyway; it is refused when saved.
 * - socialLinks: at most one https link per network.
 */
export const SOCIAL_NETWORKS = ["facebook", "instagram", "youtube", "x", "linkedin"] as const;
export type SocialNetwork = (typeof SOCIAL_NETWORKS)[number];
export const SOCIAL_LABELS: Record<SocialNetwork, string> = { facebook: "Facebook", instagram: "Instagram", youtube: "YouTube", x: "X (Twitter)", linkedin: "LinkedIn" };
export const MAP_EMBED_MAX = 2000;

/**
 * Pure: what staff paste → the embed address. Google's "Embed a map" gives a whole `<iframe src="…">` snippet; only its
 * `src` is kept (the rest of the snippet is never stored or rendered). Empty → null. Anything else is returned as typed
 * (the schema then refuses it if it isn't an embed address).
 */
export function normalizeMapInput(raw: string): string | null {
  const v = raw.trim();
  if (v === "") return null;
  if (/^<iframe[\s>]/i.test(v)) {
    const m = v.match(/\ssrc\s*=\s*"([^"]*)"/i) ?? v.match(/\ssrc\s*=\s*'([^']*)'/i);
    return m ? m[1]!.replace(/&amp;/g, "&").trim() : v;
  }
  return v;
}

const httpsUrl = z
  .string()
  .trim()
  .max(300)
  .refine((v) => {
    try {
      const u = new URL(v);
      return u.protocol === "https:" && !u.username && !u.password && u.hostname.includes(".");
    } catch {
      return false;
    }
  }, "Use a full https:// address.");

export const websiteSettingsSchema = z
  .object({
    mapEmbedUrl: z.string().refine(isGoogleMapsEmbedUrl, "Paste the Google Maps embed address (Share → Embed a map); it starts with https://www.google.com/maps/embed?").nullable().default(null),
    socialLinks: z
      .array(z.object({ network: z.enum(SOCIAL_NETWORKS), url: httpsUrl }).strict())
      .max(SOCIAL_NETWORKS.length)
      .refine((a) => new Set(a.map((l) => l.network)).size === a.length, "One link per network.")
      .default([]),
  })
  .strict();
export type WebsiteSettings = z.infer<typeof websiteSettingsSchema>;

export function readWebsiteSettings(features: unknown): WebsiteSettings {
  const block = features && typeof features === "object" ? (features as Record<string, unknown>).website : undefined;
  const parsed = websiteSettingsSchema.safeParse(block ?? {});
  return parsed.success ? parsed.data : websiteSettingsSchema.parse({});
}

/** Phase 8C-M1: the website settings form (text fields from FormData; an empty social field = no link). */
export const websiteSettingsFormSchema = z
  .object({
    mapEmbedUrl: z.string().max(MAP_EMBED_MAX + 500, "That is too long for a map address."),
    ...Object.fromEntries(SOCIAL_NETWORKS.map((n) => [`social_${n}`, z.string().trim().max(300)])),
  })
  .strict()
  .transform((v, ctx) => {
    const raw = v as Record<string, string>;
    const parsed = websiteSettingsSchema.safeParse({
      mapEmbedUrl: normalizeMapInput(raw.mapEmbedUrl ?? ""),
      socialLinks: SOCIAL_NETWORKS.filter((n) => (raw[`social_${n}`] ?? "") !== "").map((n) => ({ network: n, url: raw[`social_${n}`] })),
    });
    if (parsed.success) return parsed.data;
    for (const issue of parsed.error.issues) {
      const [first, index] = issue.path;
      const field = first === "socialLinks" && typeof index === "number" ? `social_${SOCIAL_NETWORKS.filter((n) => (raw[`social_${n}`] ?? "") !== "")[index]}` : String(first ?? "mapEmbedUrl");
      ctx.addIssue({ code: "custom", message: issue.message, path: [field] });
    }
    return z.NEVER;
  });
