import { requireAuth } from "@/lib/auth/context";
import { formatIndianMoney } from "@/lib/money";
import { canEditTransportSettings } from "@/modules/settings/settings.service";
import { listFareSlabs } from "@/modules/transport/fare-slabs.service";
import { transportSessions } from "@/modules/transport/routes.service";
import { canManageTransport, canReadTransport } from "@/modules/transport/transport.policy";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { setFareSlabActiveAction } from "../actions-m4";
import { ActionButton, FareSlabForm } from "../m4-forms";
import { pickSession, SessionPicker, TransportTabs } from "../transport-tabs";

export const metadata = { title: "Transport fares" };

/** Phase 7A-M4 (O3, O5) — fare slabs of a session: amount per installment, optional one-way amount. */
export default async function FareSlabsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireAuth();
  if (!canReadTransport(ctx)) return <NotPermitted />;
  const sessions = await transportSessions(ctx);
  const session = pickSession(sessions, (await searchParams).session);
  const slabs = session ? await listFareSlabs(ctx, session.id) : [];
  const manage = canManageTransport(ctx) && session !== undefined && session.status !== "CLOSED";
  return (
    <div className="mx-auto grid max-w-4xl gap-4">
      <PageHeader title="Transport fares" description="Fare slabs (zones). Each stop belongs to one slab; the amount is charged on every installment the student travels." />
      <TransportTabs current="slabs" manage={canEditTransportSettings(ctx)} rollover={canManageTransport(ctx)} />
      <SessionPicker sessions={sessions} current={session?.id ?? ""} action="/erp/transport/slabs" />
      {!session ? (
        <Alert>
          <AlertDescription>No academic session exists yet.</AlertDescription>
        </Alert>
      ) : (
        <>
          {manage && (
            <Card>
              <CardHeader>
                <CardTitle>
                  <h2>Add a slab</h2>
                </CardTitle>
                <CardDescription>For {session.name}. The school decides the amounts.</CardDescription>
              </CardHeader>
              <CardContent>
                <FareSlabForm sessionId={session.id} />
              </CardContent>
            </Card>
          )}
          {slabs.length === 0 ? (
            <p className="text-sm text-muted-foreground">No fare slabs in {session.name} yet.</p>
          ) : (
            <ul className="grid gap-3">
              {slabs.map((s) => (
                <li key={s.id} className="grid gap-3 rounded-xl border p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium">{s.name}</span>
                    <span className="flex flex-wrap gap-2">
                      {!s.isActive && <Badge variant="outline">Inactive</Badge>}
                      <Badge variant="secondary">{s.activeStops} active stop{s.activeStops === 1 ? "" : "s"}</Badge>
                    </span>
                  </div>
                  <p className="text-sm">
                    {formatIndianMoney(s.amount)} per installment{s.oneWayAmount !== null ? ` · one way ${formatIndianMoney(s.oneWayAmount)}` : ""}
                  </p>
                  {manage && (
                    <details className="rounded-lg border p-3">
                      <summary className="flex min-h-11 cursor-pointer items-center font-medium pointer-fine:min-h-9">Edit {s.name}</summary>
                      <div className="mt-3 grid gap-3">
                        <FareSlabForm slab={s} />
                        <ActionButton action={setFareSlabActiveAction} fields={{ id: s.id, version: s.version, isActive: String(!s.isActive) }} label={s.isActive ? "Deactivate slab" : "Activate slab"} />
                      </div>
                    </details>
                  )}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
