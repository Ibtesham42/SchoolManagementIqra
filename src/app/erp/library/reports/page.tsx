import Link from "next/link";
import { requireAuth } from "@/lib/auth/context";
import { isExportCode, LIBRARY_REPORT_EXPORT_MESSAGES } from "@/lib/http/export-errors";
import { hasPermission } from "@/lib/rbac/authorize";
import { libraryReportQuerySchema } from "@/modules/library/library.schemas";
import { LIBRARY_REPORTS, viewLibraryReport, type LibraryReportName } from "@/modules/library/library-reports.service";
import { canReadLibrary, canUseDesk } from "@/modules/library/library.policy";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { LibraryTabs } from "../library-tabs";

export const metadata = { title: "Library reports" };

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const DATED: ReadonlySet<LibraryReportName> = new Set(["issues", "fines"]);

/** Phase 7B-M5 — overdue, issue register, fines, accession register, stock verification sheet; CSV for export.run holders. */
export default async function LibraryReportsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireAuth();
  if (!canReadLibrary(ctx)) return <NotPermitted />;
  const sp = await searchParams;
  const desk = canUseDesk(ctx);
  const available = (Object.keys(LIBRARY_REPORTS) as LibraryReportName[]).filter((r) => desk || !LIBRARY_REPORTS[r].names);
  const parsed = libraryReportQuerySchema.safeParse({ report: one(sp.report) ?? available[0], from: one(sp.from) ?? "", to: one(sp.to) ?? "" });
  const q = parsed.success && available.includes(parsed.data.report) ? parsed.data : { report: available[0]!, from: null, to: null };
  const t = await viewLibraryReport(ctx, q);
  const csv = hasPermission(ctx, "export.run");
  const exportCode = isExportCode(one(sp.export)) ? one(sp.export) : null;
  return (
    <div className="mx-auto grid max-w-6xl gap-4">
      <PageHeader title="Library reports" description="View on screen (first 100 rows) or download the whole report as CSV." />
      <LibraryTabs current="reports" />
      {exportCode && (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{LIBRARY_REPORT_EXPORT_MESSAGES[exportCode as keyof typeof LIBRARY_REPORT_EXPORT_MESSAGES]}</AlertDescription>
        </Alert>
      )}
      <nav aria-label="Reports" className="flex flex-wrap gap-2">
        {available.map((r) => (
          <Link key={r} href={`?report=${r}`} aria-current={r === q.report ? "page" : undefined} className={`inline-flex min-h-11 items-center rounded-lg border px-3 text-sm ${r === q.report ? "bg-muted font-semibold" : ""}`}>
            {LIBRARY_REPORTS[r].title}
          </Link>
        ))}
      </nav>
      {DATED.has(q.report) && (
        <form method="get" className="grid gap-3 sm:grid-cols-[12rem_12rem_auto] sm:items-end">
          <input type="hidden" name="report" value={q.report} />
          <div className="grid gap-1.5">
            <Label htmlFor="rep-from">From</Label>
            <Input id="rep-from" type="date" name="from" defaultValue={q.from ?? ""} className="min-h-11" />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="rep-to">To</Label>
            <Input id="rep-to" type="date" name="to" defaultValue={q.to ?? ""} className="min-h-11" />
          </div>
          <Button type="submit" variant="outline" className="min-h-11">
            Show
          </Button>
        </form>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          {t.title}: {t.total} row{t.total === 1 ? "" : "s"}
          {t.cut ? " (first 100 shown)" : ""}.
        </p>
        {csv && t.total > 0 && (
          <form method="post" action={`/api/v1/library/reports/${q.report}/export`}>
            <input type="hidden" name="from" value={q.from ?? ""} />
            <input type="hidden" name="to" value={q.to ?? ""} />
            <button type="submit" className="inline-flex min-h-11 items-center rounded-lg border px-3 text-sm font-medium hover:bg-muted sm:pointer-fine:min-h-9">
              Download CSV
            </button>
          </form>
        )}
      </div>
      {t.rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing to show.</p>
      ) : (
        <>
          <ul className="grid gap-2 md:hidden">
            {t.rows.map((r, i) => (
              <li key={i} className="grid gap-0.5 rounded-xl border p-3 text-sm">
                {t.header.map((h, j) =>
                  r[j] === "" || r[j] === null ? null : (
                    <span key={h}>
                      <span className="text-muted-foreground">{h}: </span>
                      {r[j]}
                    </span>
                  ),
                )}
              </li>
            ))}
          </ul>
          <div className="hidden overflow-x-auto md:block">
            <Table>
              <TableHeader>
                <TableRow>
                  {t.header.map((h) => (
                    <TableHead key={h}>{h}</TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {t.rows.map((r, i) => (
                  <TableRow key={i}>
                    {r.map((c, j) => (
                      <TableCell key={j}>{c}</TableCell>
                    ))}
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
