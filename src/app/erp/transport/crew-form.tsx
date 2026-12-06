"use client";

import { useActionState, useState } from "react";
import { FormStatus, SelectField, SubmitButton, TextField } from "@/components/erp/form";
import { initialState } from "@/lib/action-state";
import { createCrewAction, updateCrewAction } from "./actions";
import { CREW_ROLE_LABEL } from "./labels";

export interface CrewFormDefaults {
  id?: string;
  version?: number;
  role: keyof typeof CREW_ROLE_LABEL;
  kind: "EMPLOYEE" | "EXTERNAL";
  employeeId: string;
  externalName: string;
  externalPhone: string;
  agency: string;
  licenceNo: string;
  licenceExpiresOn: string;
}

/**
 * Phase 7A-M2 — add or edit a crew member (O8): a staff member (active, non-teaching — chosen from the list the server
 * gives) or an external person from an agency. A driver needs a licence number and expiry. The server re-checks all.
 */
export function CrewForm({ defaults, employees }: { defaults: CrewFormDefaults; employees: { id: string; fullName: string; employeeCode: string }[] }) {
  const editing = Boolean(defaults.id);
  const [state, action] = useActionState(editing ? updateCrewAction : createCrewAction, initialState);
  const [v, setV] = useState(defaults);
  const set = (k: keyof CrewFormDefaults) => (e: { target: { value: string } }) => setV((x) => ({ ...x, [k]: e.target.value }));
  const fe = state.fieldErrors ?? {};
  const external = v.kind === "EXTERNAL";
  return (
    <form action={action} className="grid gap-4">
      {editing && (
        <>
          <input type="hidden" name="id" value={defaults.id} />
          <input type="hidden" name="version" value={String(defaults.version)} />
        </>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField id="c-role" label="Role" name="role" value={v.role} onChange={set("role")} options={Object.entries(CREW_ROLE_LABEL).map(([value, label]) => ({ value, label }))} error={fe.role} />
        {editing ? (
          <div className="grid gap-1.5">
            <input type="hidden" name="kind" value={v.kind} />
            <span className="text-sm font-medium">Who</span>
            <span className="text-sm">{external ? "An external person (agency)" : "A staff member"}</span>
          </div>
        ) : (
          <SelectField
            id="c-kind"
            label="Who"
            name="kind"
            value={v.kind}
            onChange={set("kind")}
            options={[
              { value: "EMPLOYEE", label: "A staff member" },
              { value: "EXTERNAL", label: "An external person (agency)" },
            ]}
            error={fe.kind}
          />
        )}
      </div>
      {external ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <input type="hidden" name="employeeId" value="" />
          <TextField id="c-name" label="Name" name="externalName" value={v.externalName} onChange={set("externalName")} maxLength={120} required error={fe.externalName} />
          <TextField id="c-phone" label="Phone (from the agency, optional)" name="externalPhone" type="tel" inputMode="tel" value={v.externalPhone} onChange={set("externalPhone")} maxLength={14} error={fe.externalPhone} />
          <TextField id="c-agency" label="Agency (optional)" name="agency" value={v.agency} onChange={set("agency")} maxLength={120} error={fe.agency} />
        </div>
      ) : (
        <>
          <input type="hidden" name="externalName" value="" />
          <input type="hidden" name="externalPhone" value="" />
          <input type="hidden" name="agency" value="" />
          {editing ? (
            <>
              <input type="hidden" name="employeeId" value={v.employeeId} />
              <p className="text-sm text-muted-foreground">
                The person can&apos;t be changed. To replace them, add a new crew member and deactivate this one.
                {fe.employeeId ? <span className="block text-destructive">{fe.employeeId}</span> : null}
              </p>
            </>
          ) : (
          <SelectField
            id="c-employee"
            label="Staff member"
            name="employeeId"
            value={v.employeeId}
            onChange={set("employeeId")}
            options={[{ value: "", label: employees.length ? "Choose…" : "No active non-teaching staff" }, ...employees.map((e) => ({ value: e.id, label: `${e.fullName} (${e.employeeCode})` }))]}
            hint="Active, non-teaching staff only. Their work phone is shown as contact."
            error={fe.employeeId}
          />
          )}
        </>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField id="c-licence" hint={editing ? "Changing or removing the number removes the stored licence scan." : undefined} label={v.role === "DRIVER" ? "Driving licence number" : "Driving licence number (optional)"} name="licenceNo" value={v.licenceNo} onChange={set("licenceNo")} maxLength={24} autoCapitalize="characters" autoComplete="off" required={v.role === "DRIVER"} error={fe.licenceNo} />
        <TextField id="c-expiry" label={v.role === "DRIVER" ? "Licence valid until" : "Licence valid until (optional)"} name="licenceExpiresOn" type="date" value={v.licenceExpiresOn} onChange={set("licenceExpiresOn")} required={v.role === "DRIVER"} error={fe.licenceExpiresOn} />
      </div>
      <FormStatus state={state} />
      <SubmitButton className="w-full sm:w-fit">{editing ? "Save" : "Add crew member"}</SubmitButton>
    </form>
  );
}
