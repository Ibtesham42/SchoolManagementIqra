import { audit } from "@/lib/audit";
import { prisma } from "@/lib/db";
import { isTransactionBusy } from "@/lib/db-errors";
import { hit, hitLocal, RULES } from "@/lib/rate-limit";
import { permissionHolderIdsTx } from "@/modules/identity/permission-holders.tx";
import { deliverStaff } from "@/modules/notifications/notifications.staff";
import { enquirySubmitSchema } from "./enquiries.schemas";
import { checkStamp, HONEYPOT_FIELD } from "./enquiries.rules";

/**
 * Phase 8C-M3 — the public admission enquiry (PHASE_8_PLAN §2.6; P8-O5 / P8-O9 approved 2026-12-17). Unauthenticated
 * by design. Order (cheapest first, no database until the last two steps):
 *   1. honeypot filled → the same "thank you", nothing stored;
 *   2. a genuine stamp sent faster than MIN_FILL_MS → "please wait a moment", nothing stored, the visitor's input kept
 *      (KI-127, owner decision 2026-12-20: option C — a genuine enquiry is never silently dropped); a stamp that isn't
 *      genuine or is too old → "reload the page", nothing stored;
 *   3. in-process limits per IP and per instance (hitLocal);
 *   4. strict validation (field messages);
 *   5. the DB buckets `publicForm` (5 an hour per IP), then `enquiryGlobalDaily` (200 a day for the whole school);
 *   6. one transaction: the enquiry + its audit row (no personal data in the audit: class sought only).
 * After commit, staff holding `enquiry.manage` (at ALL) get one inbox notification each — no email (P8-O5). The answer
 * never says whether this person enquired before (no duplicate detection, no enumeration).
 */
export type EnquiryOutcome =
  | { status: "ok" }
  | { status: "invalid"; fieldErrors: Record<string, string> }
  | { status: "too_fast" }
  | { status: "expired" }
  | { status: "rate_limited" }
  | { status: "unavailable" };

const INSTANCE = "instance";

export type SubmitDeps = { now: () => number; dbLimit: (ipHash: string) => Promise<boolean>; store: typeof storeEnquiry; notify: (enquiryId: string) => Promise<void> };
const defaultDeps: SubmitDeps = {
  now: Date.now,
  // Per IP first (one address can't spend the school-wide budget), then the daily ceiling for the whole school.
  dbLimit: async (ipHash) => (await hit(RULES.publicForm, ipHash)).allowed && (await hit(RULES.enquiryGlobalDaily, "all")).allowed,
  store: storeEnquiry,
  notify: notifyEnquiryManagers,
};

export async function submitEnquiry(form: Record<string, unknown>, ipHash: string, deps: SubmitDeps = defaultDeps): Promise<EnquiryOutcome> {
  const now = deps.now();
  // 1.
  const trap = form[HONEYPOT_FIELD];
  if (typeof trap === "string" && trap.trim() !== "") return { status: "ok" };
  const stamp = checkStamp(form.formStamp, now);
  // 2. Nothing is counted or stored for a too-fast send: no database is reached, and the visitor sends again shortly.
  if (stamp === "too_fast") return { status: "too_fast" };
  if (stamp !== "ok") return { status: "expired" };
  // 3.
  if (!hitLocal(RULES.enquiryPerIpLocal, ipHash, now).allowed) return { status: "rate_limited" };
  if (!hitLocal(RULES.enquiryInstanceLocal, INSTANCE, now).allowed) return { status: "rate_limited" };
  // 4. Only the form's own fields go to the strict schema (the honeypot and stamp were handled above).
  const { [HONEYPOT_FIELD]: _trap, formStamp: _stamp, ...fields } = form;
  const parsed = enquirySubmitSchema.safeParse(fields);
  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {};
    for (const i of parsed.error.issues) {
      const k = typeof i.path[0] === "string" ? i.path[0] : "form";
      fieldErrors[k] ??= k === "form" || !(k in enquirySubmitSchema.shape) ? "Please check the form and try again." : i.message;
    }
    return { status: "invalid", fieldErrors };
  }
  // 5.
  if (!(await deps.dbLimit(ipHash))) return { status: "rate_limited" };
  // 6.
  let id: string;
  try {
    id = await deps.store(parsed.data, ipHash);
  } catch (e) {
    console.error("enquiry: store failed", isTransactionBusy(e) ? "busy" : e instanceof Error ? e.name : "unknown");
    return { status: "unavailable" };
  }
  try {
    await deps.notify(id);
  } catch (e) {
    // The enquiry is saved; a failed alert must not turn into an error for the visitor.
    console.error("enquiry: notify failed", e instanceof Error ? e.name : "unknown");
  }
  return { status: "ok" };
}

/** Stores one validated enquiry with its audit row; returns its id. */
export async function storeEnquiry(input: ReturnType<typeof enquirySubmitSchema.parse>, ipHash: string): Promise<string> {
  return prisma.$transaction(async (tx) => {
    const row = await tx.admissionEnquiry.create({
      data: { guardianName: input.guardianName, phone: input.phone, email: input.email ?? null, childName: input.childName, classSought: input.classSought, message: input.message ?? null, ipHash },
      select: { id: true },
    });
    await audit(tx, { userId: null, label: "public website", ipHash }, { action: "enquiry.create", entityType: "AdmissionEnquiry", entityId: row.id, after: { classSought: input.classSought } });
    return row.id;
  });
}

/** After commit: one inbox row per `enquiry.manage` holder (key `enquiry:<id>`, ERP link). Names stay out of the alert. */
export async function notifyEnquiryManagers(enquiryId: string): Promise<void> {
  const recipients = await permissionHolderIdsTx(prisma, "enquiry.manage");
  if (recipients.length === 0) return;
  await deliverStaff(
    recipients.map((userId) => ({
      userId,
      type: "enquiry.new" as const,
      title: "New admission enquiry",
      body: "A visitor sent an admission enquiry from the website. Open it to follow up.",
      link: `/erp/enquiries/${enquiryId}`,
      dedupeKey: `enquiry:${enquiryId}`,
    })),
  );
}
