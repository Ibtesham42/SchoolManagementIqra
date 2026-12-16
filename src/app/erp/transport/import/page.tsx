import { requireAuth } from "@/lib/auth/context";
import { TRANSPORT_TEMPLATE_MESSAGES } from "@/lib/http/export-errors";
import { canEditTransportSettings } from "@/modules/settings/settings.service";
import { canImportTransport, transportImportSessions } from "@/modules/transport/transport-import.service";
import { Button } from "@/components/ui/button";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { TransportTabs } from "../transport-tabs";
import { TransportImportForm } from "./import-form";

export const metadata = { title: "Import transport allocations" };

/** Phase 7F-M3 (O31) — go-live transport allocations from a file. Routes, stops and vehicles come first. */
export default async function TransportImportPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireAuth();
  if (!canImportTransport(ctx)) return <NotPermitted />;
  const sessions = await transportImportSessions(ctx);
  const code = (await searchParams).template;
  const templateError = typeof code === "string" && code in TRANSPORT_TEMPLATE_MESSAGES ? TRANSPORT_TEMPLATE_MESSAGES[code as keyof typeof TRANSPORT_TEMPLATE_MESSAGES] : null;
  return (
    <div className="mx-auto grid max-w-3xl gap-4">
      <PageHeader title="Import transport allocations" description="Give many students their route and stop at once, for example when the ERP goes live." />
      <TransportTabs current="allocations" manage={canEditTransportSettings(ctx)} rollover />
      {templateError && (
        <p role="alert" className="text-sm text-destructive">
          {templateError}
        </p>
      )}
      <section className="grid gap-3 rounded-xl border p-4 text-sm">
        <p className="text-muted-foreground">
          One row per student: Student ID, Route Code, Stop (its name on the route), Mode (Both, Pick-up or Drop) and, if not from the start of the session, Start On. The same rules as allocating one student apply,
          including the seat limit — rows are counted in file order. Transport fees follow on invoices not issued yet. Students who already have transport in the session are skipped, so running the file
          again never allocates anyone twice. Large files are saved in batches of 25 students; if one batch stops, the earlier batches stay and you can simply run the file again.
        </p>
        <div className="flex flex-col gap-2 sm:flex-row">
          {(["xlsx", "csv"] as const).map((format) => (
            <form key={format} method="post" action="/api/v1/transport/import/template">
              <input type="hidden" name="format" value={format} />
              <Button type="submit" variant="outline" className="min-h-11 w-full sm:w-fit">
                Template ({format.toUpperCase()})
              </Button>
            </form>
          ))}
        </div>
        {sessions.length === 0 ? <p>No open academic session to allocate in.</p> : <TransportImportForm sessions={sessions} />}
      </section>
    </div>
  );
}
