import { notFound } from "next/navigation";
import { requireAuth } from "@/lib/auth/context";
import { NotFoundError } from "@/lib/errors";
import { routeManifest } from "@/modules/transport/allocations.service";
import { canReadTransport } from "@/modules/transport/transport.policy";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PrintButton } from "./print-button";

export const metadata = { title: "Route manifest" };

const MODE = { BOTH: "Both", PICKUP: "Pick-up", DROP: "Drop" } as const;

/**
 * Phase 7A-M4 — route manifest, a print view (plan §2.6: domain read only, no CSV). Name, class / section, stop and
 * mode; the primary guardian's phone only for transport staff / guardian-contact readers (no DOB, no address).
 */
export default async function ManifestPage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireAuth();
  if (!canReadTransport(ctx)) return <NotPermitted />;
  const { id } = await params;
  let m: Awaited<ReturnType<typeof routeManifest>>;
  try {
    m = await routeManifest(ctx, id);
  } catch (e) {
    if (e instanceof NotFoundError) notFound();
    throw e;
  }
  return (
    <div className="mx-auto grid max-w-4xl gap-4 print:max-w-none">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">
            Route {m.route.code} — {m.route.name}
          </h1>
          <p className="text-sm text-muted-foreground">
            {m.route.sessionName} · {m.route.vehicle ? `${m.route.vehicle.label} (${m.route.vehicle.registrationNo})` : "No vehicle"} · Driver: {m.route.driverName ?? "—"} · Attendant: {m.route.attendantName ?? "—"} · {m.total} student{m.total === 1 ? "" : "s"}
          </p>
        </div>
        <PrintButton />
      </div>
      {m.truncated && (
        <p role="alert" className="rounded-lg border border-destructive p-3 text-sm">
          This list shows the first {m.total} students only — the route has more. Split the route or print it by stop.
        </p>
      )}
      {m.stops.map((s) => (
        <section key={s.id} className="grid gap-2 break-inside-avoid">
          <h2 className="font-semibold">
            {s.sequence}. {s.name} <span className="text-sm font-normal text-muted-foreground">(pick-up {s.pickupTime ?? "—"}, drop {s.dropTime ?? "—"})</span>
          </h2>
          {s.riders.length === 0 ? (
            <p className="text-sm text-muted-foreground">No students.</p>
          ) : (
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="border-b text-left">
                  <th className="py-1 pr-2">Student</th>
                  <th className="py-1 pr-2">Class</th>
                  <th className="py-1 pr-2">Uses</th>
                  {m.showPhones && <th className="py-1 pr-2">Guardian phone</th>}
                </tr>
              </thead>
              <tbody>
                {s.riders.map((r) => (
                  <tr key={r.studentId} className="border-b">
                    <td className="py-1 pr-2">
                      {r.fullName} <span className="text-muted-foreground">({r.studentCode})</span>
                    </td>
                    <td className="py-1 pr-2">
                      {r.className} {r.sectionCode}
                    </td>
                    <td className="py-1 pr-2">{MODE[r.mode]}</td>
                    {m.showPhones && <td className="py-1 pr-2">{r.guardianPhone ?? "—"}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      ))}
    </div>
  );
}
