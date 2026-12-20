"use client";

import { useActionState } from "react";
import { CheckCircle2 } from "lucide-react";
import { SubmitButton, TextField } from "@/components/erp/form";
import { Label } from "@/components/ui/label";
import { submitEnquiryAction, type EnquiryFormState } from "./actions";

const MESSAGES = {
  too_fast: "Please wait a moment before submitting, then press “Send enquiry” again. Your details have been kept.",
  expired: "This form has been open for a long time. Please reload the page and send it again.",
  rate_limited: "Too many enquiries have been sent from this connection. Please try again later, or contact the school directly.",
  unavailable: "Your enquiry could not be sent just now. Please try again in a few minutes, or contact the school directly.",
} as const;

/**
 * Phase 8C-M3 — the admission enquiry form. Bot protection without a CAPTCHA (P8-O9): a hidden "website" field that
 * people never see or reach, and a server-signed stamp of when the form was shown (too fast or too old is refused).
 * Works without JavaScript (plain form post to the server action).
 */
export function EnquiryForm({ stamp }: { stamp: string }) {
  const [state, action] = useActionState<EnquiryFormState, FormData>(submitEnquiryAction, {});
  const o = state.outcome;
  if (o?.status === "ok") {
    return (
      <div role="status" className="flex items-start gap-3 rounded-xl border bg-card p-5">
        <CheckCircle2 aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-primary" />
        <div>
          <p className="font-semibold">Thank you. Your enquiry has been sent.</p>
          <p className="mt-1 text-sm text-muted-foreground">The admission office has received it.</p>
        </div>
      </div>
    );
  }
  const err = o?.status === "invalid" ? o.fieldErrors : {};
  const v = state.values ?? {};
  // A new key per answer re-mounts the fields with the visitor's own values (uncontrolled inputs).
  return (
    <form key={state.at ?? 0} action={action} className="grid gap-4" noValidate>
      <input type="hidden" name="formStamp" value={state.stamp ?? stamp} />
      {/* Honeypot: off-screen, not focusable, hidden from assistive technology. People leave it empty. */}
      <div aria-hidden="true" className="absolute -left-[9999px] h-px w-px overflow-hidden">
        <label htmlFor="enquiry-website">Leave this field empty</label>
        <input id="enquiry-website" type="text" name="website" tabIndex={-1} autoComplete="off" defaultValue="" />
      </div>
      {o && o.status !== "invalid" && (
        <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
          {MESSAGES[o.status]}
        </p>
      )}
      {o?.status === "invalid" && (
        <p role="alert" className="text-sm text-destructive">
          Please correct the highlighted fields.
        </p>
      )}
      <div className="grid gap-4 md:grid-cols-2">
        <TextField label="Parent or guardian's name" name="guardianName" autoComplete="name" required maxLength={100} defaultValue={v.guardianName} error={err.guardianName} />
        <TextField label="Phone number" name="phone" type="tel" inputMode="tel" autoComplete="tel" required maxLength={20} defaultValue={v.phone} error={err.phone} />
        <TextField label="Email (optional)" name="email" type="email" autoComplete="email" maxLength={254} defaultValue={v.email} error={err.email} />
        <TextField label="Child's name" name="childName" required maxLength={100} defaultValue={v.childName} error={err.childName} />
        <TextField label="Class sought" name="classSought" required maxLength={60} hint="For example: Class 1, Nursery" defaultValue={v.classSought} error={err.classSought} />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="message">Message (optional)</Label>
        <textarea
          id="message"
          name="message"
          maxLength={1000}
          rows={4}
          defaultValue={v.message}
          aria-invalid={err.message ? true : undefined}
          aria-describedby={err.message ? "message-error" : undefined}
          className="min-h-24 w-full rounded-lg border border-input bg-background px-3 py-2 text-base sm:text-sm"
        />
        {err.message && (
          <p id="message-error" className="text-sm text-destructive">
            {err.message}
          </p>
        )}
      </div>
      {err.form && <p className="text-sm text-destructive">{err.form}</p>}
      <SubmitButton className="w-full sm:w-fit">Send enquiry</SubmitButton>
    </form>
  );
}
