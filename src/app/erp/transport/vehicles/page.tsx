import Link from "next/link";
import { Plus } from "lucide-react";
import { requireAuth } from "@/lib/auth/context";
import { canEditTransportSettings } from "@/modules/settings/settings.service";
import { canManageTransport, canReadTransport } from "@/modules/transport/transport.policy";
import { listVehicles } from "@/modules/transport/vehicles.service";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { OWNERSHIP_LABEL, VEHICLE_KIND_LABEL, VEHICLE_STATUS_LABEL } from "../labels";
import { TransportTabs } from "../transport-tabs";

export const metadata = { title: "Vehicles" };

/** Phase 7A-M2 — the fleet: cards below md, a table from md up. `?all=1` includes retired vehicles. */
export default async function VehiclesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireAuth();
  if (!canReadTransport(ctx)) return <NotPermitted />;
  const all = (await searchParams).all === "1";
  const vehicles = await listVehicles(ctx, { includeRetired: all });
  const manage = canManageTransport(ctx);
  const href = (id: string) => `/erp/transport/vehicles/${encodeURIComponent(id)}`;

  return (
    <div className="mx-auto grid max-w-5xl gap-4">
      <PageHeader
        title="Vehicles"
        description={`${vehicles.length} vehicle${vehicles.length === 1 ? "" : "s"}${all ? " (including retired)" : ""}.`}
        actions={
          manage ? (
            <Button asChild className="min-h-11">
              <Link href="/erp/transport/vehicles/new">
                <Plus aria-hidden="true" /> Add vehicle
              </Link>
            </Button>
          ) : undefined
        }
      />
      <TransportTabs current="vehicles" manage={canEditTransportSettings(ctx)} rollover={canManageTransport(ctx)} />
      <p className="text-sm">
        <Link href={all ? "/erp/transport/vehicles" : "/erp/transport/vehicles?all=1"} className="inline-flex min-h-11 items-center underline">
          {all ? "Hide retired vehicles" : "Show retired vehicles too"}
        </Link>
      </p>
      {vehicles.length === 0 ? (
        <p className="text-sm text-muted-foreground">No vehicles yet.{manage ? " Add the school's buses and vans first." : ""}</p>
      ) : (
        <>
          <ul className="grid gap-2 md:hidden">
            {vehicles.map((v) => (
              <li key={v.id}>
                <Link href={href(v.id)} className="grid min-h-11 gap-1 rounded-xl border bg-background p-4 active:bg-muted">
                  <span className="flex items-center justify-between gap-2">
                    <span className="font-medium">{v.label}</span>
                    <Badge variant={v.status === "ACTIVE" ? "default" : "secondary"}>{VEHICLE_STATUS_LABEL[v.status]}</Badge>
                  </span>
                  <span className="font-mono text-sm">{v.registrationNo}</span>
                  <span className="text-sm text-muted-foreground">
                    {VEHICLE_KIND_LABEL[v.kind]} · {v.seatingCapacity} seats · {OWNERSHIP_LABEL[v.ownership]}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
          <div className="hidden md:block">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Registration</TableHead>
                  <TableHead>Kind</TableHead>
                  <TableHead className="text-right">Seats</TableHead>
                  <TableHead>Ownership</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {vehicles.map((v) => (
                  <TableRow key={v.id}>
                    <TableCell>
                      <Link href={href(v.id)} className="font-medium hover:underline pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center">
                        {v.label}
                      </Link>
                    </TableCell>
                    <TableCell className="font-mono">{v.registrationNo}</TableCell>
                    <TableCell>{VEHICLE_KIND_LABEL[v.kind]}</TableCell>
                    <TableCell className="text-right">{v.seatingCapacity}</TableCell>
                    <TableCell>{v.ownership === "CONTRACTED" ? `Contracted (${v.contractorName})` : OWNERSHIP_LABEL[v.ownership]}</TableCell>
                    <TableCell>
                      <Badge variant={v.status === "ACTIVE" ? "default" : "secondary"}>{VEHICLE_STATUS_LABEL[v.status]}</Badge>
                    </TableCell>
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
