import Link from "next/link";
import { Plus } from "lucide-react";
import { requireAuth } from "@/lib/auth/context";
import { canEditTransportSettings } from "@/modules/settings/settings.service";
import { formatDateOnly } from "@/lib/format";
import { listCrew } from "@/modules/transport/crew.service";
import { transportExpiryContext } from "@/modules/transport/transport-dashboard.service";
import { expiryState } from "@/modules/transport/transport-rules";
import { canManageTransport, canReadTransport } from "@/modules/transport/transport.policy";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { CREW_ROLE_LABEL, EXPIRY_LABEL } from "../labels";
import { TransportTabs } from "../transport-tabs";

export const metadata = { title: "Transport crew" };

/** Phase 7A-M2 — drivers, conductors and attendants (O8). Licence numbers are masked except for transport managers. */
export default async function CrewPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireAuth();
  if (!canReadTransport(ctx)) return <NotPermitted />;
  const all = (await searchParams).all === "1";
  const [crew, exp] = await Promise.all([listCrew(ctx, { includeInactive: all }), transportExpiryContext(ctx)]);
  const manage = canManageTransport(ctx);
  const href = (id: string) => `/erp/transport/crew/${encodeURIComponent(id)}`;
  const licence = (c: (typeof crew)[number]) => {
    if (!c.licenceExpiresOn) return null;
    const e = expiryState(c.licenceExpiresOn.toISOString().slice(0, 10), exp.today, exp.alertDays);
    return { state: e.state, until: formatDateOnly(c.licenceExpiresOn) };
  };

  return (
    <div className="mx-auto grid max-w-5xl gap-4">
      <PageHeader
        title="Transport crew"
        description={`${crew.length} ${all ? "people (including inactive)" : "active"}.`}
        actions={
          manage ? (
            <Button asChild className="min-h-11">
              <Link href="/erp/transport/crew/new">
                <Plus aria-hidden="true" /> Add crew member
              </Link>
            </Button>
          ) : undefined
        }
      />
      <TransportTabs current="crew" manage={canEditTransportSettings(ctx)} rollover={canManageTransport(ctx)} />
      <p className="text-sm">
        <Link href={all ? "/erp/transport/crew" : "/erp/transport/crew?all=1"} className="inline-flex min-h-11 items-center underline">
          {all ? "Hide inactive" : "Show inactive too"}
        </Link>
      </p>
      {crew.length === 0 ? (
        <p className="text-sm text-muted-foreground">No crew yet.</p>
      ) : (
        <>
          <ul className="grid gap-2 md:hidden">
            {crew.map((c) => {
              const l = licence(c);
              return (
                <li key={c.id}>
                  <Link href={href(c.id)} className="grid min-h-11 gap-1 rounded-xl border bg-background p-4 active:bg-muted">
                    <span className="flex items-center justify-between gap-2">
                      <span className="font-medium">{c.name}</span>
                      <span className="flex flex-wrap gap-1">
                        <Badge variant="outline">{CREW_ROLE_LABEL[c.role]}</Badge>
                        {c.staffIneligible && <Badge variant="destructive">Not eligible: left or teaching</Badge>}
                      </span>
                    </span>
                    <span className="text-sm text-muted-foreground">
                      {c.kind === "EMPLOYEE" ? `Staff ${c.employeeCode}` : c.agency ? `Agency: ${c.agency}` : "External"}
                      {c.isActive ? "" : " · inactive"}
                    </span>
                    {l && (
                      <span className="flex items-center gap-2 text-sm">
                        Licence {c.licence} · until {l.until}
                        {l.state !== "VALID" && <Badge variant={l.state === "EXPIRED" ? "destructive" : "secondary"}>{EXPIRY_LABEL[l.state]}</Badge>}
                      </span>
                    )}
                  </Link>
                </li>
              );
            })}
          </ul>
          <div className="hidden md:block">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Role</TableHead>
                  <TableHead>From</TableHead>
                  <TableHead>Phone</TableHead>
                  <TableHead>Licence</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {crew.map((c) => {
                  const l = licence(c);
                  return (
                    <TableRow key={c.id}>
                      <TableCell>
                        <Link href={href(c.id)} className="font-medium hover:underline pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center">
                          {c.name}
                        </Link>
                        {!c.isActive && <span className="ml-2 text-sm text-muted-foreground">(inactive)</span>}
                        {c.staffIneligible && (
                          <Badge variant="destructive" className="ml-2">
                            Not eligible: left or teaching
                          </Badge>
                        )}
                      </TableCell>
                      <TableCell>{CREW_ROLE_LABEL[c.role]}</TableCell>
                      <TableCell>{c.kind === "EMPLOYEE" ? `Staff ${c.employeeCode}` : (c.agency ?? "External")}</TableCell>
                      <TableCell>{c.phone ?? "—"}</TableCell>
                      <TableCell>
                        {l ? (
                          <span className="flex flex-wrap items-center gap-2">
                            <span className="font-mono">{c.licence}</span> until {l.until}
                            {l.state !== "VALID" && <Badge variant={l.state === "EXPIRED" ? "destructive" : "secondary"}>{EXPIRY_LABEL[l.state]}</Badge>}
                          </span>
                        ) : (
                          "—"
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        </>
      )}
    </div>
  );
}
