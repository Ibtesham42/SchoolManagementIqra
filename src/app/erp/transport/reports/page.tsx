import Link from "next/link";
import { requireAuth } from "@/lib/auth/context";
import { formatDateOnly } from "@/lib/format";
import { isExportCode, TRANSPORT_REPORT_EXPORT_MESSAGES } from "@/lib/http/export-errors";
import { RateLimitedError } from "@/lib/errors";
import { formatIndianMoney } from "@/lib/money";
import { enforce, RULES } from "@/lib/rate-limit";
import { hasPermission } from "@/lib/rbac/authorize";
import { canEditTransportSettings } from "@/modules/settings/settings.service";
import { listLeaverAllocations } from "@/modules/transport/allocations.service";
import { transportSessions } from "@/modules/transport/routes.service";
import { canReconcileTransport, transportReconciliation, transportUtilization } from "@/modules/transport/transport-reports.service";
import { canAssignTransport, canManageTransport, canReadTransport } from "@/modules/transport/transport.policy";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { CsvButton, EndLeaversForm, ResyncChargesButton } from "../m5-forms";
import { pickSession, SessionPicker, TransportTabs } from "../transport-tabs";

export const metadata = { title: "Transport reports" };

const day = (d: string) => formatDateOnly(new Date(`${d}T00:00:00.000Z`));

/**
 * Phase 7A-M5 — seat utilization per route and stop, students who left but still have transport, and the transport
 * charge reconciliation (fee amounts: transport.manage or fee.report). Each section downloads as CSV (export.run).
 */
export default async function TransportReportsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireAuth();
  if (!canReadTransport(ctx)) return <NotPermitted />;
  const sp = await searchParams;
  const sessions = await transportSessions(ctx);
  const session = pickSession(sessions, sp.session);
  const exportCode = typeof sp.export === "string" && isExportCode(sp.export) ? sp.export : null;
  const reconcile = canReconcileTransport(ctx);
  // The reconciliation re-plans every student's charges (bounded, but not free): run it only when asked.
  const check = reconcile && sp.check === "1";
  const csv = hasPermission(ctx, "export.run");
  // KI-117 (a): each check dry-runs the charge sync for up to 2,000 students — per-user rate limit, like the fee check.
  let limited = false;
  if (check && session) {
    try {
      await enforce(RULES.transportReconciliation, ctx.userId);
    } catch (e) {
      if (!(e instanceof RateLimitedError)) throw e;
      limited = true;
    }
  }
  const [u, leavers, rec] = session
    ? await Promise.all([transportUtilization(ctx, session.id), listLeaverAllocations(ctx, session.id), check && !limited ? transportReconciliation(ctx, session.id) : Promise.resolve(null)])
    : [null, [], null];
  const assign = canAssignTransport(ctx) && session !== undefined && session.status !== "CLOSED";
  return (
    <div className="mx-auto grid max-w-5xl gap-4">
      <PageHeader title="Transport reports" description="How full each route is, students who left but still have transport, and whether transport fees match the allocations." />
      <TransportTabs current="reports" manage={canEditTransportSettings(ctx)} rollover={canManageTransport(ctx)} />
      <SessionPicker sessions={sessions} current={session?.id ?? ""} action="/erp/transport/reports" />
      {exportCode && (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{TRANSPORT_REPORT_EXPORT_MESSAGES[exportCode]}</AlertDescription>
        </Alert>
      )}
      {!session || !u ? (
        <Alert>
          <AlertDescription>No academic session exists yet.</AlertDescription>
        </Alert>
      ) : (
        <>
          <Card>
            <CardHeader>
              <CardTitle>
                <h2>Seat utilization — {session.name}</h2>
              </CardTitle>
              <CardDescription>
                Seats are counted per direction for students still enrolled: pick-up and drop takes one of each. {u.totals.pickup} pick-up and {u.totals.drop} drop seats taken of {u.totals.seats} per direction.
              </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3">
              {u.rows.length === 0 ? (
                <p className="text-sm text-muted-foreground">No routes in this session.</p>
              ) : (
                <ul className="grid gap-3">
                  {u.rows.map((r) => (
                    <li key={r.id} className="grid gap-2 rounded-lg border p-3 text-sm">
                      <div className="flex flex-wrap items-center gap-2">
                        <Link href={`/erp/transport/routes/${r.id}`} className="inline-flex min-h-11 items-center font-medium underline pointer-fine:min-h-0">
                          {r.code} · {r.name}
                        </Link>
                        {!r.isActive && <Badge variant="secondary">Inactive</Badge>}
                        {r.utilization !== null && r.utilization >= 100 && <Badge variant="destructive">Full</Badge>}
                      </div>
                      <p className="text-muted-foreground">{r.vehicle ?? "No vehicle — no seats"}</p>
                      {r.limit > 0 && (
                        <dl className="grid grid-cols-3 gap-2">
                          <div>
                            <dt className="text-muted-foreground">Pick-up</dt>
                            <dd>
                              {r.pickup} / {r.limit}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-muted-foreground">Drop</dt>
                            <dd>
                              {r.drop} / {r.limit}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-muted-foreground">Utilization</dt>
                            <dd>{r.utilization}%</dd>
                          </div>
                        </dl>
                      )}
                      {r.stops.length > 0 && (
                        <details>
                          <summary className="inline-flex min-h-11 cursor-pointer items-center pointer-fine:min-h-0">Students per stop</summary>
                          <ul className="mt-2 grid gap-1">
                            {r.stops.map((s) => (
                              <li key={s.id}>
                                {s.sequence}. {s.name}
                                {!s.isActive && " (inactive)"} — {s.riders} student{s.riders === 1 ? "" : "s"} ({s.pickup} pick-up, {s.drop} drop)
                              </li>
                            ))}
                          </ul>
                        </details>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {csv && (
                <div className="flex flex-wrap gap-2">
                  <CsvButton report="utilization" sessionId={session.id} label="Download seat utilization (CSV)" />
                  <CsvButton report="stops" sessionId={session.id} label="Download students per stop (CSV)" />
                  <CsvButton report="documents" sessionId={session.id} label="Download expiring documents (CSV)" />
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>
                <h2>Students who left but still have transport</h2>
              </CardTitle>
              <CardDescription>They no longer hold a seat. Ending their transport stops further transport charges; issued invoices don&apos;t change.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3">
              {leavers.length === 0 ? (
                <p className="text-sm text-muted-foreground">None.</p>
              ) : (
                <>
                  <ul className="grid gap-2">
                    {leavers.map((l) => (
                      <li key={l.id} className="rounded-lg border p-3 text-sm">
                        <span className="font-medium">
                          {l.fullName} ({l.studentCode})
                        </span>{" "}
                        · route {l.routeCode} · {l.leftOn ? `left ${day(l.leftOn)}` : "left"}
                      </li>
                    ))}
                  </ul>
                  {assign && <EndLeaversForm sessionId={session.id} leavers={leavers.slice(0, 200).map((l) => ({ id: l.id, version: l.version }))} />}
                </>
              )}
              {csv && leavers.length > 0 && (
                <div>
                  <CsvButton report="leavers" sessionId={session.id} label="Download leavers (CSV)" />
                </div>
              )}
            </CardContent>
          </Card>

          {limited && (
            <Alert variant="destructive" role="alert">
              <AlertDescription>Too many checks in a short time. Please wait a few minutes and check again.</AlertDescription>
            </Alert>
          )}
          {reconcile && !rec && (
            <Card>
              <CardHeader>
                <CardTitle>
                  <h2>Transport fees vs allocations</h2>
                </CardTitle>
                <CardDescription>Checks that every student&apos;s transport charges on installments not invoiced yet match their allocations and the current fares.</CardDescription>
              </CardHeader>
              <CardContent>
                <form method="get" action="/erp/transport/reports">
                  <input type="hidden" name="session" value={session.id} />
                  <input type="hidden" name="check" value="1" />
                  <button type="submit" className="min-h-11 rounded-lg border px-4 text-sm font-medium hover:bg-muted sm:pointer-fine:min-h-9">
                    Check now
                  </button>
                </form>
              </CardContent>
            </Card>
          )}
          {rec && (
            <Card>
              <CardHeader>
                <CardTitle>
                  <h2>Transport fees vs allocations</h2>
                </CardTitle>
                <CardDescription>
                  Every installment not invoiced yet should carry exactly one transport charge at the current fare for each student with transport, and no other. Issued invoices are never changed.
                </CardDescription>
              </CardHeader>
              <CardContent className="grid gap-3">
                {!rec.applicable ? (
                  <p className="text-sm text-muted-foreground">{rec.sessionName} is closed; its transport charges are final.</p>
                ) : rec.rows.length === 0 ? (
                  <p className="text-sm">
                    All {rec.checked} student{rec.checked === 1 ? "" : "s"} match.
                  </p>
                ) : (
                  <>
                    <p className="text-sm" role="status">
                      {rec.rows.length} of {rec.checked} students don&apos;t match: {formatIndianMoney(rec.totalMissing)} not charged, {formatIndianMoney(rec.totalExtra)} charged without transport.
                    </p>
                    <ul className="grid gap-2">
                      {rec.rows.map((r) => (
                        <li key={r.studentId} className="grid gap-2 rounded-lg border p-3 text-sm sm:grid-cols-[1fr_auto] sm:items-center">
                          <span>
                            <span className="font-medium">
                              {r.fullName} ({r.studentCode})
                            </span>
                            {r.missing > 0 && ` · ${r.missing} missing (${formatIndianMoney(r.amountMissing)})`}
                            {r.extra > 0 && ` · ${r.extra} extra (${formatIndianMoney(r.amountExtra)})`}
                          </span>
                          {assign && <ResyncChargesButton studentId={r.studentId} sessionId={session.id} name={r.fullName} />}
                        </li>
                      ))}
                    </ul>
                  </>
                )}
                {rec.applicable && rec.truncated && (
                  <Alert role="alert">
                    <AlertDescription>Only the first 2,000 students were checked.</AlertDescription>
                  </Alert>
                )}
                {csv && rec.applicable && (
                  <div>
                    <CsvButton report="reconciliation" sessionId={session.id} label="Download reconciliation (CSV)" />
                  </div>
                )}
              </CardContent>
            </Card>
          )}
        </>
      )}
    </div>
  );
}
