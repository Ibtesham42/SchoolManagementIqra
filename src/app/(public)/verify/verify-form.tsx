"use client";

import { useActionState, useEffect, useRef } from "react";
import { CheckCircle2, CircleHelp, ShieldAlert, XCircle } from "lucide-react";
import { SubmitButton, TextField } from "@/components/erp/form";
import { formatDateOnly } from "@/lib/format";
import type { VerifyOutcome } from "@/modules/verification/verification.service";
import { verifyAction, type VerifyState } from "./actions";

const KIND_LABEL: Record<string, string> = {
  CERTIFICATE: "Certificate",
  ID_CARD: "Identity card",
  RECEIPT: "Fee receipt",
  REPORT_CARD: "Report card",
  SALARY_SLIP: "Salary slip",
  OTHER: "School document",
};
const CERT_LABEL: Record<string, string> = { BONAFIDE: "Bonafide certificate", CHARACTER: "Character certificate", TRANSFER: "Transfer certificate" };

/**
 * Phase 8A-M1 (ADR-052). A link may carry the code in the URL FRAGMENT (`/verify#7K3M-Q9TX-…`): it is read once,
 * removed from the address bar and history, and only ever POSTed — never sent in a query string or logged by a server.
 */
export function VerifyForm() {
  const [state, action] = useActionState<VerifyState, FormData>(verifyAction, {});
  const formRef = useRef<HTMLFormElement>(null);
  const codeRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!window.location.hash) return;
    const code = decodeURIComponent(window.location.hash.slice(1)).slice(0, 64);
    window.history.replaceState(null, "", window.location.pathname + window.location.search);
    // External system (URL fragment) → the uncontrolled input, once; then check it.
    if (codeRef.current && code) {
      codeRef.current.value = code;
      formRef.current?.requestSubmit();
    }
  }, []);
  return (
    <div className="grid gap-5">
      <form ref={formRef} action={action} className="grid gap-4" noValidate>
        <TextField
          key={state.checkedAt ?? 0}
          ref={codeRef}
          defaultValue={state.code}
          label="Verification code"
          name="code"
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          maxLength={64}
          hint="16 letters and digits, e.g. 7K3M-Q9TX-2B4R-HJ6N. Dashes and spaces are optional."
          error={state.fieldError}
          required
        />
        <SubmitButton className="w-full" pendingLabel="Checking…">
          Check
        </SubmitButton>
      </form>
      <div aria-live="polite">{state.outcome && <Result key={state.checkedAt} outcome={state.outcome} />}</div>
    </div>
  );
}

function Result({ outcome }: { outcome: VerifyOutcome }) {
  if (outcome.status === "valid") {
    const what = outcome.certificate ? CERT_LABEL[outcome.certificate.type] : KIND_LABEL[outcome.kind] ?? "School document";
    return (
      <section role="status" aria-labelledby="verify-result" className="rounded-lg border border-emerald-600/40 bg-emerald-50 p-4 text-emerald-950 dark:bg-emerald-950/30 dark:text-emerald-50">
        <h2 id="verify-result" className="flex items-center gap-2 text-base font-semibold">
          <CheckCircle2 className="size-5 shrink-0" aria-hidden /> Genuine document
        </h2>
        <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
          <dt className="font-medium">Document</dt>
          <dd>{what}</dd>
          {outcome.certificate && (
            <>
              <dt className="font-medium">Number</dt>
              <dd className="font-mono">
                {outcome.certificate.serialNo}
                {outcome.certificate.duplicate ? " (duplicate copy)" : ""}
              </dd>
            </>
          )}
          <dt className="font-medium">Issued on</dt>
          <dd>{formatDateOnly(new Date(`${outcome.issuedOn}T00:00:00Z`))}</dd>
          <dt className="font-medium">Issued by</dt>
          <dd>{outcome.issuer}</dd>
        </dl>
        <p className="mt-3 text-xs">Compare these details with the paper document. Personal details are not shown here.</p>
      </section>
    );
  }
  const view = {
    revoked: { Icon: XCircle, title: "Not valid", body: "This code belongs to a document the school has withdrawn or replaced. Ask the holder for the current document, or contact the school office.", tone: "border-destructive/40 bg-destructive/5" },
    not_found: { Icon: CircleHelp, title: "No document found", body: "No document matches this code. Check that it was typed exactly as printed; if it still is not found, contact the school office.", tone: "border-amber-600/40 bg-amber-50 dark:bg-amber-950/30" },
    invalid: { Icon: CircleHelp, title: "That is not a verification code", body: "A code has 16 letters and digits (no I, L, O or U), usually printed in four groups of four.", tone: "border-amber-600/40 bg-amber-50 dark:bg-amber-950/30" },
    rate_limited: { Icon: ShieldAlert, title: "Too many checks", body: "Too many codes were checked from this connection. Please wait a few minutes and try again.", tone: "border-amber-600/40 bg-amber-50 dark:bg-amber-950/30" },
  }[outcome.status];
  return (
    <section role="status" aria-labelledby="verify-result" className={`rounded-lg border p-4 ${view.tone}`}>
      <h2 id="verify-result" className="flex items-center gap-2 text-base font-semibold">
        <view.Icon className="size-5 shrink-0" aria-hidden /> {view.title}
      </h2>
      <p className="mt-2 text-sm">{view.body}</p>
    </section>
  );
}
