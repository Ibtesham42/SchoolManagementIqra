"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { FormStatus, SelectField, SubmitButton, TextField } from "@/components/erp/form";
import { Label } from "@/components/ui/label";
import { initialState } from "@/lib/action-state";
import { blockAction, issueAction, librarySettingsAction, liftBlockAction, postFineAction, renewAction, returnAction, settleFineAction, waiveFineAction, type ReturnState } from "./desk-actions";

const TEXTAREA = "min-h-20 w-full rounded-lg border border-input bg-background px-3 py-2 text-base sm:text-sm";

/** Return by accession number (one field, Enter submits; the field clears and keeps focus for the next book). */
export function ReturnForm() {
  const [condition, setCondition] = useState("OK");
  const [state, action] = useActionState(async (prev: ReturnState, fd: FormData) => {
    const r = await returnAction(prev, fd);
    if (r.ok) setCondition("OK");
    return r;
  }, initialState as ReturnState);
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state.ok) {
      ref.current?.reset();
      ref.current?.querySelector<HTMLInputElement>("input[name=accessionNo]")?.focus();
    }
  }, [state]);
  return (
    <form ref={ref} action={action} className="grid gap-3 sm:grid-cols-[1fr_12rem_auto] sm:items-end">
      <TextField id="ret-acc" label="Return a book — accession number" name="accessionNo" required maxLength={20} autoComplete="off" inputMode="text" error={state.fieldErrors?.accessionNo} />
      <SelectField
        id="ret-cond"
        label="Condition"
        name="condition"
        value={condition}
        onChange={(e) => setCondition(e.target.value)}
        options={[
          { value: "OK", label: "Returned fine" },
          { value: "DAMAGED", label: "Returned damaged" },
          { value: "LOST", label: "Lost" },
        ]}
      />
      <SubmitButton className="w-full sm:w-fit">Return</SubmitButton>
      {condition !== "OK" && (
        <div className="sm:col-span-3">
          <TextField id="ret-charge" label="Replacement charge (₹, optional)" name="charge" inputMode="decimal" maxLength={13} hint="Leave empty to use the copy's recorded price. No price and no amount = no charge." error={state.fieldErrors?.charge} />
        </div>
      )}
      <div className="sm:col-span-3">
        <FormStatus state={state} />
      </div>
    </form>
  );
}

export function IssueForm({ kind, borrowerId, left }: { kind: string; borrowerId: string; left: number }) {
  const [state, action] = useActionState(issueAction, initialState);
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state.ok) ref.current?.reset();
  }, [state]);
  return (
    <form ref={ref} action={action} className="grid gap-3">
      <input type="hidden" name="kind" value={kind} />
      <input type="hidden" name="borrowerId" value={borrowerId} />
      <div className="grid gap-1.5">
        <Label htmlFor="iss-acc">Issue books — accession numbers</Label>
        <textarea id="iss-acc" name="accessionNos" required maxLength={400} className={TEXTAREA} aria-describedby="iss-acc-hint" autoComplete="off" />
        <p id="iss-acc-hint" className="text-xs text-muted-foreground">
          One per line (or separated by spaces). This borrower can take {left} more now.
        </p>
        {state.fieldErrors?.accessionNos && <p className="text-sm text-destructive">{state.fieldErrors.accessionNos}</p>}
      </div>
      <SubmitButton className="w-full sm:w-fit">Issue</SubmitButton>
      <FormStatus state={state} />
    </form>
  );
}

export function RenewButton({ loanId, version }: { loanId: string; version: number }) {
  const [state, action] = useActionState(renewAction, initialState);
  return (
    <form action={action} className="grid gap-2">
      <input type="hidden" name="loanId" value={loanId} />
      <input type="hidden" name="version" value={String(version)} />
      <SubmitButton variant="outline" className="min-h-11 w-full sm:w-fit">
        Renew
      </SubmitButton>
      <FormStatus state={state} />
    </form>
  );
}

export function BlockForm({ kind, borrowerId }: { kind: string; borrowerId: string }) {
  const [state, action] = useActionState(blockAction, initialState);
  return (
    <form action={action} className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
      <input type="hidden" name="kind" value={kind} />
      <input type="hidden" name="borrowerId" value={borrowerId} />
      <TextField id="blk-reason" label="Block from borrowing — reason" name="reason" required maxLength={300} error={state.fieldErrors?.reason} />
      <SubmitButton variant="outline" className="w-full sm:w-fit">
        Block
      </SubmitButton>
      <div className="sm:col-span-2">
        <FormStatus state={state} />
      </div>
    </form>
  );
}

export function LiftBlockForm({ blockId, version }: { blockId: string; version: number }) {
  const [state, action] = useActionState(liftBlockAction, initialState);
  return (
    <form action={action} className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
      <input type="hidden" name="blockId" value={blockId} />
      <input type="hidden" name="version" value={String(version)} />
      <TextField id="lift-reason" label="Lift the block — reason" name="reason" required maxLength={300} error={state.fieldErrors?.reason} />
      <SubmitButton variant="outline" className="w-full sm:w-fit">
        Lift block
      </SubmitButton>
      <div className="sm:col-span-2">
        <FormStatus state={state} />
      </div>
    </form>
  );
}

/** Per-fine actions in the register: post to fees, settle (staff), waive (library.manage). */
export function FineActions({ fineId, version, canPost, canSettle, canWaive }: { fineId: string; version: number; canPost: boolean; canSettle: boolean; canWaive: boolean }) {
  const [postState, post] = useActionState(postFineAction, initialState);
  const [settleState, settle] = useActionState(settleFineAction, initialState);
  const [waiveState, waive] = useActionState(waiveFineAction, initialState);
  return (
    <div className="grid gap-3">
      {canPost && (
        <form action={post} className="grid gap-2">
          <input type="hidden" name="fineId" value={fineId} />
          <input type="hidden" name="version" value={String(version)} />
          <SubmitButton variant="outline" className="min-h-11 w-full sm:w-fit">
            Add to fees
          </SubmitButton>
          <FormStatus state={postState} />
        </form>
      )}
      {canSettle && (
        <form action={settle} className="grid gap-2 sm:grid-cols-[1fr_auto] sm:items-end">
          <input type="hidden" name="fineId" value={fineId} />
          <input type="hidden" name="version" value={String(version)} />
          <TextField id={`settle-${fineId}`} label="Settled — note" name="note" required maxLength={200} hint="For example: paid in cash, library receipt book 12 / 34." error={settleState.fieldErrors?.note} />
          <SubmitButton variant="outline" className="w-full sm:w-fit">
            Mark settled
          </SubmitButton>
          <div className="sm:col-span-2">
            <FormStatus state={settleState} />
          </div>
        </form>
      )}
      {canWaive && (
        <form action={waive} className="grid gap-2 sm:grid-cols-[1fr_auto] sm:items-end">
          <input type="hidden" name="fineId" value={fineId} />
          <input type="hidden" name="version" value={String(version)} />
          <TextField id={`waive-${fineId}`} label="Waive — reason" name="reason" required maxLength={300} error={waiveState.fieldErrors?.reason} />
          <SubmitButton variant="outline" className="w-full sm:w-fit">
            Waive
          </SubmitButton>
          <div className="sm:col-span-2">
            <FormStatus state={waiveState} />
          </div>
        </form>
      )}
    </div>
  );
}

type Rule = { maxOpen: number; loanDays: number; renewals: number } | null;
export interface LibraryRulesDefaults {
  STUDENT: Rule;
  EMPLOYEE: Rule;
  fines: { perDay: string; graceDays: number; cap: string | null; staffFines: boolean };
}

export function LibrarySettingsForm({ defaults, canEdit }: { defaults: LibraryRulesDefaults; canEdit: boolean }) {
  const [state, action] = useActionState(librarySettingsAction, initialState);
  const fe = state.fieldErrors ?? {};
  const n = (v: number | undefined) => (v === undefined ? "" : String(v));
  const ruleBlock = (prefix: "student" | "staff", title: string, r: Rule) => (
    <fieldset className="grid gap-3 rounded-xl border p-4 sm:grid-cols-3" disabled={!canEdit}>
      <legend className="px-1 font-medium">{title}</legend>
      <TextField id={`${prefix}MaxOpen`} label="Books at a time" name={`${prefix}MaxOpen`} inputMode="numeric" defaultValue={n(r?.maxOpen)} error={fe[`${prefix}MaxOpen`]} />
      <TextField id={`${prefix}LoanDays`} label="Loan days" name={`${prefix}LoanDays`} inputMode="numeric" defaultValue={n(r?.loanDays)} error={fe[`${prefix}LoanDays`]} />
      <TextField id={`${prefix}Renewals`} label="Renewals allowed" name={`${prefix}Renewals`} inputMode="numeric" defaultValue={n(r?.renewals)} error={fe[`${prefix}Renewals`]} />
      <p className="text-xs text-muted-foreground sm:col-span-3">Leave all three empty to stop lending to this group.</p>
    </fieldset>
  );
  return (
    <form action={action} className="grid gap-4">
      {ruleBlock("student", "Students", defaults.STUDENT)}
      {ruleBlock("staff", "Staff", defaults.EMPLOYEE)}
      <fieldset className="grid gap-3 rounded-xl border p-4 sm:grid-cols-3" disabled={!canEdit}>
        <legend className="px-1 font-medium">Late-return fines</legend>
        <TextField id="finePerDay" label="Fine per day (₹)" name="finePerDay" inputMode="decimal" defaultValue={defaults.fines.perDay === "0.00" ? "" : defaults.fines.perDay} hint="Empty or 0 = no fines." error={fe.finePerDay} />
        <TextField id="graceDays" label="Grace days" name="graceDays" inputMode="numeric" defaultValue={String(defaults.fines.graceDays)} error={fe.graceDays} />
        <TextField id="fineCap" label="Most per book (₹)" name="fineCap" inputMode="decimal" defaultValue={defaults.fines.cap ?? ""} hint="Empty = no limit." error={fe.fineCap} />
        <label className="flex min-h-11 items-center gap-2 text-sm sm:col-span-3">
          <input type="checkbox" name="staffFines" value="on" defaultChecked={defaults.fines.staffFines} className="size-5" />
          Fine staff for late returns too
        </label>
        <p className="text-xs text-muted-foreground sm:col-span-3">Days are calendar days (holidays included). Student fines are added to the next fee invoice; lost or damaged books are charged the copy&apos;s price or an amount entered at the desk.</p>
      </fieldset>
      {canEdit && <SubmitButton className="w-full sm:w-fit">Save rules</SubmitButton>}
      <FormStatus state={state} />
    </form>
  );
}
