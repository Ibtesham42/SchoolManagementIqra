import Link from "next/link";
import { Plus } from "lucide-react";
import { requireAuth } from "@/lib/auth/context";
import { canEditTransportSettings } from "@/modules/settings/settings.service";
import { listRoutes, transportSessions } from "@/modules/transport/routes.service";
import { canManageTransport, canReadTransport } from "@/modules/transport/transport.policy";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { pickSession, SessionPicker, TransportTabs } from "../transport-tabs";

export const metadata = { title: "Transport routes" };

/** Phase 7A-M4 — routes of a session with vehicle and seats taken per direction (O6). */
export default async function RoutesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireAuth();
  if (!canReadTransport(ctx)) return <NotPermitted />;
  const sessions = await transportSessions(ctx);
  const session = pickSession(sessions, (await searchParams).session);
  const routes = session ? await listRoutes(ctx, session.id) : [];
  const manage = canManageTransport(ctx) && session !== undefined && session.status !== "CLOSED";
  const href = (id: string) => `/erp/transport/routes/${encodeURIComponent(id)}`;
  const seats = (r: (typeof routes)[number]) => (r.seats === 0 ? "No vehicle" : `Pick-up ${r.taken.PICKUP}/${r.seats} · Drop ${r.taken.DROP}/${r.seats}`);
  return (
    <div className="mx-auto grid max-w-5xl gap-4">
      <PageHeader
        title="Transport routes"
        description={session ? `${routes.length} route${routes.length === 1 ? "" : "s"} in ${session.name}.` : undefined}
        actions={
          manage ? (
            <Button asChild className="min-h-11">
              <Link href={`/erp/transport/routes/new?session=${encodeURIComponent(session!.id)}`}>
                <Plus aria-hidden="true" /> Add route
              </Link>
            </Button>
          ) : undefined
        }
      />
      <TransportTabs current="routes" manage={canEditTransportSettings(ctx)} rollover={canManageTransport(ctx)} />
      <SessionPicker sessions={sessions} current={session?.id ?? ""} action="/erp/transport/routes" />
      {!session ? (
        <Alert>
          <AlertDescription>No academic session exists yet.</AlertDescription>
        </Alert>
      ) : routes.length === 0 ? (
        <p className="text-sm text-muted-foreground">No routes in {session.name} yet.</p>
      ) : (
        <>
          <ul className="grid gap-2 md:hidden">
            {routes.map((r) => (
              <li key={r.id}>
                <Link href={href(r.id)} className="grid min-h-11 gap-1 rounded-xl border bg-background p-4 active:bg-muted">
                  <span className="flex items-center justify-between gap-2">
                    <span className="font-medium">
                      {r.code} — {r.name}
                    </span>
                    {!r.isActive && <Badge variant="outline">Inactive</Badge>}
                  </span>
                  <span className="text-sm text-muted-foreground">{r.vehicle ? `${r.vehicle.label} (${r.vehicle.registrationNo})` : "No vehicle"} · {r.stops} stops</span>
                  <span className="text-sm">{seats(r)}</span>
                </Link>
              </li>
            ))}
          </ul>
          <div className="hidden md:block">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Route</TableHead>
                  <TableHead>Vehicle</TableHead>
                  <TableHead>Stops</TableHead>
                  <TableHead>Seats taken</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {routes.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell>
                      <Link href={href(r.id)} className="font-medium hover:underline pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center">
                        {r.code} — {r.name}
                      </Link>
                      {!r.isActive && <span className="ml-2 text-sm text-muted-foreground">(inactive)</span>}
                    </TableCell>
                    <TableCell>{r.vehicle ? `${r.vehicle.label} (${r.vehicle.registrationNo})` : "—"}</TableCell>
                    <TableCell>{r.stops}</TableCell>
                    <TableCell>{seats(r)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </>
      )}
    </div>
  );
}
