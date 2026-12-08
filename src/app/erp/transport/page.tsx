import Link from "next/link";
import { requireAuth } from "@/lib/auth/context";
import { canEditTransportSettings } from "@/modules/settings/settings.service";
import { formatDateOnly } from "@/lib/format";
import { listLeaverAllocations } from "@/modules/transport/allocations.service";
import { transportSessions } from "@/modules/transport/routes.service";
import { getTransportDashboard } from "@/modules/transport/transport-dashboard.service";
import { canManageTransport, canReadTransport } from "@/modules/transport/transport.policy";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { daysText, DOC_TYPE_SHORT, EXPIRY_LABEL } from "./labels";
import { pickSession, TransportTabs } from "./transport-tabs";

export const metadata = { title: "Transport" };

/** Phase 7A-M2 — transport overview: fleet counts and the live "expiring" panels (O7: warn, don't block). */
export default async function TransportPage() {
  const ctx = await requireAuth();
  if (!canReadTransport(ctx)) return <NotPermitted />;
  const [d, sessions] = await Promise.all([getTransportDashboard(ctx), transportSessions(ctx)]);
  const current = pickSession(sessions, undefined);
  // 7A-M5: students who left but still have a LIVE allocation in the current session (they no longer hold a seat).
  const leavers = current ? (await listLeaverAllocations(ctx, current.id)).length : 0;
  const title = (t: string) => (t in DOC_TYPE_SHORT ? DOC_TYPE_SHORT[t as keyof typeof DOC_TYPE_SHORT] : t);

  return (
    <div className="mx-auto grid max-w-5xl gap-4">
      <PageHeader title="Transport" description="School vehicles, their documents and the transport crew." />
      <TransportTabs current="overview" manage={canEditTransportSettings(ctx)} rollover={canManageTransport(ctx)} />
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          { label: "Vehicles in service", value: d.vehicles.active, href: "/erp/transport/vehicles" },
          { label: "Out of service", value: d.vehicles.outOfService, href: "/erp/transport/vehicles" },
          { label: "Active crew", value: d.crewActive, href: "/erp/transport/crew" },
          { label: "Need attention", value: d.expiring.length + d.missing.length, href: "#attention" },
        ].map((s) => (
          <Link key={s.label} href={s.href} className="grid min-h-11 gap-1 rounded-lg border p-3 hover:bg-muted">
            <span className="text-2xl font-semibold">{s.value}</span>
            <span className="text-sm text-muted-foreground">{s.label}</span>
          </Link>
        ))}
      </div>
      {leavers > 0 && current && (
        <Alert role="status">
          <AlertDescription>
            {leavers} student{leavers === 1 ? "" : "s"} left {current.name} but still {leavers === 1 ? "has" : "have"} transport.{" "}
            <Link href={`/erp/transport/reports?session=${current.id}`} className="inline-flex min-h-11 items-center underline pointer-fine:min-h-0">
              End their transport
            </Link>
          </AlertDescription>
        </Alert>
      )}
      {d.ineligibleCrew.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>
              <h2>Crew no longer eligible</h2>
            </CardTitle>
            <CardDescription>These staff members left, were removed or became teaching staff. They can&apos;t be assigned to a route; deactivate them or replace them on their routes.</CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="grid gap-1 text-sm">
              {d.ineligibleCrew.map((c) => (
                <li key={c.id}>
                  <Link href={`/erp/transport/crew/${encodeURIComponent(c.id)}`} className="inline-flex min-h-11 items-center underline">
                    {c.name}
                  </Link>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      <Card id="attention">
        <CardHeader>
          <CardTitle>
            <h2>Expired or expiring soon</h2>
          </CardTitle>
          <CardDescription>
            Vehicle documents and driving licences expiring within {Math.max(...d.alertDays)} days (as of {d.today}). Renew them; routes are not stopped automatically.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {d.expiring.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nothing is expired or expiring soon.</p>
          ) : (
            <ul className="grid gap-2">
              {d.expiring.map((e) => (
                <li key={`${e.kind}:${e.id}`}>
                  <Link
                    href={e.kind === "LICENCE" ? `/erp/transport/crew/${encodeURIComponent(e.ownerId)}` : `/erp/transport/vehicles/${encodeURIComponent(e.ownerId)}#documents`}
                    className="flex min-h-11 flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 hover:bg-muted"
                  >
                    <span>
                      <span className="font-medium">{title(e.title)}</span> · {e.subject}
                    </span>
                    <span className="flex items-center gap-2 text-sm">
                      <Badge variant={e.state === "EXPIRED" ? "destructive" : "secondary"}>{EXPIRY_LABEL[e.state]}</Badge>
                      {formatDateOnly(new Date(`${e.expiresOn}T00:00:00.000Z`))} ({daysText(e.daysLeft)})
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      {d.mandatoryDocTypes.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>
              <h2>Missing required documents</h2>
            </CardTitle>
            <CardDescription>Vehicles in service without a current {d.mandatoryDocTypes.map(title).join(", ")}.</CardDescription>
          </CardHeader>
          <CardContent>
            {d.missing.length === 0 ? (
              <p className="text-sm text-muted-foreground">Every vehicle in service has its required documents.</p>
            ) : (
              <ul className="grid gap-2">
                {d.missing.map((m) => (
                  <li key={m.vehicleId}>
                    <Link href={`/erp/transport/vehicles/${encodeURIComponent(m.vehicleId)}#documents`} className="flex min-h-11 flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 hover:bg-muted">
                      <span className="font-medium">{m.vehicle}</span>
                      <span className="text-sm text-muted-foreground">Missing: {m.types.map(title).join(", ")}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
