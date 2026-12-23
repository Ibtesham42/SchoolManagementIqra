import Link from "next/link";
import { requireAuth } from "@/lib/auth/context";
import { formatDate } from "@/lib/format";
import { CERTIFICATE_EXPORT_MESSAGES, isExportCode } from "@/lib/http/export-errors";
import { hasPermission, scopeFor } from "@/lib/rbac/authorize";
import { canPrepareCertificates } from "@/modules/certificates/certificates.policy";
import { certificateListSchema } from "@/modules/certificates/certificates.schemas";
import { listCertificates } from "@/modules/certificates/certificates.service";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { CertificateTabs } from "./certificate-tabs";
import { STATUS_LABEL, TYPE_LABEL } from "./labels";

export const metadata = { title: "Certificates" };

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const SELECT = "h-11 w-full rounded-lg border border-input bg-background px-3 text-base sm:text-sm";

/** Phase 7C-M2 — certificate register: every draft, issued and cancelled certificate (search by number or student). */
export default async function CertificatesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireAuth();
  if (!canPrepareCertificates(ctx)) return <NotPermitted />;
  const sp = await searchParams;
  const parsed = certificateListSchema.safeParse({ type: one(sp.type) ?? "", status: one(sp.status) ?? "", q: one(sp.q) ?? "", page: one(sp.page) ?? "1" });
  const filter = parsed.success ? parsed.data : { type: "" as const, status: "" as const, q: "", page: 1 };
  const r = await listCertificates(ctx, filter);
  const pages = Math.max(1, Math.ceil(r.total / r.pageSize));
  // Phase 7F-M4: the register CSV (export.run at ALL; the service re-checks everything).
  const csv = !ctx.portal && hasPermission(ctx, "export.run") && scopeFor(ctx, "export.run") === "ALL";
  const exportCode = isExportCode(one(sp.export)) ? one(sp.export) : null;
  const pageHref = (p: number) => `?${new URLSearchParams({ type: filter.type, status: filter.status, q: filter.q, page: String(p) })}`;
  return (
    <div className="mx-auto grid max-w-5xl gap-4">
      <PageHeader title="Certificates" description="Bonafide, character and transfer certificates: prepared, issued with a permanent number, stored as PDF." />
      <CertificateTabs current="register" />
      {exportCode && (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{CERTIFICATE_EXPORT_MESSAGES[exportCode as keyof typeof CERTIFICATE_EXPORT_MESSAGES]}</AlertDescription>
        </Alert>
      )}
      <form method="get" className="grid gap-3 sm:grid-cols-[1fr_10rem_12rem_auto] sm:items-end">
        <div className="grid gap-1.5">
          <Label htmlFor="cq">Number or student</Label>
          <Input id="cq" name="q" defaultValue={filter.q} maxLength={100} className="h-11" />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="ctype">Type</Label>
          <select id="ctype" name="type" defaultValue={filter.type} className={SELECT}>
            <option value="">All</option>
            <option value="BONAFIDE">Bonafide</option>
            <option value="CHARACTER">Character</option>
            <option value="TRANSFER">Transfer</option>
          </select>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="cstatus">Status</Label>
          <select id="cstatus" name="status" defaultValue={filter.status} className={SELECT}>
            <option value="">All</option>
            <option value="DRAFT">Draft</option>
            <option value="ISSUING">Number reserved</option>
            <option value="ISSUED">Issued</option>
            <option value="CANCELLED">Cancelled</option>
          </select>
        </div>
        <Button type="submit" variant="outline" className="min-h-11">
          Search
        </Button>
      </form>
      {csv && (
        <form method="post" action="/api/v1/certificates/export">
          <input type="hidden" name="type" value={filter.type} />
          <input type="hidden" name="status" value={filter.status} />
          <input type="hidden" name="q" value={filter.q} />
          <Button type="submit" variant="outline" className="min-h-11 w-full sm:w-fit">
            Download register (CSV)
          </Button>
        </form>
      )}
      <p className="text-sm text-muted-foreground">
        {r.total} certificate{r.total === 1 ? "" : "s"}.
      </p>
      {r.rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          None yet. <Link href="/erp/certificates/new" className="underline">Prepare a certificate</Link>.
        </p>
      ) : (
        <>
          <ul className="grid gap-3 md:hidden">
            {r.rows.map((c) => (
              <li key={c.id} className="grid gap-1 rounded-xl border p-4">
                <Link href={`/erp/certificates/${c.id}`} className="pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:min-w-11 pointer-coarse:items-center font-medium underline-offset-4 hover:underline">
                  {TYPE_LABEL[c.type]} {c.serialNo ? <span className="font-mono">{c.serialNo}</span> : "(draft)"}
                  {c.copyKind === "DUPLICATE" ? " · duplicate" : ""}
                </Link>
                <span className="text-sm">
                  {c.fullName} <span className="font-mono text-xs">{c.studentCode}</span>
                </span>
                <span className="flex flex-wrap items-center gap-2 text-sm">
                  <Badge variant={c.status === "CANCELLED" || c.status === "ISSUING" ? "destructive" : "secondary"}>{STATUS_LABEL[c.status]}</Badge>
                  {c.issuedAt ? formatDate(c.issuedAt) : formatDate(c.preparedAt)}
                </span>
              </li>
            ))}
          </ul>
          <table className="hidden w-full text-sm md:table">
            <thead>
              <tr className="border-b text-left">
                <th className="py-2 pr-2 font-medium">Number</th>
                <th className="py-2 pr-2 font-medium">Type</th>
                <th className="py-2 pr-2 font-medium">Student</th>
                <th className="py-2 pr-2 font-medium">Status</th>
                <th className="py-2 pr-2 font-medium">Date</th>
              </tr>
            </thead>
            <tbody>
              {r.rows.map((c) => (
                <tr key={c.id} className="border-b">
                  <td className="py-2 pr-2">
                    <Link href={`/erp/certificates/${c.id}`} className="pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:min-w-11 pointer-coarse:items-center font-mono underline-offset-4 hover:underline">
                      {c.serialNo ?? "Draft"}
                    </Link>
                    {c.copyKind === "DUPLICATE" ? " (duplicate)" : ""}
                  </td>
                  <td className="py-2 pr-2">{TYPE_LABEL[c.type]}</td>
                  <td className="py-2 pr-2">
                    {c.fullName} <span className="font-mono text-xs">{c.studentCode}</span>
                  </td>
                  <td className="py-2 pr-2">
                    <Badge variant={c.status === "CANCELLED" || c.status === "ISSUING" ? "destructive" : "secondary"}>{STATUS_LABEL[c.status]}</Badge>
                  </td>
                  <td className="py-2 pr-2">{c.issuedAt ? formatDate(c.issuedAt) : formatDate(c.preparedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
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
