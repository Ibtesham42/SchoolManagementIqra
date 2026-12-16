import Link from "next/link";
import { requireAuth } from "@/lib/auth/context";
import { listFines } from "@/modules/library/fines.service";
import { fineFilterSchema } from "@/modules/library/library.schemas";
import { canIssueLibrary, canManageLibrary, canUseDesk } from "@/modules/library/library.policy";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { FineActions } from "../desk-forms";
import { LibraryTabs } from "../library-tabs";

export const metadata = { title: "Library fines" };

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const KIND = { OVERDUE: "Late return", LOST: "Lost book", DAMAGED: "Damaged book" } as const;
const STATUS = { OPEN: "Open", CHARGED: "Added to fees", WAIVED: "Waived", SETTLED: "Settled" } as const;

/** Phase 7B-M4 — fines register: needs attention (open / to post again), by status; post, settle, waive. */
export default async function LibraryFinesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireAuth();
  if (!canUseDesk(ctx)) return <NotPermitted />;
  const sp = await searchParams;
  const parsed = fineFilterSchema.safeParse({ status: one(sp.status) ?? "ATTENTION", page: one(sp.page) ?? "1" });
  const filter = parsed.success ? parsed.data : { status: "ATTENTION" as const, page: 1 };
  const r = await listFines(ctx, filter);
  const issue = canIssueLibrary(ctx);
  const manage = canManageLibrary(ctx);
  const pages = Math.max(1, Math.ceil(r.total / r.pageSize));
  const pageHref = (p: number) => `?${new URLSearchParams({ status: filter.status, page: String(p) })}`;
  return (
    <div className="mx-auto grid max-w-4xl gap-4">
      <PageHeader title="Library fines" description="Student fines are collected with fees; staff fines are settled here." />
      <LibraryTabs current="fines" />
      <form method="get" className="grid gap-3 sm:grid-cols-[16rem_auto] sm:items-end">
        <div className="grid gap-1.5">
          <Label htmlFor="fine-status">Show</Label>
          <select id="fine-status" name="status" defaultValue={filter.status} className="h-11 w-full rounded-lg border border-input bg-background px-3 text-base sm:text-sm">
            <option value="ATTENTION">Needs attention</option>
            <option value="OPEN">Open</option>
            <option value="CHARGED">Added to fees</option>
            <option value="WAIVED">Waived</option>
            <option value="SETTLED">Settled</option>
            <option value="">All</option>
          </select>
        </div>
        <Button type="submit" variant="outline" className="min-h-11">
          Show
        </Button>
      </form>
      <p className="text-sm text-muted-foreground">{r.total} fine{r.total === 1 ? "" : "s"}.</p>
      {r.truncated && <p className="text-sm text-destructive">Very many fines were checked; some that need posting again may not be listed yet. Post the ones shown, then reload.</p>}
      {r.rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No fines here.</p>
      ) : (
        <ul className="grid gap-3">
          {r.rows.map((f) => (
            <li key={f.id} className="grid gap-3 rounded-xl border p-4">
              <div className="grid gap-1">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">
                    {KIND[f.kind]} · ₹{f.amount}
                  </span>
                  <Badge variant={f.needsPosting ? "destructive" : "secondary"}>{f.needsPosting && f.status === "CHARGED" ? "Invoice cancelled — post again" : STATUS[f.status]}</Badge>
                  {f.invoiceNo && <span className="text-sm">Invoice {f.invoiceNo} ({f.invoiceStatus?.toLowerCase()})</span>}
                </span>
                <span className="text-sm">
                  <Link href={`/erp/library/desk?${new URLSearchParams({ kind: f.borrowerKind, id: f.borrowerId })}`} className="underline-offset-4 hover:underline">
                    {f.borrower.name}
                  </Link>{" "}
                  <span className="font-mono text-xs">{f.borrower.code}</span> · book <span className="font-mono">{f.accessionNo}</span> · {f.createdAt.slice(0, 10)}
                </span>
              </div>
              {(issue || manage) && (f.needsPosting || f.canSettle || f.canWaive) && (
                <FineActions fineId={f.id} version={f.version} canPost={issue && f.needsPosting} canSettle={issue && f.canSettle} canWaive={manage && f.canWaive} />
              )}
            </li>
          ))}
        </ul>
      )}
      {pages > 1 && (
        <nav aria-label="Pages" className="flex items-center justify-between gap-2 text-sm">
          {filter.page > 1 ? <Link href={pageHref(filter.page - 1)} className="inline-flex min-h-11 items-center underline">Previous</Link> : <span />}
          <span>
            Page {filter.page} of {pages}
          </span>
          {filter.page < pages ? <Link href={pageHref(filter.page + 1)} className="inline-flex min-h-11 items-center underline">Next</Link> : <span />}
        </nav>
      )}
    </div>
  );
}
