"use client";

import { startTransition, useActionState, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { FormStatus } from "@/components/erp/form";
import { transportImportAction, type TransportImportState } from "./actions";

const initial: TransportImportState = { ok: false };

export function TransportImportForm({ sessions }: { sessions: { id: string; name: string }[] }) {
  const [state, action, pending] = useActionState(transportImportAction, initial);
  const [sessionId, setSessionId] = useState(sessions[0]?.id ?? "");
  const p = state.preview && state.preview.sessionId === sessionId ? state.preview : undefined;
  // Dispatched by hand (not <form action>) so React keeps the chosen file between "Check file" and "Import".
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget, (e.nativeEvent as SubmitEvent).submitter);
    startTransition(() => action(fd));
  };
  return (
    <form onSubmit={submit} className="grid gap-3">
      <input type="hidden" name="digest" value={p?.digest ?? ""} />
      <div className="grid gap-1.5">
        <Label htmlFor="tr-session">Academic session</Label>
        <select id="tr-session" name="sessionId" value={sessionId} onChange={(e) => setSessionId(e.target.value)} className="min-h-11 rounded-lg border border-input bg-background px-3">
          {sessions.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="tr-file">Filled-in file (.xlsx or .csv)</Label>
        <input id="tr-file" name="file" type="file" required accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="min-h-11 rounded-lg border border-input p-2" />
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
      {p && !state.imported && (
        <section aria-label="Check results" className="grid gap-2 rounded-lg border p-3 text-sm">
          {p.plan.fileProblem ? (
            <p className="text-destructive">{p.plan.fileProblem}</p>
          ) : (
            <>
              <p>
                {p.fileName}: {p.plan.counts.rows} row(s) → {p.plan.counts.allocations} new allocation(s); {p.plan.counts.skipped} student(s) already have transport in this session. Nothing has been saved yet.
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
