import Link from "next/link";
import { requireAuth } from "@/lib/auth/context";
import { canListEvents, canManageEvents } from "@/modules/events/events.policy";
import { eventListSchema, SCHOOL_EVENT_KIND_LABEL } from "@/modules/events/events.schemas";
import { eventStaffOptions, listEvents, myDuties } from "@/modules/events/events.service";
import { ActionForm } from "@/components/erp/action-form";
import { Badge } from "@/components/ui/badge";
import { PageHeader } from "@/components/erp/page-header";
import { createEventAction } from "./actions";
import { EventFields } from "./event-fields";
import { MyDuties } from "./my-duties";

export const metadata = { title: "Events" };

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** Phase 7E-M3 (O28) — internal events: own duties for every staff member; the full list for event.manage / academic.read. */
export default async function EventsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireAuth();
  const duties = await myDuties(ctx);
  const lister = canListEvents(ctx);
  const sp = await searchParams;
  const parsed = eventListSchema.safeParse({ when: one(sp.when) ?? "upcoming", page: one(sp.page) ?? "1" });
  const filter = parsed.success ? parsed.data : { when: "upcoming" as const, page: 1 };
  const r = lister ? await listEvents(ctx, filter) : null;
  const staff = canManageEvents(ctx) ? await eventStaffOptions(ctx) : null;
  const pages = r ? Math.max(1, Math.ceil(r.total / r.pageSize)) : 1;
  const href = (when: string, page = 1) => `?${new URLSearchParams({ when, page: String(page) })}`;
  return (
    <div className="mx-auto grid max-w-4xl gap-4">
      <PageHeader title="Events" description="Internal school events and staff duties. Families don't see these; tell them through notices or the calendar." />
      <MyDuties duties={duties} />
      {r && (
        <section className="grid gap-3" aria-label="All events">
          <nav aria-label="Which events" className="flex gap-1">
            {(["upcoming", "past"] as const).map((w) => (
              <Link key={w} href={href(w)} aria-current={filter.when === w ? "page" : undefined} className={`inline-flex min-h-11 items-center rounded-lg px-3 text-sm hover:bg-muted ${filter.when === w ? "bg-muted font-semibold" : "text-muted-foreground"}`}>
                {w === "upcoming" ? "Upcoming" : "Past"}
              </Link>
            ))}
          </nav>
          {r.rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">No events.</p>
          ) : (
            <ul className="grid gap-2">
              {r.rows.map((e) => (
                <li key={e.id} className="grid gap-1 rounded-xl border p-3 text-sm sm:grid-cols-[1fr_auto] sm:items-center">
                  <span className="grid gap-0.5">
                    <Link href={`/erp/events/${e.id}`} className="pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:min-w-11 pointer-coarse:items-center font-medium underline-offset-4 hover:underline">
                      {e.title}
                    </Link>
                    <span className="text-muted-foreground">
                      {SCHOOL_EVENT_KIND_LABEL[e.kind]} · {e.startsOn}
                      {e.endsOn !== e.startsOn ? ` to ${e.endsOn}` : ""}
                      {e.startTime ? ` at ${e.startTime}` : ""}
                      {e.venue ? ` · ${e.venue}` : ""} · {e.duties} dut{e.duties === 1 ? "y" : "ies"}
                    </span>
                  </span>
                  {e.status === "CANCELLED" && <Badge variant="destructive">Cancelled</Badge>}
                </li>
              ))}
            </ul>
          )}
          {pages > 1 && (
            <nav aria-label="Pages" className="flex items-center justify-between gap-2 text-sm">
              {filter.page > 1 ? <Link href={href(filter.when, filter.page - 1)} className="inline-flex min-h-11 items-center underline">Previous</Link> : <span />}
              <span>
                Page {filter.page} of {pages}
              </span>
              {filter.page < pages ? <Link href={href(filter.when, filter.page + 1)} className="inline-flex min-h-11 items-center underline">Next</Link> : <span />}
            </nav>
          )}
        </section>
      )}
      {staff && (
        <section className="grid gap-3 rounded-xl border p-4" aria-label="New event">
          <h2 className="font-medium">New event</h2>
          <ActionForm action={createEventAction} submit="Add event" className="grid gap-3 sm:grid-cols-2">
            <EventFields p="ne" staff={staff} />
          </ActionForm>
        </section>
      )}
    </div>
  );
}
