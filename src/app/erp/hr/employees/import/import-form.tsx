"use client";

import { startTransition, useActionState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { FormStatus } from "@/components/erp/form";
import { employeeImportAction, type EmployeeImportState } from "./actions";

const initial: EmployeeImportState = { ok: false };

export function EmployeeImportForm() {
  const [state, action, pending] = useActionState(employeeImportAction, initial);
  const p = state.preview;
  // Dispatched by hand (not <form action>) so React keeps the chosen file between "Check file" and "Import".
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget, (e.nativeEvent as SubmitEvent).submitter);
    startTransition(() => action(fd));
  };
  return (
    <form onSubmit={submit} className="grid gap-4">
      <input type="hidden" name="digest" value={p?.digest ?? ""} />
      <div className="grid gap-1.5">
        <Label htmlFor="emp-file">Filled-in file (.xlsx or .csv)</Label>
        <input id="emp-file" name="file" type="file" required accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="min-h-11 rounded-lg border border-input p-2" />
        {state.fieldErrors?.file && <p className="text-xs text-destructive">{state.fieldErrors.file}</p>}
      </div>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button type="submit" name="intent" value="check" variant="outline" disabled={pending} className="min-h-11 w-full sm:w-fit">
          {pending ? "Please wait…" : "Check file"}
        </Button>
        {p?.canConfirm && !state.imported && (
          <Button type="submit" name="intent" value="import" disabled={pending} className="min-h-11 w-full sm:w-fit">
            Import {p.plan.counts.employees} staff member{p.plan.counts.employees === 1 ? "" : "s"}
          </Button>
        )}
      </div>
      <FormStatus state={state} />
      {state.imported && (
        <p role="status" className="text-sm">
          {state.imported.skipped > 0 && `${state.imported.skipped} row(s) were already in the ERP and were skipped. `}
          {state.imported.generatedFrom && `New employee IDs: ${state.imported.generatedFrom}${state.imported.generatedTo !== state.imported.generatedFrom ? ` to ${state.imported.generatedTo}` : ""}.`}
        </p>
      )}
      {p && !state.imported && (
        <section aria-label="Check results" className="grid gap-2 rounded-lg border p-3 text-sm">
          {p.plan.fileProblem ? (
            <p className="text-destructive">{p.plan.fileProblem}</p>
          ) : (
            <>
              <p>
                {p.fileName}: {p.plan.counts.rows} row(s) → {p.plan.counts.employees} new staff member(s) ({p.plan.counts.legacyCodes} with their existing code, {p.plan.counts.generatedCodes} to be numbered), {p.plan.counts.skipped}{" "}
                already imported. Nothing has been saved yet.
              </p>
              {p.plan.problems.length > 0 ? (
                <>
                  <p className="font-medium text-destructive">Fix these rows and check the file again — nothing is imported while any row has a problem:</p>
                  <ul className="grid list-disc gap-1 pl-5">
                    {p.plan.problems.slice(0, 50).map((x, i) => (
                      <li key={i}>
                        Row {x.row}: {x.message}
                      </li>
                    ))}
                  </ul>
                  {p.plan.problems.length > 50 && <p>…and {p.plan.problems.length - 50} more.</p>}
                </>
              ) : (
                p.plan.rows.length > 0 && (
                  <details>
                    <summary className="min-h-11 cursor-pointer py-2">Staff to import ({p.plan.rows.length})</summary>
                    <ul className="grid gap-1">
                      {p.plan.rows.map((r) => (
                        <li key={r.row}>
                          Row {r.row}: {r.employeeCode ?? "(new code)"} — {r.fullName}
                        </li>
                      ))}
                    </ul>
                  </details>
                )
              )}
            </>
          )}
        </section>
      )}
    </form>
  );
}
