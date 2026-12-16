import Link from "next/link";
import { requireAuth } from "@/lib/auth/context";
import { NotFoundError } from "@/lib/errors";
import { borrowerRefSchema, deskSearchSchema } from "@/modules/library/library.schemas";
import { getBorrower, searchBorrowers } from "@/modules/library/desk.service";
import { canIssueLibrary, canManageLibrary, canUseDesk } from "@/modules/library/library.policy";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { BlockForm, IssueForm, LiftBlockForm, RenewButton, ReturnForm } from "../desk-forms";
import { LibraryTabs } from "../library-tabs";

export const metadata = { title: "Library desk" };

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const FINE_LABEL = { OVERDUE: "Late fine", LOST: "Lost book", DAMAGED: "Damaged book" } as const;

/**
 * Phase 7B-M3 — the desk (360 px first): return by accession number at the top; find a borrower; their loans (renew),
 * issue, block (library.manage) and unsettled fines.
 */
export default async function LibraryDeskPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireAuth();
  if (!canUseDesk(ctx)) return <NotPermitted />;
  const sp = await searchParams;
  const issue = canIssueLibrary(ctx);
  const manage = canManageLibrary(ctx);
  const q = deskSearchSchema.safeParse({ q: one(sp.q) ?? "" });
  const query = q.success ? q.data.q : "";
  const ref = borrowerRefSchema.safeParse({ kind: one(sp.kind), borrowerId: one(sp.id) });
  const results = query.length >= 2 ? await searchBorrowers(ctx, query) : null;
  let panel: Awaited<ReturnType<typeof getBorrower>> | null = null;
  if (ref.success) {
    try {
      panel = await getBorrower(ctx, ref.data);
    } catch (e) {
      if (!(e instanceof NotFoundError)) throw e;
    }
  }
  const pick = (kind: string, id: string) => `/erp/library/desk?${new URLSearchParams({ kind, id })}`;

  return (
    <div className="mx-auto grid max-w-4xl gap-4">
      <PageHeader title="Library desk" description="Return, issue and renew books." />
      <LibraryTabs current="desk" />
      {issue && (
        <section aria-labelledby="desk-return" className="grid gap-2 rounded-xl border p-4">
          <h2 id="desk-return" className="sr-only">
            Return a book
          </h2>
          <ReturnForm />
        </section>
      )}

      <section aria-labelledby="desk-find" className="grid gap-3 rounded-xl border p-4">
        <h2 id="desk-find" className="font-semibold">
          Find a borrower
        </h2>
        <form method="get" className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
          <div className="grid gap-1.5">
            <Label htmlFor="desk-q">Student ID, admission number, staff code or name</Label>
            <Input id="desk-q" name="q" defaultValue={query} maxLength={100} minLength={2} className="min-h-11" autoComplete="off" />
          </div>
          <Button type="submit" variant="outline" className="min-h-11">
            Search
          </Button>
        </form>
        {results && (
          <div className="grid gap-2">
            {results.noCurrentSession && <p className="text-sm text-destructive">No current academic session is set, so students can&apos;t be found or issued books.</p>}
            {results.students.length === 0 && results.staff.length === 0 ? (
              <p className="text-sm text-muted-foreground">No one matches.</p>
            ) : (
              <ul className="grid gap-2">
                {results.students.map((s) => (
                  <li key={`s-${s.id}`}>
                    <Link href={pick("STUDENT", s.id)} className="flex min-h-11 flex-wrap items-center gap-2 rounded-lg border p-3 active:bg-muted">
                      <span className="font-medium">{s.name}</span>
                      <span className="font-mono text-sm">{s.code}</span>
                      <span className="text-sm text-muted-foreground">{s.detail}</span>
                      {s.status !== "ACTIVE" && <Badge variant="secondary">{s.status.toLowerCase()}</Badge>}
                    </Link>
                  </li>
                ))}
                {results.staff.map((s) => (
                  <li key={`e-${s.id}`}>
                    <Link href={pick("EMPLOYEE", s.id)} className="flex min-h-11 flex-wrap items-center gap-2 rounded-lg border p-3 active:bg-muted">
                      <span className="font-medium">{s.name}</span>
                      <span className="font-mono text-sm">{s.code}</span>
                      <Badge variant="outline">Staff</Badge>
                      {s.status !== "ACTIVE" && <Badge variant="secondary">{s.status.toLowerCase().replace("_", " ")}</Badge>}
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </section>

      {ref.success && !panel && <p className="text-sm text-destructive">Borrower not found.</p>}
      {panel && (
        <section aria-labelledby="desk-borrower" className="grid gap-4 rounded-xl border p-4">
          <div className="grid gap-1">
            <h2 id="desk-borrower" className="text-lg font-semibold">
              {panel.borrower.name} <span className="font-mono text-sm font-normal">{panel.borrower.code}</span>
            </h2>
            <p className="text-sm text-muted-foreground">
              {panel.borrower.detail}
              {panel.rule ? ` · up to ${panel.rule.maxOpen} book(s), ${panel.rule.loanDays} days, ${panel.rule.renewals} renewal(s)` : ""}
            </p>
            {panel.borrower.problem && <p className="text-sm text-destructive">{panel.borrower.problem}</p>}
            {!panel.rule && <p className="text-sm text-destructive">Loan rules for this group aren&apos;t set yet (Library → Rules).</p>}
            {panel.block && <p className="text-sm font-medium text-destructive">Blocked from borrowing: {panel.block.reason}</p>}
          </div>

          <div className="grid gap-2">
            <h3 className="font-medium">On loan ({panel.loans.length})</h3>
            {panel.loans.length === 0 ? (
              <p className="text-sm text-muted-foreground">No books on loan.</p>
            ) : (
              <ul className="grid gap-2">
                {panel.loans.map((l) => (
                  <li key={l.id} className="grid gap-2 rounded-lg border p-3 sm:grid-cols-[1fr_auto] sm:items-center">
                    <div className="grid gap-0.5">
                      <span className="font-medium">{l.title}</span>
                      <span className="text-sm">
                        <span className="font-mono">{l.accessionNo}</span> · issued {l.issuedOn} · due {l.dueOn}
                        {l.renewals > 0 ? ` · renewed ${l.renewals}×` : ""}
                      </span>
                      {l.daysLate > 0 && (
                        <span className="text-sm font-medium text-destructive">
                          {l.daysLate} day{l.daysLate === 1 ? "" : "s"} overdue{l.fineSoFar ? ` · fine so far ₹${l.fineSoFar}` : ""}
                        </span>
                      )}
                      {issue && !l.canRenew && l.renewProblem && <span className="text-xs text-muted-foreground">{l.renewProblem}</span>}
                    </div>
                    {issue && l.canRenew && <RenewButton loanId={l.id} version={l.version} />}
                  </li>
                ))}
              </ul>
            )}
          </div>

          {issue && !panel.borrower.problem && !panel.block && panel.rule && panel.loans.length < panel.rule.maxOpen && (
            <IssueForm kind={panel.borrower.kind} borrowerId={panel.borrower.id} left={panel.rule.maxOpen - panel.loans.length} />
          )}

          {panel.fines.length > 0 && (
            <div className="grid gap-2">
              <h3 className="font-medium">Unsettled fines</h3>
              <ul className="grid gap-1 text-sm">
                {panel.fines.map((f) => (
                  <li key={f.id}>
                    {FINE_LABEL[f.kind]} ₹{f.amount} · <span className="font-mono">{f.accessionNo}</span> · {f.status === "CHARGED" ? "added to fees" : "open"}
                  </li>
                ))}
              </ul>
              <Link href="/erp/library/fines" className="inline-flex min-h-11 items-center text-sm underline">
                Open the fines register
              </Link>
            </div>
          )}

          {manage && (panel.block ? <LiftBlockForm blockId={panel.block.id} version={panel.block.version} /> : <BlockForm kind={panel.borrower.kind} borrowerId={panel.borrower.id} />)}
        </section>
      )}
    </div>
  );
}
