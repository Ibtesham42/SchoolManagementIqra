"use client";

import { startTransition, useActionState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { FormStatus } from "@/components/erp/form";
import { studentImportAction, type StudentImportState } from "./actions";

const initial: StudentImportState = { ok: false };

export function StudentImportForm({ sessions }: { sessions: { id: string; name: string; status: string }[] }) {
  const [state, action, pending] = useActionState(studentImportAction, initial);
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
        <Label htmlFor="imp-session">Academic session to enroll them in</Label>
        <select id="imp-session" name="sessionId" required defaultValue={sessions.find((s) => s.status === "ACTIVE")?.id ?? sessions[0]?.id} className="min-h-11 rounded-lg border border-input bg-background px-3">
          {sessions.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
              {s.status === "PLANNED" ? " (planned)" : ""}
            </option>
          ))}
        </select>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="imp-file">Filled-in file (.xlsx or .csv)</Label>
        <input id="imp-file" name="file" type="file" required accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="min-h-11 rounded-lg border border-input p-2" />
        {state.fieldErrors?.file && <p className="text-xs text-destructive">{state.fieldErrors.file}</p>}
      </div>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button type="submit" name="intent" value="check" variant="outline" disabled={pending} className="min-h-11 w-full sm:w-fit">
          {pending ? "Please wait…" : "Check file"}
        </Button>
        {p?.canConfirm && !state.imported && (
          <Button type="submit" name="intent" value="import" disabled={pending} className="min-h-11 w-full sm:w-fit">
            Import {p.plan.counts.students} student{p.plan.counts.students === 1 ? "" : "s"}
          </Button>
        )}
      </div>
      <FormStatus state={state} />
      {state.imported && (
        <p role="status" className="text-sm">
          {state.imported.skipped > 0 && `${state.imported.skipped} row(s) were already in the ERP and were skipped. `}
          {state.imported.studentCodeFrom && `New student IDs: ${state.imported.studentCodeFrom}${state.imported.studentCodeTo !== state.imported.studentCodeFrom ? ` to ${state.imported.studentCodeTo}` : ""}.`}
        </p>
      )}
      {p && !state.imported && (
        <section aria-label="Check results" className="grid gap-2 rounded-lg border p-3 text-sm">
          {p.plan.fileProblem ? (
            <p className="text-destructive">{p.plan.fileProblem}</p>
          ) : (
            <>
              {p.windowProblem && <p className="font-medium">{p.windowProblem}</p>}
              <p>
                {p.fileName} into {p.sessionName}: {p.plan.counts.rows} row(s) → {p.plan.counts.students} new student(s), {p.plan.counts.skipped} already imported, {p.plan.counts.newGuardians} new guardian record(s). Nothing has been saved yet.
              </p>
              {p.plan.counts.matchingExisting > 0 && (
                <p>
                  {p.plan.counts.matchingExisting} guardian(s) have the same name and phone as a guardian already in the ERP. A new record is still created (the
                  import never joins families by itself); if it is the same person, link them on the student&apos;s Guardians tab after importing.
                </p>
              )}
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
                    <summary className="min-h-11 cursor-pointer py-2">Students to import ({p.plan.rows.length})</summary>
                    <ul className="grid gap-1">
                      {p.plan.rows.map((r) => (
                        <li key={r.row}>
                          Row {r.row}: {r.admissionNo} — {r.fullName} ({r.classCode})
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
