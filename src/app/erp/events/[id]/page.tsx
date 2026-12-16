import { notFound } from "next/navigation";
import { requireAuth } from "@/lib/auth/context";
import { ForbiddenError, NotFoundError } from "@/lib/errors";
import { EVENT_PATH_ID, SCHOOL_EVENT_KIND_LABEL } from "@/modules/events/events.schemas";
import { eventStaffOptions, getEvent } from "@/modules/events/events.service";
import { ActionForm } from "@/components/erp/action-form";
import { SelectField, TextField } from "@/components/erp/form";
import { Badge } from "@/components/ui/badge";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { assignDutyAction, cancelEventAction, removeDutyAction, updateEventAction } from "../actions";
import { EventFields } from "../event-fields";

export const metadata = { title: "Event" };

/** Phase 7E-M3 — one event: details, duty roster (listers) or own duty (holders); edit / duties / cancel (event.manage). */
export default async function EventPage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireAuth();
  const { id } = await params;
  if (!EVENT_PATH_ID.test(id)) notFound();
  let e: Awaited<ReturnType<typeof getEvent>>;
  try {
    e = await getEvent(ctx, id);
  } catch (err) {
    if (err instanceof NotFoundError) notFound();
    if (err instanceof ForbiddenError) return <NotPermitted />;
    throw err;
  }
  const staff = e.canManage ? await eventStaffOptions(ctx) : [];
  const facts: [string, string | null][] = [
    ["Kind", SCHOOL_EVENT_KIND_LABEL[e.kind]],
    ["When", `${e.startsOn}${e.endsOn !== e.startsOn ? ` to ${e.endsOn}` : ""}${e.startTime ? `, ${e.startTime}${e.endTime ? `–${e.endTime}` : ""}` : ""}`],
    ["Venue", e.venue],
    ["In charge", e.inCharge],
    ["Session", e.session],
    ["Details", e.details],
  ];
  return (
    <div className="mx-auto grid max-w-3xl gap-4">
      <PageHeader title={e.title} />
      <section className="grid gap-1 rounded-xl border p-4 text-sm" aria-label="Details">
        {e.status === "CANCELLED" && (
          <p>
            <Badge variant="destructive">Cancelled</Badge> {e.cancelledReason}
          </p>
        )}
        {facts
          .filter(([, v]) => v)
          .map(([k, v]) => (
            <span key={k} className="whitespace-pre-line">
              <span className="text-muted-foreground">{k}:</span> {v}
            </span>
          ))}
      </section>

      <section className="grid gap-2" aria-label="Duties">
        <h2 className="font-medium">Duties</h2>
        {e.duties.length === 0 ? (
          <p className="text-sm text-muted-foreground">None assigned.</p>
        ) : (
          <ul className="grid gap-2">
            {e.duties.map((x) => (
              <li key={x.employeeId} className="grid gap-2 rounded-xl border p-3 text-sm sm:grid-cols-[1fr_auto] sm:items-center">
                <span>
                  <span className="font-medium">{x.name}</span> — {x.duty}
                  {x.mine && " (you)"}
                  {e.canManage && !x.notified && <span className="text-muted-foreground"> · not told yet (no staff account)</span>}
                </span>
                {e.canManage && (
                  <ActionForm action={removeDutyAction} submit="Remove" variant="outline" className="grid">
                    <input type="hidden" name="eventId" value={e.id} />
                    <input type="hidden" name="employeeId" value={x.employeeId} />
                  </ActionForm>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {e.canAssign && (
        <details className="rounded-xl border p-4" open={e.duties.length === 0}>
          <summary className="min-h-11 cursor-pointer content-center font-medium">Give a duty</summary>
          <ActionForm action={assignDutyAction} submit="Save duty" className="grid gap-3 sm:grid-cols-2">
            <input type="hidden" name="eventId" value={e.id} />
            <SelectField id="ad-emp" label="Staff member" name="employeeId" options={staff.map((s) => ({ value: s.id, label: s.label }))} />
            <TextField id="ad-duty" label="Duty" name="duty" required maxLength={120} hint="For example: Gate duty 8–9 am, Invigilation room 4." />
          </ActionForm>
          <p className="mt-2 text-xs text-muted-foreground">Saving a duty for someone who already has one changes it. They get an in-app notice.</p>
        </details>
      )}
      {e.canManage && (
        <details className="rounded-xl border p-4">
          <summary className="min-h-11 cursor-pointer content-center font-medium">Edit event</summary>
          <ActionForm action={updateEventAction} submit="Save" keep className="grid gap-3 sm:grid-cols-2">
            <input type="hidden" name="id" value={e.id} />
            <input type="hidden" name="version" value={e.version} />
            <EventFields p="ee" staff={staff} v={e} />
          </ActionForm>
        </details>
      )}
      {e.canManage && (
        <details className="rounded-xl border p-4">
          <summary className="min-h-11 cursor-pointer content-center font-medium">Cancel event</summary>
          <ActionForm action={cancelEventAction} submit="Cancel event" variant="destructive">
            <input type="hidden" name="id" value={e.id} />
            <input type="hidden" name="version" value={e.version} />
            <TextField id="ce-reason" label="Reason" name="reason" required maxLength={300} />
            <p className="text-xs text-muted-foreground">Final. Everyone with a duty is told once.</p>
          </ActionForm>
        </details>
      )}
    </div>
  );
}
