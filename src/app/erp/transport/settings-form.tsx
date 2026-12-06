"use client";

import { useActionState } from "react";
import { FormStatus, SubmitButton, TextField } from "@/components/erp/form";
import { initialState } from "@/lib/action-state";
import { updateTransportSettingsAction } from "./actions";
import { DOC_TYPE_LABEL } from "./labels";

const TYPES = ["RC", "INSURANCE", "FITNESS", "PERMIT", "PUC", "ROAD_TAX"] as const;

/** Phase 7A (O7): which document types every running vehicle must have, and when to warn before expiry. */
export function TransportSettingsForm({ mandatory, alertDays }: { mandatory: string[]; alertDays: number[] }) {
  const [state, action] = useActionState(updateTransportSettingsAction, initialState);
  return (
    <form action={action} className="grid gap-4">
      <fieldset className="grid gap-2">
        <legend className="mb-1 text-sm font-medium">Documents every vehicle in service must have</legend>
        <div className="grid gap-1 sm:grid-cols-2">
          {TYPES.map((t) => (
            <label key={t} className="flex min-h-11 items-center gap-3 rounded-lg border px-3 text-sm">
              <input type="checkbox" name="mandatoryDocTypes" value={t} defaultChecked={mandatory.includes(t)} className="size-4" />
              {DOC_TYPE_LABEL[t]}
            </label>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">Missing ones are listed on the transport overview. They warn; they don&apos;t stop a route.</p>
      </fieldset>
      <TextField id="ts-days" label="Warn this many days before expiry" name="alertDays" defaultValue={alertDays.join(", ")} maxLength={20} inputMode="numeric" hint="Up to 4 numbers, e.g. 30, 7, 0 (0 = on the expiry day)." error={state.fieldErrors?.alertDays} />
      <FormStatus state={state} />
      <SubmitButton className="w-full sm:w-fit">Save settings</SubmitButton>
    </form>
  );
}
