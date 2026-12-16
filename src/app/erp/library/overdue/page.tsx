import Link from "next/link";
import { requireAuth } from "@/lib/auth/context";
import { listOverdue } from "@/modules/library/desk.service";
import { canUseDesk } from "@/modules/library/library.policy";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { LibraryTabs } from "../library-tabs";

export const metadata = { title: "Overdue books" };

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** Phase 7B-M3 — overdue loans, oldest first (library.issue / library.manage: borrower names). */
export default async function LibraryOverduePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireAuth();
  if (!canUseDesk(ctx)) return <NotPermitted />;
  const sp = await searchParams;
  const p = Number(one(sp.page) ?? "1");
  const page = Number.isInteger(p) && p >= 1 && p <= 10_000 ? p : 1;
  const r = await listOverdue(ctx, page);
  const pages = Math.max(1, Math.ceil(r.total / r.pageSize));
  const who = (kind: string, id: string) => `/erp/library/desk?${new URLSearchParams({ kind, id })}`;
  return (
    <div className="mx-auto grid max-w-5xl gap-4">
      <PageHeader title="Overdue books" description={`${r.total} book${r.total === 1 ? "" : "s"} overdue on ${r.today}.`} />
      <LibraryTabs current="overdue" />
      {r.rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing is overdue.</p>
      ) : (
        <>
          <ul className="grid gap-2 md:hidden">
            {r.rows.map((x) => (
              <li key={x.id}>
                <Link href={who(x.kind, x.borrowerId)} className="grid min-h-11 gap-1 rounded-xl border p-4 active:bg-muted">
                  <span className="font-medium">{x.borrower.name}</span>
                  <span className="text-sm">
                    {x.title} · <span className="font-mono">{x.accessionNo}</span>
                  </span>
                  <span className="text-sm text-destructive">
                    Due {x.dueOn} · {x.daysLate} day{x.daysLate === 1 ? "" : "s"} late
                  </span>
                </Link>
              </li>
            ))}
          </ul>
          <div className="hidden md:block">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Borrower</TableHead>
                  <TableHead>Book</TableHead>
                  <TableHead>Accession</TableHead>
                  <TableHead>Due</TableHead>
                  <TableHead className="text-right">Days late</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {r.rows.map((x) => (
                  <TableRow key={x.id}>
                    <TableCell>
                      <Link href={who(x.kind, x.borrowerId)} className="font-medium underline-offset-4 hover:underline">
                        {x.borrower.name}
                      </Link>{" "}
                      <span className="font-mono text-xs">{x.borrower.code}</span>
                    </TableCell>
                    <TableCell>{x.title}</TableCell>
                    <TableCell className="font-mono text-sm">{x.accessionNo}</TableCell>
                    <TableCell>{x.dueOn}</TableCell>
                    <TableCell className="text-right">{x.daysLate}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          {pages > 1 && (
            <nav aria-label="Pages" className="flex items-center justify-between gap-2 text-sm">
              {page > 1 ? <Link href={`?page=${page - 1}`} className="inline-flex min-h-11 items-center underline">Previous</Link> : <span />}
              <span>
                Page {page} of {pages}
              </span>
              {page < pages ? <Link href={`?page=${page + 1}`} className="inline-flex min-h-11 items-center underline">Next</Link> : <span />}
            </nav>
          )}
        </>
      )}
    </div>
  );
}
