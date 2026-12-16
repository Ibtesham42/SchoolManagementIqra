import Link from "next/link";
import { requireAuth } from "@/lib/auth/context";
import { formatDateOnly } from "@/lib/format";
import { canEditTransportSettings } from "@/modules/settings/settings.service";
import { getStudentTransport, listLeaverAllocations, searchStudentsForTransport } from "@/modules/transport/allocations.service";
import { transportExpiryContext } from "@/modules/transport/transport-dashboard.service";
import { routeChoices, transportSessions } from "@/modules/transport/routes.service";
import { canAssignTransport, canManageTransport, canReadTransport } from "@/modules/transport/transport.policy";
import { canImportTransport } from "@/modules/transport/transport-import.service";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { AllocateForm, ChangeAllocationForm, EndAllocationForm } from "../m4-forms";
import { pickSession, SessionPicker, TransportTabs } from "../transport-tabs";

export const metadata = { title: "Student transport" };

const MODE = { BOTH: "Pick-up and drop", PICKUP: "Pick-up only", DROP: "Drop only" } as const;
const day = (d: string) => formatDateOnly(new Date(`${d}T00:00:00.000Z`));

/** Phase 7A-M4 (O4, O6, O9) — find a student, allocate / change / end transport; leavers who still hold a seat. */
export default async function AllocationsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireAuth();
  if (!canReadTransport(ctx)) return <NotPermitted />;
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q.slice(0, 100) : "";
  const sessions = await transportSessions(ctx);
  const session = pickSession(sessions, sp.session);
  const assign = canAssignTransport(ctx) && session !== undefined && session.status !== "CLOSED";
  const [found, routes, leavers, exp] = session
    ? await Promise.all([
        assign && q.length >= 2 ? searchStudentsForTransport(ctx, session.id, q) : Promise.resolve([]),
        assign ? routeChoices(ctx, session.id) : Promise.resolve([]),
        listLeaverAllocations(ctx, session.id),
        transportExpiryContext(ctx),
      ])
    : [[], [], [], { today: "" }];
  // 7A-M6: result of an allocation (fixed code + integer counts from the action's redirect; no URL text is shown).
  const count = (v: string | string[] | undefined) => (typeof v === "string" && /^\d{1,3}$/.test(v) ? Number(v) : 0);
  const allocated = sp.done === "allocated" ? { added: count(sp.added), removed: count(sp.removed) } : null;
  const histories = new Map(await Promise.all(found.filter((f) => f.liveAllocationId).map(async (f) => [f.studentId, await getStudentTransport(ctx, f.studentId)] as const)));
  return (
    <div className="mx-auto grid max-w-4xl gap-4">
      <PageHeader
        title="Student transport"
        description="Give a student a seat on a route, change the route or stop, or end transport. Transport fees follow automatically on invoices not issued yet."
        actions={
          canImportTransport(ctx) ? (
            <Button asChild variant="outline" className="min-h-11 w-full sm:w-fit">
              <Link href="/erp/transport/import">Import allocations</Link>
            </Button>
          ) : undefined
        }
      />
      <TransportTabs current="allocations" manage={canEditTransportSettings(ctx)} rollover={canManageTransport(ctx)} />
      <SessionPicker sessions={sessions} current={session?.id ?? ""} action="/erp/transport/allocations" />
      {allocated && (
        <Alert role="status">
          <AlertDescription>
            Transport allocated.{" "}
            {allocated.added || allocated.removed
              ? `Transport charges: ${allocated.added} added, ${allocated.removed} removed, on installments not invoiced yet.`
              : "No installment needed a transport charge."}
          </AlertDescription>
        </Alert>
      )}
      {!session ? (
        <Alert>
          <AlertDescription>No academic session exists yet.</AlertDescription>
        </Alert>
      ) : (
        <>
          {leavers.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle>
                  <h2>Students who left but still have transport</h2>
                </CardTitle>
                <CardDescription>They don&apos;t hold a seat any more. End their transport so no further charges are added.</CardDescription>
              </CardHeader>
              <CardContent>
                <ul className="grid gap-3">
                  {leavers.map((l) => (
                    <li key={l.id} className="grid gap-2 rounded-lg border p-3 text-sm">
                      <span className="font-medium">
                        {l.fullName} ({l.studentCode}) · route {l.routeCode} · {l.leftOn ? `left ${day(l.leftOn)}` : l.enrollmentStatus.toLowerCase()}
                      </span>
                      {canAssignTransport(ctx) && <EndAllocationForm allocation={{ id: l.id, version: l.version }} today={exp.today} />}
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          )}
          {assign ? (
            <Card>
              <CardHeader>
                <CardTitle>
                  <h2>Find a student</h2>
                </CardTitle>
                <CardDescription>Students enrolled in {session.name}.</CardDescription>
              </CardHeader>
              <CardContent className="grid gap-3">
                <form method="get" action="/erp/transport/allocations" className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
                  <input type="hidden" name="session" value={session.id} />
                  <label className="grid gap-1.5 text-sm font-medium" htmlFor="tr-q">
                    Name, student ID or admission number
                    <input id="tr-q" name="q" defaultValue={q} minLength={2} maxLength={100} required className="h-11 w-full rounded-lg border border-input bg-background px-3 text-base sm:pointer-fine:h-9 sm:text-sm" />
                  </label>
                  <button type="submit" className="min-h-11 rounded-lg border px-4 text-sm font-medium hover:bg-muted">
                    Search
                  </button>
                </form>
                {routes.length === 0 && <p className="text-sm text-muted-foreground">No active routes in {session.name} yet.</p>}
                {q.length >= 2 && found.length === 0 && <p className="text-sm text-muted-foreground">No student found.</p>}
                <ul className="grid gap-3">
                  {found.map((s) => {
                    const live = histories.get(s.studentId)?.find((a) => a.id === s.liveAllocationId);
                    return (
                      <li key={s.studentId} className="grid gap-2 rounded-lg border p-3 text-sm">
                        <span className="flex flex-wrap items-center justify-between gap-2">
                          <Link href={`/erp/students/${encodeURIComponent(s.studentId)}`} className="inline-flex min-h-11 items-center font-medium underline">
                            {s.fullName} ({s.studentCode}, {s.className} {s.sectionCode})
                          </Link>
                          {s.status !== "ACTIVE" && <Badge variant="outline">{s.status.toLowerCase()}</Badge>}
                        </span>
                        {live ? (
                          <>
                            <p>
                              Route {live.route.code} — {live.route.name}, stop {live.stop.name}, {MODE[live.mode]}, since {day(live.startOn)}.
                            </p>
                            <details className="rounded-lg border p-3">
                              <summary className="flex min-h-11 cursor-pointer items-center font-medium pointer-fine:min-h-9">Change route, stop or mode</summary>
                              <div className="mt-3">
                                <ChangeAllocationForm allocation={{ id: live.id, version: live.version, routeId: live.route.id, stopId: live.stop.id, mode: live.mode }} routes={routes} today={exp.today} />
                              </div>
                            </details>
                            <details className="rounded-lg border p-3">
                              <summary className="flex min-h-11 cursor-pointer items-center font-medium pointer-fine:min-h-9">End transport</summary>
                              <div className="mt-3">
                                <EndAllocationForm allocation={{ id: live.id, version: live.version }} today={exp.today} />
                              </div>
                            </details>
                          </>
                        ) : s.status === "ACTIVE" && routes.length > 0 ? (
                          <details className="rounded-lg border p-3">
                            <summary className="flex min-h-11 cursor-pointer items-center font-medium pointer-fine:min-h-9">Allocate transport</summary>
                            <div className="mt-3">
                              <AllocateForm studentId={s.studentId} sessionId={session.id} routes={routes} today={exp.today} q={q} />
                            </div>
                          </details>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              </CardContent>
            </Card>
          ) : (
            <p className="text-sm text-muted-foreground">See each route&apos;s manifest for the students on it.</p>
          )}
        </>
      )}
    </div>
  );
}
