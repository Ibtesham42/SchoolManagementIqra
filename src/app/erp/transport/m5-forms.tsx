"use client";

import { useActionState } from "react";
import { FormStatus, SubmitButton } from "@/components/erp/form";
import { initialState } from "@/lib/action-state";
import { endLeaversAction, resyncChargesAction } from "./actions-m5";

/** Phase 7A-M5 client forms. Every value is re-validated on the server with the module's strict Zod schema. */

/** End every listed leaver's transport on their leaving date (one button for the whole list). */
export function EndLeaversForm({ sessionId, leavers }: { sessionId: string; leavers: { id: string; version: number }[] }) {
  const [state, action] = useActionState(endLeaversAction, initialState);
  return (
    <form action={action} className="grid gap-2">
      <input type="hidden" name="academicSessionId" value={sessionId} />
      {leavers.map((l) => (
        <span key={l.id} hidden>
          <input type="hidden" name="id" value={l.id} />
          <input type="hidden" name="version" value={l.version} />
        </span>
      ))}
      <FormStatus state={state} />
      <div>
        <SubmitButton className="min-h-11 sm:pointer-fine:min-h-9">
          End transport for all {leavers.length} on their leaving date
        </SubmitButton>
      </div>
    </form>
  );
}

/** Re-run the charge sync for one student (fixes a reconciliation mismatch; issued invoices never change). */
export function ResyncChargesButton({ studentId, sessionId, name }: { studentId: string; sessionId: string; name: string }) {
  const [state, action] = useActionState(resyncChargesAction, initialState);
  return (
    <form action={action} className="grid gap-1">
      <input type="hidden" name="studentId" value={studentId} />
      <input type="hidden" name="academicSessionId" value={sessionId} />
      <div>
        <SubmitButton variant="outline" className="min-h-11 sm:pointer-fine:min-h-9" aria-label={`Fix transport charges for ${name}`}>
          Fix charges
        </SubmitButton>
      </div>
      <FormStatus state={state} />
    </form>
  );
}

/** Download a report as CSV (a plain POST to the export route; the browser saves the file). */
export function CsvButton({ report, sessionId, label }: { report: string; sessionId: string; label: string }) {
  return (
    <form method="post" action={`/api/v1/transport/reports/${report}/export`}>
      <input type="hidden" name="academicSessionId" value={sessionId} />
      <button type="submit" className="inline-flex min-h-11 items-center rounded-lg border px-3 text-sm font-medium hover:bg-muted sm:pointer-fine:min-h-9">
        {label}
      </button>
    </form>
  );
}
