import Link from "next/link";
import { notFound } from "next/navigation";
import { Download } from "lucide-react";
import { requireAuth } from "@/lib/auth/context";
import { NotFoundError } from "@/lib/errors";
import { formatDate } from "@/lib/format";
import { isUploadCode, SCHOOLDOC_UPLOAD_MESSAGES } from "@/lib/http/upload-errors";
import { DOCUMENT_MAX_BYTES } from "@/lib/storage/upload-limits";
import { canReadSchoolDocs } from "@/modules/schooldocs/schooldocs.policy";
import { SCHOOLDOC_PATH_ID } from "@/modules/schooldocs/schooldocs.schemas";
import { getSchoolDocument } from "@/modules/schooldocs/schooldocs.service";
import { ActionForm } from "@/components/erp/action-form";
import { TextField } from "@/components/erp/form";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { NotPermitted } from "@/components/erp/not-permitted";
import { PageHeader } from "@/components/erp/page-header";
import { archiveSchoolDocumentAction, removeSchoolDocumentAction } from "../actions";
import { categoryText, STATUS_LABEL } from "../labels";
import { SchoolDocTabs } from "../tabs";
import { SchoolDocumentUploadForm } from "../upload-form";

export const metadata = { title: "School document" };

/** Phase 7E-M2 — one document: details, download, versions; new version / archive / remove (schooldoc.manage). */
export default async function SchoolDocumentPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireAuth();
  if (!canReadSchoolDocs(ctx)) return <NotPermitted />;
  const { id } = await params;
  if (!SCHOOLDOC_PATH_ID.test(id)) notFound();
  const doc = await getSchoolDocument(ctx, id).catch((e) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  });
  const sp = await searchParams;
  const upload = typeof sp.upload === "string" && isUploadCode(sp.upload) ? sp.upload : null;
  const facts: [string, string | null][] = [
    ["Category", categoryText(doc.category, doc.label)],
    ["Reference", doc.referenceNo],
    ["Issued by", doc.authority],
    ["Issued on", doc.issuedOn],
    ["Valid from", doc.validFrom],
    ["Expires on", doc.expiresOn],
    ["Uploaded", formatDate(doc.createdAt)],
  ];
  return (
    <div className="mx-auto grid max-w-3xl gap-4">
      <PageHeader title={doc.title} />
      <SchoolDocTabs current="register" />
      {upload && (
        <Alert variant={upload === "ok" ? "default" : "destructive"} role={upload === "ok" ? "status" : "alert"}>
          <AlertDescription>{SCHOOLDOC_UPLOAD_MESSAGES[upload]}</AlertDescription>
        </Alert>
      )}
      <section className="grid gap-2 rounded-xl border p-4 text-sm" aria-label="Details">
        <span className="flex flex-wrap gap-1">
          <Badge variant={doc.status === "CURRENT" ? "default" : "secondary"}>{STATUS_LABEL[doc.status]}</Badge>
          {doc.expired && <Badge variant="destructive">Expired</Badge>}
          {doc.confidential && <Badge variant="outline">Confidential</Badge>}
        </span>
        {facts
          .filter(([, v]) => v)
          .map(([k, v]) => (
            <span key={k}>
              <span className="text-muted-foreground">{k}:</span> {v}
            </span>
          ))}
        <Button asChild variant="outline" className="min-h-11 justify-self-start">
          <a href={`/api/v1/school-documents/${encodeURIComponent(doc.id)}`}>
            <Download aria-hidden="true" /> Open file
          </a>
        </Button>
        {doc.newer && (
          <p>
            Replaced by{" "}
            <Link href={`/erp/school-documents/${doc.newer.id}`} className="underline">
              {doc.newer.title}
            </Link>
            .
          </p>
        )}
      </section>

      {doc.history.length > 0 && (
        <section className="grid gap-2" aria-label="Earlier versions">
          <h2 className="font-medium">Earlier versions</h2>
          <ul className="grid gap-1 text-sm">
            {doc.history.map((h) => (
              <li key={h.id}>
                <Link href={`/erp/school-documents/${h.id}`} className="underline">
                  {h.title}
                </Link>{" "}
                <span className="text-muted-foreground">
                  {h.issuedOn ? `issued ${h.issuedOn}` : ""}
                  {h.expiresOn ? ` · expired ${h.expiresOn}` : ""}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {doc.canReplace && (
        <details className="rounded-xl border p-4">
          <summary className="min-h-11 cursor-pointer content-center font-medium">Upload a new version (renewal)</summary>
          <SchoolDocumentUploadForm maxBytes={DOCUMENT_MAX_BYTES} supersedes={{ id: doc.id, category: doc.category, title: doc.title, label: doc.label, confidential: doc.confidential }} />
        </details>
      )}
      {doc.canArchive && (
        <details className="rounded-xl border p-4">
          <summary className="min-h-11 cursor-pointer content-center font-medium">Archive</summary>
          <p className="mb-2 text-sm text-muted-foreground">For a document no longer in force and not renewed. It stays in the register under “Archived”.</p>
          <ActionForm action={archiveSchoolDocumentAction} submit="Archive" variant="outline">
            <input type="hidden" name="id" value={doc.id} />
            <input type="hidden" name="version" value={doc.version} />
          </ActionForm>
        </details>
      )}
      {doc.canRemove && (
        <details className="rounded-xl border p-4">
          <summary className="min-h-11 cursor-pointer content-center font-medium">Remove (uploaded by mistake)</summary>
          <ActionForm action={removeSchoolDocumentAction} submit="Remove" variant="destructive">
            <input type="hidden" name="id" value={doc.id} />
            <input type="hidden" name="version" value={doc.version} />
            <TextField id="sd-remove-reason" label="Reason" name="reason" required maxLength={300} />
          </ActionForm>
        </details>
      )}
    </div>
  );
}
