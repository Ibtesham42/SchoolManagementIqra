import Link from "next/link";
import { requireAuth } from "@/lib/auth/context";
import { formatDateTime } from "@/lib/format";
import type { EnquiryStatus } from "@/modules/enquiries/enquiries.rules";
import { enquiryAccess, listEnquiries } from "@/modules/enquiries/enquiries.service";
import { getSchoolTimezone } from "@/modules/settings/settings.public";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { StatusBadge } from "./status-badge";

export const metadata = { title: "Admission enquiries" };

const isStatus = (v: unknown): v is EnquiryStatus => v === "NEW" || v === "CONTACTED" || v === "CLOSED";

/** Phase 8C-M3 — the admission enquiry inbox: newest first, 25 per page, by status or "assigned to me". */
export default async function EnquiriesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireAuth();
  const access = enquiryAccess(ctx);
  if (!access.read) return <NotPermitted />;
  const sp = await searchParams;
  const status = isStatus(sp.status) ? sp.status : undefined;
  const mine = sp.mine === "1" && access.manage;
  const pageNo = /^[1-9][0-9]{0,2}$/.test(String(sp.page ?? "")) ? Math.min(Number(sp.page), 1000) : 1;
  const [list, tz] = await Promise.all([listEnquiries(ctx, { status, mine, page: pageNo }), getSchoolTimezone()]);
  const pages = Math.max(1, Math.ceil(list.total / list.pageSize));
  const href = (o: Record<string, string | undefined>) => {
    const q = new URLSearchParams(Object.entries({ status, mine: mine ? "1" : undefined, ...o }).filter((e): e is [string, string] => !!e[1]));
    const s = q.toString();
    return s ? `/erp/enquiries?${s}` : "/erp/enquiries";
  };
  const filters: { label: string; status?: EnquiryStatus; count?: number }[] = [
    { label: "All" },
    { label: "New", status: "NEW", count: list.byStatus.NEW },
    { label: "Contacted", status: "CONTACTED", count: list.byStatus.CONTACTED },
    { label: "Closed", status: "CLOSED", count: list.byStatus.CLOSED },
  ];

  return (
    <div className="grid gap-4">
      <PageHeader title="Admission enquiries" description="Sent by visitors from the website's admissions page. Contact details are shown on each enquiry." />
      <nav aria-label="Filter" className="flex flex-wrap gap-2">
        {filters.map((f) => (
          <Button key={f.label} asChild variant={f.status === status ? "default" : "outline"}>
            <Link href={href({ status: f.status, page: undefined })} aria-current={f.status === status ? "page" : undefined}>
              {f.label}
              {f.count !== undefined && <span className="ml-1 tabular-nums">({f.count})</span>}
            </Link>
          </Button>
        ))}
        {access.manage && (
          <Button asChild variant={mine ? "default" : "outline"}>
            <Link href={href({ mine: mine ? undefined : "1", page: undefined })} aria-current={mine ? "page" : undefined}>
              Assigned to me
            </Link>
          </Button>
        )}
      </nav>

      {list.rows.length === 0 ? (
        <Card>
          <CardContent className="py-10 text-center text-sm text-muted-foreground">No enquiries here.</CardContent>
        </Card>
      ) : (
        <>
          <Card className="hidden md:block">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Received</TableHead>
                  <TableHead>Child</TableHead>
                  <TableHead>Class sought</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Assigned to</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {list.rows.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell className="text-sm text-muted-foreground">{formatDateTime(r.createdAt, tz)}</TableCell>
                    <TableCell>
                      <Link href={`/erp/enquiries/${r.id}`} className="pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center font-medium hover:underline">
                        {r.childName}
                      </Link>
                    </TableCell>
                    <TableCell className="text-sm">{r.classSought}</TableCell>
                    <TableCell>
                      <StatusBadge status={r.status} />
                    </TableCell>
                    <TableCell className="text-sm">{r.assignee ?? <span className="text-muted-foreground">Unassigned</span>}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Card>
          <ul className="grid gap-2 md:hidden">
            {list.rows.map((r) => (
              <li key={r.id}>
                <Link href={`/erp/enquiries/${r.id}`} className="block rounded-xl border bg-background p-4 active:bg-muted">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate font-medium">{r.childName}</p>
                      <p className="truncate text-sm text-muted-foreground">{r.classSought}</p>
                    </div>
                    <StatusBadge status={r.status} />
                  </div>
                  <p className="mt-2 text-xs text-muted-foreground">
                    {formatDateTime(r.createdAt, tz)} · {r.assignee ?? "Unassigned"}
                  </p>
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}

      {pages > 1 && (
        <nav aria-label="Pagination" className="flex items-center justify-between gap-2 text-sm">
          {list.page > 1 ? (
            <Button asChild variant="outline">
              <Link href={href({ page: String(list.page - 1) })}>Previous</Link>
            </Button>
          ) : (
            <span />
          )}
          <span className="text-muted-foreground">
            Page {list.page} of {pages}
          </span>
          {list.page < pages ? (
            <Button asChild variant="outline">
              <Link href={href({ page: String(list.page + 1) })}>Next</Link>
            </Button>
          ) : (
            <span />
          )}
        </nav>
      )}
    </div>
  );
}
