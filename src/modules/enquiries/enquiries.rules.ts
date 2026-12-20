import { timingSafeEqual } from "node:crypto";
import { hashIdentifier } from "@/lib/crypto";

/**
 * Phase 8C-M3 — pure rules of the admission enquiry (PHASE_8_PLAN §2.6, P8-O9 approved 2026-12-17).
 * Bot protection without a CAPTCHA: a hidden honeypot field and a signed "form shown at" stamp (minimum fill time,
 * maximum age), plus the server-side rate limits in enquiries.public.ts.
 */
export type EnquiryStatus = "NEW" | "CONTACTED" | "CLOSED";

/** A person needs at least this long to fill the form; a faster send is refused with "please wait a moment" and nothing
 * is stored (KI-127, option C, owner decision 2026-12-20). */
export const MIN_FILL_MS = 4_000;
/** A form older than this is refused with "reload the page" (the stamp can't be replayed for ever). */
export const MAX_FORM_AGE_MS = 6 * 60 * 60 * 1000;
/** The honeypot's field name: hidden from people (and from assistive technology), filled in by naive bots. */
export const HONEYPOT_FIELD = "website";

const sign = (shownAt: number) => hashIdentifier(`enquiry-form:${shownAt}`);

/** The stamp put into the form when the page renders: "<ms>.<keyed hash>". */
export function formStamp(now = Date.now()): string {
  return `${now}.${sign(now)}`;
}

export type StampCheck = "ok" | "too_fast" | "expired" | "invalid";

/** Checks a submitted stamp: genuine (keyed hash), not in the future, at least MIN_FILL_MS old, at most MAX_FORM_AGE_MS. */
export function checkStamp(raw: unknown, now = Date.now()): StampCheck {
  if (typeof raw !== "string" || raw.length > 64) return "invalid";
  const m = /^([0-9]{13})\.([0-9a-f]{32})$/.exec(raw);
  if (!m) return "invalid";
  const shownAt = Number(m[1]);
  const expected = Buffer.from(sign(shownAt), "utf8");
  const given = Buffer.from(m[2]!, "utf8");
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return "invalid";
  if (shownAt > now + 5_000) return "invalid";
  if (now - shownAt < MIN_FILL_MS) return "too_fast";
  if (now - shownAt > MAX_FORM_AGE_MS) return "expired";
  return "ok";
}

/** Status changes an admission officer may make. A closed enquiry can be reopened (back to CONTACTED). */
const NEXT: Record<EnquiryStatus, readonly EnquiryStatus[]> = { NEW: ["CONTACTED", "CLOSED"], CONTACTED: ["CLOSED"], CLOSED: ["CONTACTED"] };
export function canMoveTo(from: EnquiryStatus, to: EnquiryStatus): boolean {
  return NEXT[from].includes(to);
}

export const STATUS_LABEL: Record<EnquiryStatus, string> = { NEW: "New", CONTACTED: "Contacted", CLOSED: "Closed" };
