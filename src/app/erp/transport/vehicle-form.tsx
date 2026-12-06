"use client";

import { useActionState, useState } from "react";
import { FormStatus, SelectField, SubmitButton, TextField } from "@/components/erp/form";
import { initialState } from "@/lib/action-state";
import { createVehicleAction, updateVehicleAction } from "./actions";
import { OWNERSHIP_LABEL, VEHICLE_KIND_LABEL } from "./labels";

export interface VehicleFormDefaults {
  id?: string;
  version?: number;
  registrationNo: string;
  label: string;
  kind: keyof typeof VEHICLE_KIND_LABEL;
  seatingCapacity: string;
  ownership: keyof typeof OWNERSHIP_LABEL;
  contractorName: string;
}

/** Phase 7A-M2 — add (no id) or edit a vehicle. Controlled fields keep typed text after a server error. */
export function VehicleForm({ defaults }: { defaults: VehicleFormDefaults }) {
  const editing = Boolean(defaults.id);
  const [state, action] = useActionState(editing ? updateVehicleAction : createVehicleAction, initialState);
  const [v, setV] = useState(defaults);
  const set = (k: keyof VehicleFormDefaults) => (e: { target: { value: string } }) => setV((x) => ({ ...x, [k]: e.target.value }));
  const fe = state.fieldErrors ?? {};
  return (
    <form action={action} className="grid gap-4">
      {editing && (
        <>
          <input type="hidden" name="id" value={defaults.id} />
          <input type="hidden" name="version" value={String(defaults.version)} />
        </>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField id="v-reg" label="Registration number" name="registrationNo" value={v.registrationNo} onChange={set("registrationNo")} maxLength={20} autoCapitalize="characters" required hint="As on the RC, e.g. KA 01 AB 1234." error={fe.registrationNo} />
        <TextField id="v-label" label="Name" name="label" value={v.label} onChange={set("label")} maxLength={40} required hint="How staff call it, e.g. Bus 3." error={fe.label} />
        <SelectField id="v-kind" label="Kind" name="kind" value={v.kind} onChange={set("kind")} options={Object.entries(VEHICLE_KIND_LABEL).map(([value, label]) => ({ value, label }))} error={fe.kind} />
        <TextField id="v-seats" label="Seats for students" name="seatingCapacity" type="number" inputMode="numeric" min={1} max={100} value={v.seatingCapacity} onChange={set("seatingCapacity")} required hint="Routes can't allocate more students than this." error={fe.seatingCapacity} />
        <SelectField id="v-own" label="Ownership" name="ownership" value={v.ownership} onChange={set("ownership")} options={Object.entries(OWNERSHIP_LABEL).map(([value, label]) => ({ value, label }))} error={fe.ownership} />
        {v.ownership === "CONTRACTED" ? (
          <TextField id="v-contractor" label="Contractor" name="contractorName" value={v.contractorName} onChange={set("contractorName")} maxLength={120} required error={fe.contractorName} />
        ) : (
          <input type="hidden" name="contractorName" value="" />
        )}
      </div>
      <FormStatus state={state} />
      <SubmitButton className="w-full sm:w-fit">{editing ? "Save vehicle" : "Add vehicle"}</SubmitButton>
    </form>
  );
}
