import Link from "next/link";
import { ArrowDown, ArrowUp, Printer } from "lucide-react";
import { requireAuth } from "@/lib/auth/context";
import { formatIndianMoney } from "@/lib/money";
import { NotFoundError } from "@/lib/errors";
import { listFareSlabs } from "@/modules/transport/fare-slabs.service";
import { getRoute, routeFormOptions } from "@/modules/transport/routes.service";
import { canManageTransport, canReadTransport } from "@/modules/transport/transport.policy";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { notFound } from "next/navigation";
import { reorderStopsAction, setRouteActiveAction, setStopActiveAction } from "../../actions-m4";
import { ActionButton, RouteForm, StopForm } from "../../m4-forms";

export const metadata = { title: "Route" };

/** Phase 7A-M4 — one route: vehicle, crew, seats per direction (O6), stops in order (reorder, fare slab per stop). */
export default async function RoutePage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireAuth();
  if (!canReadTransport(ctx)) return <NotPermitted />;
  const { id } = await params;
  let r: Awaited<ReturnType<typeof getRoute>>;
  try {
    r = await getRoute(ctx, id);
  } catch (e) {
    if (e instanceof NotFoundError) notFound();
    throw e;
  }
  const manage = canManageTransport(ctx) && r.academicSession.status !== "CLOSED";
  const [options, slabs] = manage ? await Promise.all([routeFormOptions(ctx), listFareSlabs(ctx, r.academicSessionId)]) : [null, []];
  const activeSlabs = slabs.filter((s) => s.isActive).map((s) => ({ id: s.id, name: s.name, amount: formatIndianMoney(s.amount) }));
  const order = r.stops.map((s) => s.id);
  const moved = (i: number, d: -1 | 1) => {
    const next = [...order];
    [next[i], next[i + d]] = [next[i + d], next[i]];
    return next;
  };
  return (
    <div className="mx-auto grid max-w-4xl gap-4">
      <PageHeader
        title={`${r.code} — ${r.name}`}
        description={`${r.academicSession.name}${r.isActive ? "" : " · inactive"}`}
        actions={
          <Button asChild variant="outline" className="min-h-11">
            <Link href={`/erp/transport/routes/${encodeURIComponent(r.id)}/manifest`}>
              <Printer aria-hidden="true" /> Manifest
            </Link>
          </Button>
        }
      />
      <p className="text-sm">
        <Link href={`/erp/transport/routes?session=${encodeURIComponent(r.academicSessionId)}`} className="inline-flex min-h-11 items-center underline">
          All routes
        </Link>
      </p>
      <Card>
        <CardHeader>
          <CardTitle>
            <h2>Vehicle, crew and seats</h2>
          </CardTitle>
        </CardHeader>
        <CardContent className="grid gap-2 text-sm">
          <p>Vehicle: {r.vehicle ? `${r.vehicle.label} (${r.vehicle.registrationNo}, ${r.vehicle.seatingCapacity} seats)` : "not assigned — the route has no seats"}</p>
          <p>Seat limit: {r.seats}{r.seatCap ? " (route limit)" : ""}</p>
          <p>
            Taken: pick-up {r.taken.PICKUP} of {r.seats} · drop {r.taken.DROP} of {r.seats}
          </p>
          <p>Driver: {r.driverName ?? "not assigned"}</p>
          <p>Conductor / attendant: {r.attendantName ?? "not assigned"}</p>
          {manage && options && (
            <details className="mt-2 rounded-lg border p-3">
              <summary className="flex min-h-11 cursor-pointer items-center font-medium pointer-fine:min-h-9">Edit route</summary>
              <div className="mt-3 grid gap-3">
                <RouteForm route={{ id: r.id, version: r.version, code: r.code, name: r.name, vehicleId: r.vehicleId, driverCrewId: r.driverCrewId, attendantCrewId: r.attendantCrewId, seatCap: r.seatCap }} options={options} />
                <ActionButton action={setRouteActiveAction} fields={{ id: r.id, version: r.version, isActive: String(!r.isActive) }} label={r.isActive ? "Deactivate route" : "Activate route"} />
              </div>
            </details>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>
            <h2>Stops</h2>
          </CardTitle>
          <CardDescription>In travel order. Each stop&apos;s fare slab decides the transport fee.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3">
          {r.stops.length === 0 ? (
            <p className="text-sm text-muted-foreground">No stops yet.</p>
          ) : (
            <ol className="grid gap-2">
              {r.stops.map((s, i) => (
                <li key={s.id} className="grid gap-2 rounded-lg border p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium">
                      {i + 1}. {s.name}
                    </span>
                    <span className="flex flex-wrap items-center gap-2 text-sm">
                      {!s.isActive && <Badge variant="outline">Inactive</Badge>}
                      <Badge variant="secondary">
                        {s.fareSlabName}: {formatIndianMoney(s.amount)}
                      </Badge>
                    </span>
                  </div>
                  <p className="text-sm text-muted-foreground">
                    Pick-up {s.pickupTime ?? "—"} · Drop {s.dropTime ?? "—"}
                  </p>
                  {manage && (
                    <div className="flex flex-wrap gap-2">
                      {i > 0 && <ActionButton action={reorderStopsAction} fields={{ routeId: r.id, version: r.version }} lists={{ stopIds: moved(i, -1) }} label={<ArrowUp aria-hidden="true" />} ariaLabel={`Move ${s.name} up`} />}
                      {i < r.stops.length - 1 && <ActionButton action={reorderStopsAction} fields={{ routeId: r.id, version: r.version }} lists={{ stopIds: moved(i, 1) }} label={<ArrowDown aria-hidden="true" />} ariaLabel={`Move ${s.name} down`} />}
                      <ActionButton action={setStopActiveAction} fields={{ id: s.id, version: s.version, isActive: String(!s.isActive) }} label={s.isActive ? "Deactivate" : "Activate"} />
                    </div>
                  )}
                  {manage && activeSlabs.length > 0 && (
                    <details className="rounded-lg border p-3">
                      <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium pointer-fine:min-h-9">Edit {s.name}</summary>
                      <div className="mt-3">
                        <StopForm stop={{ id: s.id, version: s.version, name: s.name, pickupTime: s.pickupTime, dropTime: s.dropTime, fareSlabId: s.fareSlabId }} slabs={activeSlabs} />
                      </div>
                    </details>
                  )}
                </li>
              ))}
            </ol>
          )}
          {manage &&
            (activeSlabs.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Add a fare slab for this session first:{" "}
                <Link href={`/erp/transport/slabs?session=${encodeURIComponent(r.academicSessionId)}`} className="inline-flex min-h-11 items-center underline">
                  Transport fares
                </Link>
              </p>
            ) : (
              <details className="rounded-lg border p-3">
                <summary className="flex min-h-11 cursor-pointer items-center font-medium pointer-fine:min-h-9">Add a stop</summary>
                <div className="mt-3">
                  <StopForm routeId={r.id} slabs={activeSlabs} />
                </div>
              </details>
            ))}
        </CardContent>
      </Card>
    </div>
  );
}
