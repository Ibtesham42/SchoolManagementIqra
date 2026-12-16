"use client";

import { startTransition, useActionState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { FormStatus } from "@/components/erp/form";
import { inventoryImportAction, type InventoryImportState } from "./actions";

const initial: InventoryImportState = { ok: false };

function summary(kind: "opening" | "assets", c: Record<string, number>): string {
  return kind === "opening"
    ? `${c.rows} row(s) → ${c.lines} opening line(s), ${c.units} unit(s) in all; ${c.skipped} already have their opening stock.`
    : `${c.rows} row(s) → ${c.assets} new asset(s) (${c.legacyTags} with their tag, ${c.generatedTags} to be tagged); ${c.skipped} already registered.` +
        (c.unrecognisable ? ` ${c.unrecognisable} have neither a tag nor a serial number, so importing this file again would add them again.` : "");
}

export function InventoryImportForm({ kind }: { kind: "opening" | "assets" }) {
  const [state, action, pending] = useActionState(inventoryImportAction, initial);
  const p = state.preview;
  // Dispatched by hand (not <form action>) so React keeps the chosen file between "Check file" and "Import".
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget, (e.nativeEvent as SubmitEvent).submitter);
    startTransition(() => action(fd));
  };
  const id = `inv-${kind}-file`;
  return (
    <form onSubmit={submit} className="grid gap-3">
      <input type="hidden" name="kind" value={kind} />
      <input type="hidden" name="digest" value={p?.digest ?? ""} />
      <div className="grid gap-1.5">
        <Label htmlFor={id}>Filled-in file (.xlsx or .csv)</Label>
        <input id={id} name="file" type="file" required accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="min-h-11 rounded-lg border border-input p-2" />
        {state.fieldErrors?.file && <p className="text-xs text-destructive">{state.fieldErrors.file}</p>}
      </div>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button type="submit" name="intent" value="check" variant="outline" disabled={pending} className="min-h-11 w-full sm:w-fit">
          {pending ? "Please wait…" : "Check file"}
        </Button>
        {p?.canConfirm && !state.imported && (
          <Button type="submit" name="intent" value="import" disabled={pending} className="min-h-11 w-full sm:w-fit">
            Import
          </Button>
        )}
      </div>
      <FormStatus state={state} />
      {state.imported && typeof state.imported.generatedFrom === "string" && (
        <p role="status" className="text-sm">
          New tags: {state.imported.generatedFrom}
          {state.imported.generatedTo !== state.imported.generatedFrom ? ` to ${state.imported.generatedTo}` : ""}.
        </p>
      )}
      {p && !state.imported && (
        <section aria-label="Check results" className="grid gap-2 rounded-lg border p-3 text-sm">
          {p.plan.fileProblem ? (
            <p className="text-destructive">{p.plan.fileProblem}</p>
          ) : (
            <>
              <p>
                {p.fileName}: {summary(kind, p.plan.counts)} Nothing has been saved yet.
              </p>
              {p.plan.problems.length > 0 && (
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
              )}
            </>
          )}
        </section>
      )}
    </form>
  );
}
