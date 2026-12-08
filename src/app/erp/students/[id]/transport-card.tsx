import Link from "next/link";
import { formatDateOnly } from "@/lib/format";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

const MODE = { BOTH: "Pick-up and drop", PICKUP: "Pick-up only", DROP: "Drop only" } as const;
const day = (d: string) => formatDateOnly(new Date(`${d}T00:00:00.000Z`));

export interface StudentTransportRow {
  id: string;
  academicSessionId: string;
  sessionName: string;
  mode: keyof typeof MODE;
  startOn: string;
  endOn: string | null;
  status: "LIVE" | "ENDED";
  endedReason: string | null;
  route: { id: string; code: string; name: string };
  stop: { name: string; pickupTime: string | null; dropTime: string | null };
}

/** Phase 7A-M4 — the student's transport (current and past allocations). Changes happen on the transport pages. */
export function StudentTransportCard({ allocations, canAssign }: { allocations: StudentTransportRow[]; canAssign: boolean }) {
  return (
    <Card id="transport">
      <CardHeader>
        <CardTitle>
          <h2>Transport</h2>
        </CardTitle>
        <CardDescription>School bus route and stop. Transport fees are added to invoices that are not issued yet.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3 text-sm">
        {allocations.length === 0 ? <p className="text-muted-foreground">No school transport.</p> : null}
        <ul className="grid gap-2">
          {allocations.map((a) => (
            <li key={a.id} className="grid gap-1 rounded-lg border p-3">
              <span className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium">
                  Route {a.route.code} — {a.route.name}
                </span>
                <Badge variant={a.status === "LIVE" ? "default" : "outline"}>{a.status === "LIVE" ? "Current" : "Ended"}</Badge>
              </span>
              <span>
                Stop {a.stop.name} · {MODE[a.mode]} · pick-up {a.stop.pickupTime ?? "—"}, drop {a.stop.dropTime ?? "—"}
              </span>
              <span className="text-muted-foreground">
                {a.sessionName}: from {day(a.startOn)}
                {a.endOn ? ` to ${day(a.endOn)}` : ""}
                {a.endedReason ? ` (${a.endedReason})` : ""}
              </span>
            </li>
          ))}
        </ul>
        {canAssign && (
          <Link href="/erp/transport/allocations" className="inline-flex min-h-11 items-center underline">
            Allocate or change transport
          </Link>
        )}
      </CardContent>
    </Card>
  );
}
