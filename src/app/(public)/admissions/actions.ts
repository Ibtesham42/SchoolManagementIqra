"use server";

import { clientIpHash } from "@/lib/auth/context";
import { submitEnquiry, type EnquiryOutcome } from "@/modules/enquiries/enquiries.public";

/** The visitor's own input is returned on a refusal so the form keeps it (React resets uncontrolled fields). */
export type EnquiryFormState = { outcome?: EnquiryOutcome; values?: Record<string, string>; at?: number; stamp?: string };

const FIELDS = ["guardianName", "phone", "email", "childName", "classSought", "message", "website", "formStamp"] as const;

/** Phase 8C-M3 — the public admission enquiry (POST only). Unknown form fields are ignored; each value is capped. */
export async function submitEnquiryAction(_prev: EnquiryFormState, fd: FormData): Promise<EnquiryFormState> {
  const form: Record<string, string> = {};
  for (const k of FIELDS) {
    const v = fd.get(k);
    if (typeof v === "string") form[k] = v.slice(0, 2000);
  }
  let outcome: EnquiryOutcome;
  try {
    outcome = await submitEnquiry(form, await clientIpHash());
  } catch {
    outcome = { status: "unavailable" }; // never echo internals to a public page
  }
  const { website: _w, formStamp: _s, ...values } = form;
  return {
    outcome,
    values: outcome.status === "ok" ? undefined : values,
    at: Date.now(),
    // KI-127: after "please wait", the form keeps its original (already verified) stamp, so the wait counts from when the
    // form was first shown — also without JavaScript, where the page would otherwise sign a fresh stamp.
    stamp: outcome.status === "too_fast" ? form.formStamp : undefined,
  };
}
