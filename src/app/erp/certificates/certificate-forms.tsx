"use client";

import { useActionState } from "react";
import { FormStatus, SelectField, SubmitButton, TextField } from "@/components/erp/form";
import { Label } from "@/components/ui/label";
import { initialState } from "@/lib/action-state";
import type { CertificateTypeName } from "@/modules/certificates/certificate-rules";
import { cancelAction, discardAction, duplicateAction, finishAction, issueAction, prepareAction, settingsAction, startNumberAction, updateDraftAction } from "./actions";

const TEXTAREA = "min-h-20 w-full rounded-lg border border-input bg-background px-3 py-2 text-base sm:text-sm";

type FieldDef = { key: string; label: string; kind?: "text" | "textarea" | "number" | "date" | "qualified"; required?: boolean; max: number; hint?: string };

/** Entered fields per type (the server whitelists the same keys — certificate-rules). */
const FIELDS: Record<CertificateTypeName, FieldDef[]> = {
  BONAFIDE: [{ key: "purpose", label: "Purpose", required: true, max: 150, hint: "For example: opening a bank account, a scholarship application." }],
  CHARACTER: [
    { key: "conduct", label: "Conduct", required: true, max: 60, hint: "For example: Good, Very good." },
    { key: "remarks", label: "Remarks (optional)", kind: "textarea", max: 300 },
  ],
  TRANSFER: [
    { key: "reasonForLeaving", label: "Reason for leaving", required: true, max: 150 },
    { key: "conduct", label: "General conduct", required: true, max: 60 },
    { key: "lastClassPassed", label: "Last class passed (optional)", max: 60 },
    { key: "qualifiedForPromotion", label: "Qualified for promotion", kind: "qualified", max: 20 },
    { key: "duesPaidUpTo", label: "School dues paid up to (optional)", max: 40, hint: "For example: March 2027." },
    { key: "workingDays", label: "Working days (optional)", kind: "number", max: 3 },
    { key: "daysPresent", label: "Days present (optional)", kind: "number", max: 3 },
    { key: "subjectsStudied", label: "Subjects studied (optional)", kind: "textarea", max: 300 },
    { key: "applicationDate", label: "Date of application (optional)", kind: "date", max: 10 },
    { key: "remarks", label: "Remarks (optional)", kind: "textarea", max: 300 },
  ],
};

function FieldInputs({ type, values, errors, disabled }: { type: CertificateTypeName; values: Record<string, unknown>; errors: Record<string, string>; disabled?: boolean }) {
  const v = (k: string) => (values[k] === null || values[k] === undefined ? "" : String(values[k]));
  return (
    <fieldset className="grid gap-3 sm:grid-cols-2" disabled={disabled}>
      {FIELDS[type].map((f) => {
        const name = `f.${f.key}`;
        const id = `cf-${f.key}`;
        if (f.kind === "textarea")
          return (
            <div key={f.key} className="grid gap-1.5 sm:col-span-2">
              <Label htmlFor={id}>{f.label}</Label>
              <textarea id={id} name={name} maxLength={f.max} defaultValue={v(f.key)} className={TEXTAREA} aria-invalid={errors[name] ? true : undefined} />
              {errors[name] && <p className="text-sm text-destructive">{errors[name]}</p>}
            </div>
          );
        if (f.kind === "qualified")
          return (
            <SelectField
              key={f.key}
              id={id}
              label={f.label}
              name={name}
              defaultValue={v(f.key) || "NOT_APPLICABLE"}
              options={[
                { value: "NOT_APPLICABLE", label: "Not applicable" },
                { value: "YES", label: "Yes" },
                { value: "NO", label: "No" },
              ]}
              error={errors[name]}
            />
          );
        return (
          <TextField
            key={f.key}
            id={id}
            label={f.label}
            name={name}
            required={f.required}
            maxLength={f.max}
            type={f.kind === "date" ? "date" : "text"}
            inputMode={f.kind === "number" ? "numeric" : undefined}
            defaultValue={v(f.key)}
            hint={f.hint}
            error={errors[name]}
          />
        );
      })}
    </fieldset>
  );
}

export function PrepareForm({ studentId, type }: { studentId: string; type: CertificateTypeName }) {
  const [state, action] = useActionState(prepareAction, initialState);
  return (
    <form action={action} className="grid gap-4">
      <input type="hidden" name="studentId" value={studentId} />
      <input type="hidden" name="type" value={type} />
      <FieldInputs type={type} values={{}} errors={state.fieldErrors ?? {}} />
      <SubmitButton className="w-full sm:w-fit">Save draft</SubmitButton>
      <FormStatus state={state} />
    </form>
  );
}

export function DraftForm({ id, version, type, values }: { id: string; version: number; type: CertificateTypeName; values: Record<string, unknown> }) {
  const [state, action] = useActionState(updateDraftAction, initialState);
  return (
    <form action={action} className="grid gap-4">
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="version" value={version} />
      <FieldInputs type={type} values={values} errors={state.fieldErrors ?? {}} />
      <p className="text-xs text-muted-foreground">Whoever saves a transfer certificate draft becomes its preparer, and can&apos;t also issue it.</p>
      <SubmitButton variant="outline" className="w-full sm:w-fit">
        Save changes
      </SubmitButton>
      <FormStatus state={state} />
    </form>
  );
}

export function IssueForm({ id, version, needsAck, blocked }: { id: string; version: number; needsAck: boolean; blocked: boolean }) {
  const [state, action] = useActionState(issueAction, initialState);
  return (
    <form action={action} className="grid gap-3">
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="version" value={version} />
      {needsAck && (
        <label className="flex min-h-11 items-start gap-2 text-sm">
          <input type="checkbox" name="clearanceAck" value="on" className="mt-0.5 size-5" required />
          I have seen the outstanding items above and am issuing the certificate anyway.
        </label>
      )}
      <SubmitButton className="w-full sm:w-fit" disabled={blocked}>
        Issue certificate
      </SubmitButton>
      <FormStatus state={state} />
    </form>
  );
}

export function RefActionButton({ id, version, kind }: { id: string; version: number; kind: "finish" | "discard" }) {
  const [state, action] = useActionState(kind === "finish" ? finishAction : discardAction, initialState);
  return (
    <form action={action} className="grid gap-2">
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="version" value={version} />
      <SubmitButton variant={kind === "discard" ? "outline" : "default"} className="w-full sm:w-fit">
        {kind === "finish" ? "Finish issuing" : "Discard draft"}
      </SubmitButton>
      <FormStatus state={state} />
    </form>
  );
}

export function ReasonForm({ id, version, kind }: { id: string; version: number; kind: "cancel" | "duplicate" }) {
  const [state, action] = useActionState(kind === "cancel" ? cancelAction : duplicateAction, initialState);
  return (
    <form action={action} className="grid gap-3 rounded-xl border p-4">
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="version" value={version} />
      <TextField
        id={`${kind}-reason`}
        label={kind === "cancel" ? "Cancel — reason" : "Issue a duplicate — reason"}
        name="reason"
        required
        maxLength={300}
        hint={kind === "cancel" ? "The number stays used; the printed copy stops verifying." : "Same number, stamped DUPLICATE; this copy stops verifying."}
        error={state.fieldErrors?.reason}
      />
      <SubmitButton variant={kind === "cancel" ? "destructive" : "outline"} className="w-full sm:w-fit">
        {kind === "cancel" ? "Cancel certificate" : "Issue duplicate"}
      </SubmitButton>
      <FormStatus state={state} />
    </form>
  );
}

export function NumberingForm({
  defaults,
  canEdit,
  canManageSettings,
}: {
  defaults: { certBonafide: string | null; certCharacter: string | null; certTransfer: string | null; tcRequiresClearance: boolean };
  canEdit: Record<CertificateTypeName, boolean>;
  canManageSettings: boolean;
}) {
  const [state, action] = useActionState(settingsAction, initialState);
  const fe = state.fieldErrors ?? {};
  const row = (type: CertificateTypeName, name: "certBonafide" | "certCharacter" | "certTransfer", label: string) => (
    <div className="grid gap-1">
      {/* A locked format still posts its current value (read-only, not disabled), so saving other rows keeps it. */}
      <TextField id={name} label={label} name={name} maxLength={60} defaultValue={defaults[name] ?? ""} readOnly={!canEdit[type]} hint={canEdit[type] ? "Tokens: {CODE} {YYYY} {YY} {SESSION} and one {SEQ} or {SEQ:n}." : "Locked: certificates of this type already have numbers (school administrator only)."} error={fe[name]} />
    </div>
  );
  return (
    <form action={action} className="grid gap-4">
      {row("BONAFIDE", "certBonafide", "Bonafide certificate number")}
      {row("CHARACTER", "certCharacter", "Character certificate number")}
      {row("TRANSFER", "certTransfer", "Transfer certificate number")}
      <label className="flex min-h-11 items-start gap-2 text-sm">
        <input type="checkbox" name="tcRequiresClearance" value="on" defaultChecked={defaults.tcRequiresClearance} disabled={!canManageSettings} className="mt-0.5 size-5" />
        <span>
          Block a transfer certificate while fees, library books or transport are outstanding.
          <span className="block text-xs text-muted-foreground">
            Off by default: the issuer is warned and must acknowledge instead. Several state rules restrict withholding a TC for unpaid fees — confirm the school&apos;s position before turning this on.
          </span>
        </span>
      </label>
      {/* A disabled checkbox doesn't post: keep the current value for issuers who can't change it. */}
      {!canManageSettings && defaults.tcRequiresClearance && <input type="hidden" name="tcRequiresClearance" value="on" />}
      <SubmitButton className="w-full sm:w-fit">Save numbering</SubmitButton>
      <FormStatus state={state} />
    </form>
  );
}

export function StartNumberForm() {
  const [state, action] = useActionState(startNumberAction, initialState);
  return (
    <form action={action} className="grid gap-3 sm:grid-cols-[14rem_10rem_auto] sm:items-end">
      <SelectField
        id="start-type"
        label="Certificate"
        name="type"
        options={[
          { value: "TRANSFER", label: "Transfer" },
          { value: "BONAFIDE", label: "Bonafide" },
          { value: "CHARACTER", label: "Character" },
        ]}
      />
      <TextField id="start-next" label="Next number" name="next" inputMode="numeric" required maxLength={8} error={state.fieldErrors?.next} />
      <SubmitButton variant="outline" className="w-full sm:w-fit">
        Set
      </SubmitButton>
      <div className="sm:col-span-3">
        <FormStatus state={state} />
      </div>
    </form>
  );
}
