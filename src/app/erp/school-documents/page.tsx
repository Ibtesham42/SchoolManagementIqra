import Link from "next/link";
import { requireAuth } from "@/lib/auth/context";
import { isUploadCode, SCHOOLDOC_UPLOAD_MESSAGES } from "@/lib/http/upload-errors";
import { DOCUMENT_MAX_BYTES } from "@/lib/storage/upload-limits";
import { canReadSchoolDocs } from "@/modules/schooldocs/schooldocs.policy";
import { schoolDocumentListSchema } from "@/modules/schooldocs/schooldocs.schemas";
import { listSchoolDocuments } from "@/modules/schooldocs/schooldocs.service";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { DocList } from "./doc-list";
import { CATEGORY_OPTIONS } from "./labels";
import { SchoolDocTabs } from "./tabs";
import { SchoolDocumentUploadForm } from "./upload-form";

export const metadata = { title: "School documents" };

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const SELECT = "h-11 w-full rounded-lg border border-input bg-background px-3 text-base sm:text-sm";

/** Phase 7E-M2 (O27) — the institutional records register: search, filter, upload (schooldoc.manage). */
export default async function SchoolDocumentsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireAuth();
  if (!canReadSchoolDocs(ctx)) return <NotPermitted />;
  const sp = await searchParams;
  const parsed = schoolDocumentListSchema.safeParse({ q: one(sp.q) ?? "", category: one(sp.category) ?? "", status: one(sp.status) ?? "CURRENT", page: one(sp.page) ?? "1" });
  const filter = parsed.success ? parsed.data : { q: "", category: "" as const, status: "CURRENT" as const, page: 1 };
  const r = await listSchoolDocuments(ctx, filter);
  const upload = typeof sp.upload === "string" && isUploadCode(sp.upload) ? sp.upload : null;
  const pages = Math.max(1, Math.ceil(r.total / r.pageSize));
  const pageHref = (p: number) => `?${new URLSearchParams({ q: filter.q, category: filter.category, status: filter.status, page: String(p) })}`;
  return (
    <div className="mx-auto grid max-w-4xl gap-4">
      <PageHeader title="School documents" description="Affiliation, recognition, NOCs, safety certificates, insurance, registrations and policies — with versions and expiry reminders." />
      <SchoolDocTabs current="register" />
      {upload && (
        <Alert variant={upload === "ok" ? "default" : "destructive"} role={upload === "ok" ? "status" : "alert"}>
          <AlertDescription>{SCHOOLDOC_UPLOAD_MESSAGES[upload]}</AlertDescription>
        </Alert>
      )}
      <form method="get" className="grid gap-3 sm:grid-cols-[1fr_11rem_9rem_auto] sm:items-end">
        <div className="grid gap-1.5">
          <Label htmlFor="sdq">Title, authority or reference</Label>
          <Input id="sdq" name="q" defaultValue={filter.q} maxLength={100} className="h-11" />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="sdc">Category</Label>
          <select id="sdc" name="category" defaultValue={filter.category} className={SELECT}>
            <option value="">All</option>
            {CATEGORY_OPTIONS.map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
          </select>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="sds">Showing</Label>
          <select id="sds" name="status" defaultValue={filter.status} className={SELECT}>
            <option value="CURRENT">Current</option>
            <option value="SUPERSEDED">Replaced</option>
            <option value="ARCHIVED">Archived</option>
            <option value="ALL">All</option>
          </select>
        </div>
        <Button type="submit" variant="outline" className="min-h-11">
          Search
        </Button>
      </form>
      <p className="text-sm text-muted-foreground">
        {r.total} document{r.total === 1 ? "" : "s"}.
      </p>
      <DocList rows={r.rows} />
      {pages > 1 && (
        <nav aria-label="Pages" className="flex items-center justify-between gap-2 text-sm">
          {filter.page > 1 ? <Link href={pageHref(filter.page - 1)} className="inline-flex min-h-11 items-center underline">Previous</Link> : <span />}
          <span>
            Page {filter.page} of {pages}
          </span>
          {filter.page < pages ? <Link href={pageHref(filter.page + 1)} className="inline-flex min-h-11 items-center underline">Next</Link> : <span />}
        </nav>
      )}
      {r.canManage && (
        <section className="grid gap-3 rounded-xl border p-4" aria-label="Upload a document">
          <h2 className="font-medium">Upload a document</h2>
          <p className="text-sm text-muted-foreground">To renew an existing document, open it and upload a new version instead (its history is kept).</p>
          <SchoolDocumentUploadForm maxBytes={DOCUMENT_MAX_BYTES} />
        </section>
      )}
    </div>
  );
}
